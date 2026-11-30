import { Logger } from '@nestjs/common'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../src/config.js'
import { AnthropicClient } from '../src/job-parser/anthropic.client.js'
import { LlmInvalidOutputError, LlmUnavailableError } from '../src/job-parser/llm-client.js'

/**
 * The real client against a local HTTP server that plays the API: checks the exact request we send
 * and how each kind of answer is handled. No network, no key, no cost.
 */
describe('AnthropicClient (against a local fake API)', () => {
  let server: Server
  let handler: (req: IncomingMessage, body: any, res: ServerResponse) => void
  const original = { ...config.llm }
  const schema = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false }
  const call = (signal = AbortSignal.timeout(2000)) => new AnthropicClient().extractJson({ prompt: 'Extract.', schema, signal })
  const reply = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }

  beforeAll(async () => {
    Logger.overrideLogger(false) // the client logs API errors; keep the test output clean
    server = createServer((req, res) => {
      let raw = ''
      req.on('data', (chunk) => (raw += chunk))
      req.on('end', () => handler(req, raw ? JSON.parse(raw) : undefined, res))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  })
  beforeEach(() => {
    config.llm.apiKey = 'test-key'
    config.llm.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterEach(() => Object.assign(config.llm, original))
  afterAll(() => new Promise((resolve) => server.close(resolve)))

  it('sends a structured-output request and parses the JSON text block', async () => {
    let seen: { req: IncomingMessage; body: any } | undefined
    handler = (req, body, res) => {
      seen = { req, body }
      reply(res, 200, { content: [{ type: 'text', text: '{"a":"ok"}' }], stop_reason: 'end_turn' })
    }

    expect(await call()).toEqual({ a: 'ok' })
    expect(seen!.req.method).toBe('POST')
    expect(seen!.req.url).toBe('/v1/messages')
    expect(seen!.req.headers['x-api-key']).toBe('test-key')
    expect(seen!.req.headers['anthropic-version']).toBe('2026-10-21')
    expect(seen!.body).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'Extract.' }],
      output_config: { format: { type: 'json_schema', schema } },
    })
  })

  it('is unavailable without an API key, and never calls the API', async () => {
    config.llm.apiKey = ''
    let called = false
    handler = (_req, _body, res) => {
      called = true
      reply(res, 200, {})
    }
    await expect(call()).rejects.toBeInstanceOf(LlmUnavailableError)
    expect(called).toBe(false)
  })

  it.each([429, 500, 529, 400, 401])('treats HTTP %i as unavailable', async (status) => {
    handler = (_req, _body, res) => reply(res, status, { type: 'error', error: { type: 'x', message: 'y' } })
    await expect(call()).rejects.toBeInstanceOf(LlmUnavailableError)
  })

  it('treats a cut-off answer, a missing text block and non-JSON text as invalid output', async () => {
    handler = (_req, _body, res) => reply(res, 200, { content: [{ type: 'text', text: '{"a":' }], stop_reason: 'max_tokens' })
    await expect(call()).rejects.toBeInstanceOf(LlmInvalidOutputError)

    handler = (_req, _body, res) => reply(res, 200, { content: [], stop_reason: 'refusal' })
    await expect(call()).rejects.toBeInstanceOf(LlmInvalidOutputError)

    handler = (_req, _body, res) => reply(res, 200, { content: [{ type: 'text', text: 'Sure! Here it is: a=ok' }], stop_reason: 'end_turn' })
    await expect(call()).rejects.toBeInstanceOf(LlmInvalidOutputError)
  })

  it('stops waiting when the signal aborts', async () => {
    handler = () => {} // never answers
    const started = Date.now()
    await expect(call(AbortSignal.timeout(100))).rejects.toThrow('timed out')
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('is unavailable when the API cannot be reached', async () => {
    config.llm.baseUrl = 'http://127.0.0.1:1' // nothing listens there
    await expect(call()).rejects.toBeInstanceOf(LlmUnavailableError)
  })
})
