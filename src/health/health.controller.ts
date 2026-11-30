import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { sql } from 'drizzle-orm'
import { Public } from '../auth/public.decorator.js'
import { DB, type Database } from '../db/database.module.js'

/**
 * Health check for load balancers and orchestrators (Docker, ECS, Kubernetes): 200 when the API
 * can reach the database, 503 when it cannot, so traffic goes to a healthy instance instead.
 */
@ApiTags('health')
@Public() // load balancers call it without logging in
@Controller('health')
export class HealthController {
  constructor(@Inject(DB) private readonly db: Database) {}

  @Get()
  async check() {
    try {
      await this.db.execute(sql`select 1`)
      return { status: 'ok', database: 'up' }
    } catch {
      throw new ServiceUnavailableException({ status: 'error', database: 'down' })
    }
  }
}
