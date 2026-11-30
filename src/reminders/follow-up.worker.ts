import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common'
import { desc, eq } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { config } from '../config.js'
import { DB, type Database } from '../db/database.module.js'
import { applicationEvents, reminders } from '../db/schema.js'
import { MetricsService } from '../observability/metrics.service.js'
import { BOSS, FOLLOW_UP_QUEUE } from '../queue/queue.module.js'
import type { FollowUpJob } from './follow-up.js'

export type FollowUpOutcome = 'created' | 'already-created' | 'status-changed' | 'application-deleted'

/**
 * Processes follow-up jobs. The handler must be idempotent: a queue delivers "at least once", so
 * after a crash or a timeout the same job can run again. Here a second run finds the reminder
 * already there (unique event_id) and does nothing.
 */
@Injectable()
export class FollowUpWorker implements OnApplicationBootstrap {
  private readonly logger = new Logger(FollowUpWorker.name)

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(BOSS) private readonly boss: PgBoss,
    private readonly metrics: MetricsService,
  ) {}

  async onApplicationBootstrap() {
    if (!config.queue.runWorkers) return
    await this.boss.work<FollowUpJob>(
      FOLLOW_UP_QUEUE,
      { pollingIntervalSeconds: config.queue.pollingIntervalSeconds },
      // pg-boss hands over a batch. Throwing fails the job, and pg-boss retries it later.
      async (jobs) => {
        for (const job of jobs) {
          const outcome = await this.handle(job.data)
          this.metrics.followUpJobs.inc({ outcome })
          this.logger.log({ jobId: job.id, applicationId: job.data.applicationId, outcome }, 'follow-up job done')
        }
      },
    )
  }

  async handle({ applicationId, eventId }: FollowUpJob): Promise<FollowUpOutcome> {
    // The job only has ids; the truth is in the database *now*, a week after it was scheduled.
    const [latest] = await this.db
      .select({ id: applicationEvents.id, toStatus: applicationEvents.toStatus })
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, applicationId))
      .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
      .limit(1)
    if (!latest) return 'application-deleted' // the cascade took its events with it
    // Still Applied, and with no status change since this job was scheduled? If it went
    // Applied → Interview → Applied, the newer move scheduled its own job, and that one decides.
    if (latest.id !== eventId || latest.toStatus !== 'Applied') return 'status-changed'

    const inserted = await this.db
      .insert(reminders)
      .values({ applicationId, eventId })
      .onConflictDoNothing({ target: reminders.eventId })
      .returning({ id: reminders.id })
    return inserted.length > 0 ? 'created' : 'already-created'
  }
}
