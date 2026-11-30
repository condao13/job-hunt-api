import { Controller, Get, Headers, Res, UnauthorizedException } from '@nestjs/common'
import { ApiExcludeController } from '@nestjs/swagger'
import type { Response } from 'express'
import { createHash, timingSafeEqual } from 'node:crypto'
import { Public } from '../auth/public.decorator.js'
import { config } from '../config.js'
import { MetricsService } from './metrics.service.js'

/** GET /metrics in the Prometheus text format. Not in the Swagger docs: it's for machines. */
@ApiExcludeController()
@Public() // not behind user login; protected by METRICS_TOKEN instead, when set
@Controller('metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get()
  async scrape(@Headers('authorization') authorization: string | undefined, @Res({ passthrough: true }) res: Response) {
    if (config.metrics.token && !sameSecret(authorization ?? '', `Bearer ${config.metrics.token}`)) {
      throw new UnauthorizedException()
    }
    res.setHeader('Content-Type', this.metrics.registry.contentType)
    return this.metrics.registry.metrics()
  }
}

/** Constant-time comparison (hashing first makes the lengths equal), so timing reveals nothing. */
function sameSecret(a: string, b: string): boolean {
  const hash = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(hash(a), hash(b))
}
