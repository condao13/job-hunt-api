/**
 * What the rest of the app needs from an LLM: "given this prompt, return JSON matching this
 * schema". An interface plus an injection token, so the real client (Anthropic over HTTP) can be
 * swapped for a fake in tests, or for another provider, without touching the code that uses it.
 */
export const LLM_CLIENT = Symbol('LLM_CLIENT')

export interface LlmClient {
  /** Resolves with the parsed JSON (still untrusted: validate it), or throws one of the errors below. */
  extractJson(request: { prompt: string; schema: object; signal: AbortSignal }): Promise<unknown>
}

/** The provider couldn't answer: not configured, timeout, network, 5xx, rate limit. → 503 */
export class LlmUnavailableError extends Error {}

/** The provider answered, but not with usable JSON (cut off, refused, not JSON). → 502 */
export class LlmInvalidOutputError extends Error {}
