import type { INestApplication } from '@nestjs/common'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../src/config.js'
import type { Database } from '../src/db/database.module.js'
import { JOB_POST_SCHEMA } from '../src/job-parser/job-parser.service.js'
import { LLM_CLIENT, type LlmClient, LlmInvalidOutputError, LlmUnavailableError } from '../src/job-parser/llm-client.js'
import { api, createTestApp, registerUser, resetDatabase } from './app.js'

type ExtractRequest = Parameters<LlmClient['extractJson']>[0]

/** Stands in for the real LLM: records what it was asked and answers whatever the test decides. */
class FakeLlm implements LlmClient {
  calls: ExtractRequest[] = []
  answer: (request: ExtractRequest) => Promise<unknown> = async () => ({})
  extractJson(request: ExtractRequest) {
    this.calls.push(request)
    return this.answer(request)
  }
}

const post = 'We are Acme! Hiring a Backend Engineer (Node.js). Remote, LATAM only. USD 60,000/year.'
const good = { company: '  Acme ', role: 'Backend Engineer', salaryUsd: 5000, region: 'LATAM' }

describe('POST /applications/parse (e2e, fake LLM)', () => {
  let app: INestApplication
  let db: Database
  let token: string
  const llm = new FakeLlm()
  const http = () => api(app, token)
  const parse = (text: unknown) => http().post('/applications/parse').send({ text })

  beforeAll(async () => {
    // The only difference from production: LLM_CLIENT is the fake instead of AnthropicClient.
    ;({ app, db } = await createTestApp((builder) => builder.overrideProvider(LLM_CLIENT).useValue(llm)))
  })
  beforeEach(async () => {
    await resetDatabase(db)
    ;({ token } = await registerUser(app))
    llm.calls = []
    llm.answer = async () => good
  })
  afterAll(() => app.close())

  it('suggests the form fields, validated and trimmed, and saves nothing', async () => {
    const res = await parse(post).expect(200)
    expect(res.body).toEqual({ company: 'Acme', role: 'Backend Engineer', salaryUsd: 5000, region: 'LATAM' })

    const [call] = llm.calls
    expect(call.schema).toEqual(JOB_POST_SCHEMA)
    expect(call.prompt).toContain(`<job_post>\n${post}\n</job_post>`)
    expect(call.prompt.indexOf(`<job_post>\n${post}`)).toBeGreaterThan(call.prompt.indexOf('Rules:')) // instructions first
    expect(call.signal).toBeInstanceOf(AbortSignal)

    expect((await http().get('/applications')).body).toEqual([])
  })

  it('accepts unknown values: empty strings and a null salary', async () => {
    llm.answer = async () => ({ company: '', role: '', salaryUsd: null, region: '' })
    expect((await parse('A job.').expect(200)).body).toEqual({ company: '', role: '', salaryUsd: null, region: '' })
  })

  it.each([
    ['an extra field', { ...good, isAdmin: true }],
    ['a missing field', { company: 'Acme', role: 'Dev', region: '' }],
    ['a salary as text', { ...good, salaryUsd: '5000' }],
    ['a negative salary', { ...good, salaryUsd: -1 }],
    ['an absurd salary', { ...good, salaryUsd: 5_000_000 }],
    ['a fractional salary', { ...good, salaryUsd: 4999.5 }],
    ['a 500-character company', { ...good, company: 'x'.repeat(500) }],
    ['an array', [good]],
    ['null', null],
    ['a string', 'Acme'],
  ])('answers 502 when the model returns %s', async (_label, output) => {
    llm.answer = async () => output
    const res = await parse(post).expect(502)
    expect(JSON.stringify(res.body)).not.toContain('isAdmin') // nothing from the bad output leaks out
  })

  it('answers 502 when the client reports unusable output', async () => {
    llm.answer = async () => {
      throw new LlmInvalidOutputError('LLM output is not valid JSON')
    }
    await parse(post).expect(502)
  })

  it('answers 503 when the provider is unavailable', async () => {
    llm.answer = async () => {
      throw new LlmUnavailableError('LLM API answered 529')
    }
    const res = await parse(post).expect(503)
    expect(res.body.message).toContain('Fill in the form by hand')
  })

  describe('with a short timeout', () => {
    const original = config.llm.timeoutMs
    beforeEach(() => {
      config.llm.timeoutMs = 150
    })
    afterEach(() => {
      config.llm.timeoutMs = original
    })

    it('gives up on a model that never answers', async () => {
      // Like the real client: it only stops when the signal it was given aborts.
      llm.answer = ({ signal }) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(new LlmUnavailableError('timed out'))))
      const started = Date.now()
      await parse(post).expect(503)
      expect(Date.now() - started).toBeLessThan(2000)
    })
  })

  it('validates the input before spending anything', async () => {
    await http().post('/applications/parse').send({}).expect(400)
    await parse('').expect(400)
    await parse('x'.repeat(20_001)).expect(400)
    expect(llm.calls).toHaveLength(0)
  })

  it('is only for logged-in users', async () => {
    await api(app).post('/applications/parse').send({ text: post }).expect(401)
    expect(llm.calls).toHaveLength(0)
  })
})
