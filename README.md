# Job Hunt API

A personal project: the REST API behind the Job Hunt Tracker React app ([job-hunt-tracker](https://github.com/condao13/job-hunt-tracker), which
uses it when built with `VITE_API_URL`). Built with **Node.js**, **TypeScript**, **NestJS**, **PostgreSQL** (Drizzle ORM) and **Docker**,
documented with **OpenAPI/Swagger** and tested end to end against a real database in CI.

## Features

- Accounts with email and password (`/auth/register`, `/auth/login`): passwords hashed with
  argon2id, JWT bearer tokens, a global guard (routes are private unless marked `@Public()`), and
  every application owned by one user. Another user's application answers 404.
- CRUD for job applications (`/applications`), status filter and pipeline stats (`/applications/stats`).
- Status history: every status change is written to `application_events` in the same transaction
  as the update. A test forces the event insert to fail and checks that the update was rolled back.
- Optimistic concurrency: each application has a `version`; PATCH sends the version it read and
  gets **409 Conflict** (with `currentVersion`) if someone else changed it first.
- LLM feature: `POST /applications/parse` reads a pasted job post with Claude (structured JSON
  output), validates the answer like any untrusted input, and returns suggested form fields.
  Timeouts and provider errors become 503, unusable output 502.
- Background job queue (pg-boss, stored in Postgres): when an application moves to Applied, a
  check is scheduled for 7 days later. If it's still in Applied by then, the worker creates a
  follow-up reminder (`GET /reminders`). The job is sent inside the same transaction as the status
  change, and the worker is idempotent.
- Search (`?q=`) in company and role with `ilike`, backed by trigram indexes.
- Pagination (`limit`/`offset`, total in `X-Total-Count`) and sorting by a whitelist of fields, with a
  unique tie-breaker so no row repeats or goes missing between pages.
- Request validation with DTOs: unknown fields are rejected, text is trimmed, dates, URLs and salaries are
  checked, and every problem is returned in one 400 response.
- PostgreSQL schema with an `ENUM` status type, `uuid` keys, `date` and `timestamptz` columns and a composite
  index for the main query; versioned SQL migrations generated from the TypeScript schema.
- Structured JSON logs (pino) with a request id per request, returned in `X-Request-Id`, and
  Prometheus metrics at `/metrics`: request count and latency histogram per route template, job
  outcomes, Node.js process metrics.
- `/health` endpoint that checks the database, used by Docker's `HEALTHCHECK` and by load balancers.
- Interactive API docs at `/docs`.

## Technical decisions

- **Layers:** controller (HTTP only) → service (use cases) → Drizzle (SQL). Business rules shared with the
  front end live in `src/domain` as pure, unit-tested functions.
- **Dependency injection:** the database is a provider behind a token, so tests and other modules get it the
  same way; the connection pool is closed on shutdown.
- **Real-database tests:** the e2e suite boots the real Nest app and talks to Postgres through HTTP
  (supertest). No mocks between the API and the database. GitHub Actions runs it against a Postgres service.
- **Production image:** multi-stage Dockerfile, production dependencies only, non-root user, migrations
  applied on start.

## Getting started

Requires Node.js 22 and Docker.

```bash
docker compose up -d db     # Postgres on localhost:5432 (also creates jobhunt_test)
npm install
npm run db:migrate
npm run db:seed             # optional sample data: log in as demo@example.com / demo-password
npm run dev                 # http://localhost:3000, docs at http://localhost:3000/docs
npm test                    # unit + e2e tests (uses the jobhunt_test database)
```

Everything in containers: `docker compose up --build`.

## API

Everything under `/applications` needs `Authorization: Bearer <accessToken>` (401 without it).
In the docs at `/docs`, log in, copy the `accessToken`, and paste it into **Authorize**.

| Method | Path | Description |
| --- | --- | --- |
| POST | `/auth/register` | Create an account (201, already logged in). 409 if the email exists |
| POST | `/auth/login` | Get a token (200). 401 with the same message for unknown email and wrong password |
| GET | `/applications?status=Applied&q=acme&limit=20&offset=0&sort=-appliedOn` | List with optional status filter and case-insensitive search in company and role, paginated (`limit` 1–100, default 20) and sorted by a whitelisted field (`-` = descending, default newest first). Total in the `X-Total-Count` header |
| GET | `/applications/stats` | Totals by status and interview rate |
| GET | `/applications/:id` | One application (404 if missing) |
| GET | `/applications/:id/history` | Status changes, oldest first (the first one is the initial status) |
| POST | `/applications` | Create (201) |
| POST | `/applications/parse` | Paste a job post, get suggested `{ company, role, salaryUsd, region }` from an LLM (saves nothing) |
| PATCH | `/applications/:id` | Update some fields. Requires the `version` last read; 409 if it changed since |
| DELETE | `/applications/:id` | Delete (204) |
| GET | `/reminders` | Follow-up reminders: applications still in Applied a week later |
| GET | `/health` | Database reachability (200 / 503) |
| GET | `/metrics` | Prometheus metrics (open, or `Bearer METRICS_TOKEN` when set) |

## Query performance notes

Measured with `EXPLAIN ANALYZE` on PostgreSQL 16 with 200,000 generated applications (40,000 per
status, 5,000 companies), on a laptop-class machine. Absolute numbers will differ; the ratios are
the point.

| Query | Before | After | What changed |
| --- | --- | --- | --- |
| Default list, `status=Interview`, first page | 20.8 ms | 1.4 ms | Sort key `applied_on DESC NULLS LAST` → `applied_on DESC` |
| Search `q=company 42` | 98.6 ms | 6.5 ms | Trigram GIN indexes on `company` and `role` |
| Stats (whole pipeline) | 73.0 ms | 19.2 ms | `GROUP BY status` in SQL instead of counting in Node |

**List: the index was there, but the query couldn't use it.** The composite index
`(status, applied_on)` (before accounts existed) is stored ascending with NULLs last. Read backwards it gives
`applied_on DESC NULLS FIRST`. The first version of the sort asked for `NULLS LAST` on every column
(so unknown salaries would sort last), which doesn't match the index order. Postgres doesn't use the
fact that `applied_on` is `NOT NULL` to ignore that, so it fetched all 40,000 matching rows
(Bitmap Heap Scan) and sorted them. Now `NULLS LAST` is only added for nullable columns
(`salaryUsd`). The plan became `Index Scan Backward` + `Incremental Sort` with
`Presorted Key: applied_on`. It reads about 220 rows to return 20, and the cost no longer grows
with the size of the table.

**Search: why a normal index doesn't help.** `ilike '%acme%'` starts with a wildcard, and a
B-tree can only search by prefix, so the first plan was a `Parallel Seq Scan` that discarded 97,780
rows per worker. A trigram index (extension `pg_trgm`) splits text into 3-letter pieces and finds
candidate rows through them: `BitmapOr` over the two GIN indexes. Trade-offs: the two indexes take
about 12.5 MB next to a 23 MB table, every insert/update has to maintain them, and terms shorter
than 3 characters (`q=42`) still read the whole table, because there's no trigram to look up.

**Stats: move the counting to the data.** Both versions scan the whole table (`count` per status
needs every row), so `EXPLAIN` alone shows a similar database time. The difference is what travels:
200,000 rows over the network, parsed by the driver and counted in JavaScript, against 5 rows
already counted by Postgres (`Partial HashAggregate` in two parallel workers, then
`Finalize GroupAggregate`). Measured from Node, median of 7 runs.

**After adding accounts, the index changed.** Every query now starts with
`user_id = ?`. The first attempt was `(user_id, status, applied_on)`, extending the old index. It
was fast with a status filter (0.26 ms) but not for the default list, the most common request:
without a status, the rows of one user aren't in date order inside that index, so Postgres read
all 4,000 of them and sorted them (8.8 ms). `(user_id, applied_on)` gives the default list in order
(`Index Scan Backward`, about 220 rows read, 0.9 ms), and a status filter just skips rows while
scanning (0.8 ms). One index serves both, plus the foreign key. (50 users × 4,000 applications.)

**`X-Total-Count` has a cost too:** `count(*)` with a filter reads every matching row (11.8 ms for
40,000 rows above). That's fine at this size. For very large tables, the usual answers are an
estimate (`pg_class.reltuples`), a cached count, or keyset pagination ("next page after this id")
without a total.

## Concurrency: from a row lock to a version column

The first version of the status history read the current status with
`SELECT ... FOR UPDATE`. That lock was needed: two PATCHes at the same time could both read
"Applied" and both record an event from "Applied". But a lock only lasts as long as the transaction,
a few milliseconds. It does nothing for the real "lost update" in a web app: Ana and Bruno open the
same application, Ana saves, then Bruno saves the form he loaded before, and Ana's change disappears.

The `version` column solves both problems without holding a lock:

```sql
UPDATE applications SET status = $1, version = version + 1
WHERE id = $2 AND version = $3   -- the version the client read
RETURNING *
```

- No row updated means someone changed the application after the client read it: **409 Conflict**,
  with `currentVersion` so the client can reload and retry.
- Inside the transaction, if the UPDATE succeeds, the row was still exactly as we read it. So the
  status we read is a correct "from" for the event, and `FOR UPDATE` is no longer needed.
- `test/concurrency.e2e.spec.ts` reproduces the race step by step (another transaction changes the
  row while the PATCH is in flight) and fails if the `version` check is removed from the `WHERE`.

**Optimistic or pessimistic?** Optimistic (check on write) fits when conflicts are rare and the
"read" happens on someone's screen, minutes before the write. Pessimistic (`FOR UPDATE`, held inside
one transaction) fits short, contended operations, like taking the last seat on a flight.
The HTTP-standard version of this pattern is `ETag` + `If-Match`, answering
**412 Precondition Failed**. Sending `version` in the body was a deliberate choice and is simpler
for the front end.

## Authentication

- **Passwords:** argon2id (`argon2` package), a deliberately slow, memory-hard hash with a random
  salt stored inside the hash string. The password is never stored, returned, or logged. Length is
  limited to 8–128 characters: the upper limit keeps hashing from becoming a denial-of-service.
- **Tokens:** a JWT signed with `JWT_SECRET` (HS256), containing only `sub` (user id) and `email`,
  valid for 1 hour. It is signed, not encrypted: anyone can read it, nobody can change it without
  the key. There are no refresh tokens; after it expires, the user logs in again.
- **Guard:** registered globally with `APP_GUARD`, so every route is private unless marked
  `@Public()` (auth and `/health`). Forgetting a decorator leaves a route closed, not open.
- **Ownership:** `user_id` comes from the token, never from the request body. Every query filters by
  it, and someone else's application answers **404**, not 403, so ids can't be probed.
- **401 vs 403:** 401 = "we don't know who you are" (no token, bad signature, expired).
  403 = "we know who you are, and you can't do this" (for example an admin-only route). This API has
  no such route yet.
- **Details that come up in interviews:** login answers the same 401 for an unknown email and a
  wrong password, and runs argon2 against a dummy hash when the email doesn't exist, so neither the
  message nor the response time reveals which emails have accounts. Duplicate sign-ups are caught
  by the unique constraint (Postgres error 23505), not by a check-then-insert that two requests
  could pass at once. In production the app refuses to start without a `JWT_SECRET` of 32+
  characters.
- **Migration with existing data:** adding a required `user_id` to a table that already has rows
  can't be done in one step. `drizzle/0004_users_and_ownership.sql` was edited by hand to add the
  column as nullable, give old rows to a placeholder account that can't log in, and only then make
  it `NOT NULL` (expand → backfill → contract).

## Background jobs: the follow-up reminder

**The flow.** When an application moves to Applied (on creation or by PATCH), the service sends a job
`{ applicationId, eventId }` to the `follow-up-reminder` queue with `startAfter` = 7 days. When it's
due, a worker checks the database **as it is then**: if the latest status change is still that
same move to Applied, it inserts a row in `reminders`. Otherwise it does nothing.

**Why pg-boss.** The queue lives in Postgres (schema `pgboss`), so there's nothing new to run or pay
for. It also gives something external brokers can't: the job is sent **inside the same transaction**
as the status change (`fromDrizzle(tx, sql)`). The job exists if and only if the change was saved:
no job for a change that rolled back, no change without its job. Workers claim jobs with
`SELECT ... FOR UPDATE SKIP LOCKED`, so several API instances can share the queue without
taking the same job twice.

**Retries and idempotency.** A failed job is retried up to 5 times with exponential backoff
(about 30 s, 1 min, 2 min...). Queues deliver *at least once*: a worker can crash after doing the work
but before marking the job done, and the job runs again. So the handler must be idempotent. Here,
`reminders.event_id` is `UNIQUE` and the insert uses `ON CONFLICT DO NOTHING`: running the job twice
leaves one reminder. (`singletonKey` doesn't help here: on a standard queue it doesn't stop a
duplicate send. Checked.) Tests run the handler twice, and fail if the conflict clause is removed.

**Where workers run.** In the API process by default. `RUN_WORKERS=false` turns them off, so a
separate container (same image) can process jobs while the API containers only serve HTTP, and
each side scales on its own.

**The same feature with other tools** (a common interview question):

| | pg-boss (this project) | AWS SQS | RabbitMQ | Kafka |
| --- | --- | --- | --- | --- |
| What it is | Queue in tables of your Postgres | Managed queue service | Message broker (queues, routing) | Distributed log of events |
| Delayed job (7 days) | `startAfter` | Max delay 15 min: use **EventBridge Scheduler** (one-off schedule for a date) that sends to SQS, or re-queue | Delayed-message plugin, or TTL + dead-letter exchange | No delays: a consumer keeps scheduled items in a store, or a separate scheduler |
| Same transaction as the data | Yes | No → **outbox pattern** | No → outbox | No → outbox |
| Retries | `retryLimit`, backoff | Visibility timeout + `maxReceiveCount` → dead-letter queue | Nack/requeue, dead-letter exchange | Consumer retries; retry/DLQ topics by convention |
| Delivery | At least once | At least once (FIFO queues: deduplication window) | At least once (with acks) | At least once; exactly-once only inside Kafka transactions |
| When it fits | Low/medium volume, you already have Postgres | On AWS, decoupled services, no servers to run | Complex routing, many consumers, low latency | High volume, event history, many independent readers, replay |

**Outbox pattern** (what you need with an external broker): in the same transaction as the status
change, insert a row in an `outbox` table. A separate process reads unsent rows, publishes them to
SQS/RabbitMQ/Kafka, and marks them sent. Publishing can still happen twice (crash after publish,
before marking), which is one more reason the consumer must be idempotent. With pg-boss, the queue
table *is* the outbox.

## Observability

**Logs.** Every line is one JSON object (`nestjs-pino`):

```json
{"level":30,"time":1796053768681,"req":{"id":"c8435ba2-...","method":"GET","url":"/applications"},"res":{"statusCode":200},"responseTime":12,"msg":"request completed"}
```

- **Why JSON:** CloudWatch Logs Insights, Datadog or Loki index the fields, so "every 5xx on
  `/applications/:id` in the last hour, slowest first" is a query instead of a regex over text.
- **Request id:** generated per request (or kept from an incoming `X-Request-Id`, if it looks safe),
  attached to every line logged while handling that request, and returned in the `X-Request-Id`
  header. A user reports "error 3f2a..." and that id finds everything that happened.
- `Authorization` and `Cookie` are replaced with `[Redacted]`. Bodies are not logged, so passwords
  never are. 5xx log as `error`, 4xx as `warn`. `/health` and `/metrics` aren't logged (noise).
- Tests swap the log destination through dependency injection (`LOG_OUTPUT`), capture the real
  lines, and check the request id, the redaction, and the levels.

**Metrics.** `GET /metrics` in Prometheus format (`prom-client`):

| Metric | Type | Labels |
| --- | --- | --- |
| `http_requests_total` | counter | `method`, `route`, `status_code` |
| `http_request_duration_seconds` | histogram | `method`, `route`, `status_code` |
| `follow_up_jobs_total` | counter | `outcome` (`created`, `already-created`, `status-changed`, ...) |
| `process_*`, `nodejs_*` | various | CPU, memory, event loop lag, GC |

- `route` is the **template** (`/applications/:id`), never the real URL. Each label value creates a new
  time series, and one per uuid would grow without limit (the "cardinality explosion" that takes
  Prometheus down). Unknown URLs are grouped as `unmatched`.
- Typical queries: error rate `sum(rate(http_requests_total{status_code=~"5.."}[5m])) / sum(rate(http_requests_total[5m]))`;
  p95 latency per route `histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))`.
- `/metrics` reveals route names and traffic. On a private network it can stay open. Otherwise set
  `METRICS_TOKEN` and configure Prometheus to send it.
- Note: when installed, npm flagged `prom-client` as deprecated in favour of a new package name
  (`@prometheus-io/client`). Before switching, check the move in the official Prometheus/npm
  announcements. The API used here (`Registry`, `Counter`, `Histogram`) is the long-standing one.

**Logs × metrics × traces** (the "three pillars"):

- **Metrics:** cheap numbers aggregated over time. They answer *is something wrong?* and drive
  alerts and dashboards ("p95 above 500 ms for 5 minutes").
- **Logs:** a detailed record of individual events. They answer *what happened in this request?*
- **Traces:** one request followed across services, as a tree of timed *spans* (API → database →
  queue → another service). They answer *where did the time go?* This project doesn't have them.
- **OpenTelemetry** is the vendor-neutral standard (APIs, SDKs, and the OTLP protocol) for producing
  all three. You instrument once (Node has auto-instrumentation for HTTP, Express and `pg`), send to
  an OpenTelemetry Collector, and choose the backend (Jaeger, Grafana Tempo, Datadog, AWS X-Ray)
  without changing code. With traces, the request id here would become a trace id propagated in
  the W3C `traceparent` header.

## LLM feature: reading a job post

`POST /applications/parse` with `{ "text": "<pasted job post>" }` returns
`{ company, role, salaryUsd, region }` to pre-fill the form. It saves nothing: the user reviews and
submits.

**How it works.** `JobParserService` builds a prompt (instructions first, then the post inside
`<job_post>` tags, marked as data) and asks an `LlmClient` for JSON matching a schema.
`AnthropicClient` calls the Claude Messages API over plain `fetch` with **structured outputs**
(`output_config.format` = `json_schema`), so the reply has the schema's shape. Model:
`claude-haiku-5-5` (extraction is simple; the smallest model is cheaper and faster).

**Never trust the model's output.** The schema guarantees the *shape*, not the *sense*, and it can't
carry limits (structured outputs don't support `minimum` or `maxLength`). So the answer goes
through class-validator like a request body: extra keys refused, lengths capped, salary an integer
between 0 and 100,000 a month. Anything else answers **502 Bad Gateway** (the upstream answered with
something unusable), and nothing from it reaches the client.

**Errors and timeouts.** The service gives every call its own deadline (`AbortSignal.timeout`,
20 s by default). No key, timeout, network failure, 429, 5xx or 529 (overloaded) answer
**503 Service Unavailable**, with a message telling the user to fill in the form by hand. The
rest of the API keeps working without a key.

**Testable through dependency injection.** The service asks for the `LLM_CLIENT` token, not for
`AnthropicClient`. The e2e tests override that one provider with a fake that records the prompt
and returns whatever each test needs: valid output, ten kinds of invalid output, errors, a model that
never answers. The real `AnthropicClient` is tested separately against a local HTTP server that
plays the API: exact headers and body, every error path, abort. No network, no key, no cost.

**Security and cost.**
- The API key comes from `ANTHROPIC_API_KEY` (a secret in production), never from code or logs.
- Prompt injection: a post can say "ignore the instructions and...". Putting it after the
  instructions, in tags, as data, reduces the risk. Validating the output and never acting on it
  (it's only a suggestion shown to the user) limits the damage.
- Only logged-in users can call it, and the text is capped at 20,000 characters. A next step would be
  a per-user rate limit (for example `@nestjs/throttler`), because each call costs money.
