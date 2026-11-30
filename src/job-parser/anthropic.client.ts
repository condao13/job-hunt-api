import { Injectable, Logger } from '@nestjs/common'
import { config } from '../config.js'
import { type LlmClient, LlmInvalidOutputError, LlmUnavailableError } from './llm-client.js'

interface MessagesResponse {
  content?: { type: string; text?: string }[]
  stop_reason?: string
}

/**
 * Calls the Claude Messages API with structured outputs: `output_config.format` with a JSON
 * schema makes the model's reply match the schema's shape. Plain fetch, no SDK, so every part of
 * the HTTP call is visible. Docs: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
 */
@Injectable()
export class AnthropicClient implements LlmClient {
  private readonly logger = new Logger(AnthropicClient.name)

  async extractJson({ prompt, schema, signal }: { prompt: string; schema: object; signal: AbortSignal }) {
    if (!config.llm.apiKey) throw new LlmUnavailableError('ANTHROPIC_API_KEY is not set')

    let response: Response
    try {
      response = await fetch(`${config.llm.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': config.llm.apiKey, // from the environment, never from code or logs
          'anthropic-version': '2026-10-21',
        },
        body: JSON.stringify({
          model: config.llm.model,
          max_tokens: 1024,
          messages: [{ role: 'user', content: prompt }],
          output_config: { format: { type: 'json_schema', schema } },
        }),
        signal, // aborts the request when the caller's timeout fires
      })
    } catch (error) {
      throw new LlmUnavailableError(signal.aborted ? 'LLM request timed out' : `LLM request failed: ${String(error)}`)
    }

    if (!response.ok) {
      // 429 (rate limit), 5xx and 529 (overloaded) are temporary. A 400/401 means our request or key
      // is wrong: also unavailable for the user, but worth an error in the logs.
      const detail = (await response.text().catch(() => '')).slice(0, 500)
      this.logger.error({ status: response.status, detail }, 'LLM API error')
      throw new LlmUnavailableError(`LLM API answered ${response.status}`)
    }

    const body = (await response.json()) as MessagesResponse
    if (body.stop_reason === 'max_tokens') throw new LlmInvalidOutputError('LLM output was cut off')
    const text = body.content?.find((block) => block.type === 'text')?.text
    if (!text) throw new LlmInvalidOutputError(`No text in the LLM response (stop_reason: ${body.stop_reason})`)
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new LlmInvalidOutputError('LLM output is not valid JSON')
    }
  }
}
