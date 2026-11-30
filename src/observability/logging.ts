import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { LoggerModule } from 'nestjs-pino'
import pino, { type DestinationStream } from 'pino'
import { config } from '../config.js'

/** Where logs go and from which level. A provider, so a test can swap it to capture the lines. */
export const LOG_OUTPUT = Symbol('LOG_OUTPUT')
export interface LogOutput {
  level: string
  destination: DestinationStream
}

// Letters, digits, dot, dash and underscore, up to 64: an id from a load balancer or another
// service is kept, anything else (newlines to forge log lines, a huge string) is replaced.
const SAFE_REQUEST_ID = /^[\w.-]{1,64}$/

/**
 * One id per request, in every log line written while handling it and in the X-Request-Id response
 * header. A user reports "error, id 3f2a..." and that id finds every related line. If the caller
 * already sent X-Request-Id (a gateway, another service), we keep it so one id follows the request
 * across services.
 */
export function requestId(req: IncomingMessage, res: ServerResponse): string {
  const incoming = req.headers['x-request-id']
  const id = typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID()
  res.setHeader('X-Request-Id', id)
  return id
}

/**
 * Structured logs: one JSON object per line ({"level":30,"time":...,"reqId":"...","req":{...},
 * "res":{"statusCode":200},"responseTime":4,"msg":"request completed"}). Log platforms
 * (CloudWatch, Datadog, Loki) index the fields, so "all 5xx of /applications/:id in the last hour"
 * is a query, not a grep.
 */
export const loggerModule = LoggerModule.forRootAsync({
  providers: [
    { provide: LOG_OUTPUT, useFactory: (): LogOutput => ({ level: config.log.level, destination: pino.destination(1) }) },
  ],
  inject: [LOG_OUTPUT],
  useFactory: ({ level, destination }: LogOutput) => ({
    pinoHttp: [
      {
        level,
        genReqId: requestId,
        // Tokens and cookies would let anyone who reads the logs act as the user.
        redact: { paths: ['req.headers.authorization', 'req.headers.cookie'], censor: '[Redacted]' },
        // Health checks every few seconds and Prometheus scrapes would drown everything else.
        autoLogging: { ignore: (req) => req.url === '/health' || (req.url ?? '').startsWith('/metrics') },
        // 5xx are errors (our fault), 4xx are warnings (the client's), the rest is info.
        customLogLevel: (_req, res, error) =>
          error || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      },
      destination,
    ],
  }),
})
