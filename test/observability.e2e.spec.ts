import type { INestApplication } from '@nestjs/common'
import { Writable } from 'node:stream'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../src/config.js'
import type { Database } from '../src/db/database.module.js'
import { LOG_OUTPUT, type LogOutput } from '../src/observability/logging.js'
import { api, createTestApp, registerUser, resetDatabase } from './app.js'

const valid = { company: 'Acme', role: 'Engineer', appliedOn: '2026-11-20' }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** A stream that keeps every log line, parsed. Replaces stdout through dependency injection. */
class CapturedLogs extends Writable {
  lines: Record<string, any>[] = []
  _write(chunk: Buffer, _encoding: string, done: () => void) {
    for (const line of chunk.toString().split('\n').filter(Boolean)) this.lines.push(JSON.parse(line))
    done()
  }
  /** The access log line pino-http writes when a response finishes (the id is in req.id). */
  requestLog(reqId: string): Record<string, any> | undefined {
    return this.lines.find((line) => line.req?.id === reqId && line.res)
  }
}

describe('observability (e2e, real Postgres)', () => {
  let app: INestApplication
  let db: Database
  let token: string
  const logs = new CapturedLogs()
  const http = () => api(app, token)

  beforeAll(async () => {
    ;({ app, db } = await createTestApp((builder) =>
      builder.overrideProvider(LOG_OUTPUT).useValue({ level: 'info', destination: logs } satisfies LogOutput),
    ))
  })
  beforeEach(async () => {
    await resetDatabase(db)
    ;({ token } = await registerUser(app))
    logs.lines = []
  })
  afterAll(() => app.close())

  describe('request ids', () => {
    it('gives every response a request id', async () => {
      const res = await http().get('/applications').expect(200)
      expect(res.headers['x-request-id']).toMatch(UUID)
    })

    it('keeps a safe id sent by the caller and replaces an unsafe one', async () => {
      const kept = await http().get('/applications').set('X-Request-Id', 'gateway-abc.123').expect(200)
      expect(kept.headers['x-request-id']).toBe('gateway-abc.123')

      for (const unsafe of ['a'.repeat(65), 'two words', 'fake"}{"level":60']) {
        const res = await http().get('/applications').set('X-Request-Id', unsafe).expect(200)
        expect(res.headers['x-request-id']).toMatch(UUID)
      }
    })
  })

  describe('structured logs', () => {
    it('writes one JSON line per request, tied to the response by its request id', async () => {
      const res = await http().get('/applications?limit=5').expect(200)
      const line = logs.requestLog(res.headers['x-request-id'])!

      expect(line).toMatchObject({
        level: 30, // info
        msg: 'request completed',
        req: { id: res.headers['x-request-id'], method: 'GET', url: '/applications?limit=5' },
        res: { statusCode: 200 },
      })
      expect(typeof line.responseTime).toBe('number')
    })

    it('never writes tokens or passwords', async () => {
      await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'ana@example.com', password: 'correct horse battery staple' })
        .expect(200)
      await http().get('/applications').expect(200)

      const all = JSON.stringify(logs.lines)
      expect(all).not.toContain(token)
      expect(all).not.toContain('correct horse battery staple')
      expect(all).toContain('[Redacted]') // the Authorization header was there, and was hidden
    })

    it('logs client errors as warn and keeps health checks out of the logs', async () => {
      const notFound = await http().get('/applications/00000000-0000-4000-8000-000000000000').expect(404)
      expect(logs.requestLog(notFound.headers['x-request-id'])?.level).toBe(40) // warn

      const health = await request(app.getHttpServer()).get('/health').expect(200)
      expect(logs.requestLog(health.headers['x-request-id'])).toBeUndefined()
    })
  })

  describe('GET /metrics', () => {
    const scrape = async () => (await request(app.getHttpServer()).get('/metrics').expect(200)).text

    it('serves Prometheus text with counts and latency per route template', async () => {
      const { body: created } = await http().post('/applications').send(valid).expect(201)
      await http().get(`/applications/${created.id}`).expect(200)
      await http().get(`/applications/${created.id}`).expect(200)
      await http().get('/does-not-exist').expect(404)

      const res = await request(app.getHttpServer()).get('/metrics').expect(200)
      expect(res.headers['content-type']).toContain('text/plain')
      const text = res.text

      expect(text).toContain('http_requests_total{method="GET",route="/applications/:id",status_code="200"} 2')
      expect(text).toContain('http_requests_total{method="POST",route="/applications",status_code="201"} 1')
      expect(text).toContain('route="unmatched",status_code="404"')
      expect(text).toMatch(/http_request_duration_seconds_bucket\{le="0\.1",method="GET",route="\/applications\/:id",status_code="200"\} \d/)
      expect(text).not.toContain(created.id) // never the real URL as a label
      expect(text).toContain('process_cpu_user_seconds_total') // Node.js process metrics
    })

    describe('with METRICS_TOKEN set', () => {
      beforeEach(() => {
        config.metrics.token = 'scraper-secret'
      })
      afterEach(() => {
        config.metrics.token = ''
      })

      it('requires the token', async () => {
        await request(app.getHttpServer()).get('/metrics').expect(401)
        await request(app.getHttpServer()).get('/metrics').set('Authorization', 'Bearer wrong').expect(401)
        await request(app.getHttpServer()).get('/metrics').set('Authorization', 'Bearer scraper-secret').expect(200)
      })
    })

    it('is open when no token is configured', async () => {
      expect(await scrape()).toContain('http_requests_total')
    })
  })
})
