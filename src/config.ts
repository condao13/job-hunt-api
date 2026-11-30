/**
 * All configuration comes from environment variables (12-factor style), with defaults that
 * match docker-compose.yml so `npm run dev` works with no .env file.
 */
const isProduction = process.env.NODE_ENV === 'production'

/**
 * The key that signs login tokens. Anyone who has it can create a token for any user, so in
 * production it must come from the environment (or a secrets manager) and the app refuses to start
 * without one. The fallback exists only so `npm run dev` and the tests work out of the box.
 */
function jwtSecret(): string {
  const secret = process.env.JWT_SECRET
  if (secret) {
    if (isProduction && secret.length < 32) throw new Error('JWT_SECRET must have at least 32 characters')
    return secret
  }
  if (isProduction) throw new Error('JWT_SECRET is required in production')
  return 'dev-only-secret-never-use-in-production'
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/jobhunt',
  corsOrigins: (process.env.CORS_ORIGIN ?? 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  jwt: {
    secret: jwtSecret(),
    // How long a login lasts. Short-lived tokens limit the damage of a leaked one (no refresh
    // tokens in this project: after it expires, the user logs in again).
    expiresInSeconds: Number(process.env.JWT_EXPIRES_IN_SECONDS ?? 60 * 60),
  },
  llm: {
    // Without a key, POST /applications/parse answers 503 and everything else works normally.
    apiKey: process.env.ANTHROPIC_API_KEY ?? '',
    // Extraction is a simple task: the smallest, cheapest model is enough.
    model: process.env.LLM_MODEL ?? 'claude-haiku-5-5',
    baseUrl: process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 20_000),
  },
  log: {
    // trace | debug | info | warn | error | fatal | silent. The tests use silent.
    level: process.env.LOG_LEVEL ?? 'info',
  },
  metrics: {
    // If set, GET /metrics requires `Authorization: Bearer <METRICS_TOKEN>` (for Prometheus to send).
    // Left empty, /metrics is open: fine on a private network, not on the public internet.
    token: process.env.METRICS_TOKEN ?? '',
  },
  queue: {
    // How long after an application goes to Applied the follow-up reminder is due.
    followUpDelaySeconds: Number(process.env.FOLLOW_UP_DELAY_SECONDS ?? 7 * 24 * 60 * 60),
    // Set RUN_WORKERS=false to run the API without processing jobs, for example when a separate
    // container runs the workers (same image, different settings).
    runWorkers: process.env.RUN_WORKERS !== 'false',
    pollingIntervalSeconds: Number(process.env.QUEUE_POLLING_SECONDS ?? 2),
  },
}
