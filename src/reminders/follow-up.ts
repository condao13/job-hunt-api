import { sql } from 'drizzle-orm'
import { fromDrizzle, type PgBoss } from 'pg-boss'
import { config } from '../config.js'
import type { Database } from '../db/database.module.js'
import { FOLLOW_UP_QUEUE } from '../queue/queue.module.js'

/** What the job carries: just ids. The worker reads the current state when it runs, 7 days later. */
export interface FollowUpJob {
  applicationId: string
  /** The application_events row that moved the application to Applied. */
  eventId: string
}

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

/**
 * Schedules the follow-up check, inside the caller's transaction. If the transaction rolls back,
 * the job disappears with it; if it commits, the job is guaranteed to exist. With a queue outside
 * the database (SQS, RabbitMQ), you'd need an "outbox" table to get the same guarantee (README).
 */
export async function scheduleFollowUp(boss: PgBoss, tx: Transaction, job: FollowUpJob) {
  await boss.send(FOLLOW_UP_QUEUE, job, {
    startAfter: config.queue.followUpDelaySeconds,
    db: fromDrizzle(tx, sql),
  })
}
