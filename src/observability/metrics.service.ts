import { Injectable } from '@nestjs/common'
import type { NextFunction, Request, Response } from 'express'
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client'

const LABELS = ['method', 'route', 'status_code'] as const

/**
 * Prometheus metrics. Prometheus pulls ("scrapes") GET /metrics every few seconds and stores the
 * numbers as time series; Grafana draws them and alerts on them (error rate, p95 latency).
 * Our own Registry instead of the global one, so each app instance (and each test) starts clean.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry()

  readonly httpRequests = new Counter({
    name: 'http_requests_total',
    help: 'HTTP requests handled, by method, route template and status code',
    labelNames: LABELS,
    registers: [this.registry],
  })

  readonly httpDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration in seconds, by method, route template and status code',
    labelNames: LABELS,
    // Bucket limits in seconds. From them Prometheus estimates percentiles:
    // histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [this.registry],
  })

  readonly followUpJobs = new Counter({
    name: 'follow_up_jobs_total',
    help: 'Follow-up reminder jobs processed, by outcome',
    labelNames: ['outcome'] as const,
    registers: [this.registry],
  })

  constructor() {
    // CPU, memory, event loop lag, garbage collection: Node.js process metrics for free.
    collectDefaultMetrics({ register: this.registry })
  }

  /** Express middleware: times every request and counts it when the response is finished. */
  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      const start = process.hrtime.bigint()
      res.on('finish', () => {
        // The route *template* (/applications/:id), never the real URL: one label value per uuid
        // would create a new time series per application and eventually take Prometheus down.
        // Unknown URLs reach Nest's catch-all 404 route ("/{*splat}"): group them all as "unmatched".
        const template: string | undefined = req.route?.path
        const route = !template || template.includes('*') ? 'unmatched' : `${req.baseUrl}${template}`
        const labels = { method: req.method, route, status_code: String(res.statusCode) }
        this.httpRequests.inc(labels)
        this.httpDuration.observe(labels, Number(process.hrtime.bigint() - start) / 1e9)
      })
      next()
    }
  }
}
