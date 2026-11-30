import { Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common'
import { PgBoss } from 'pg-boss'
import { config } from '../config.js'

export const BOSS = Symbol('BOSS')

/** Job names. A queue is just a name that producers send to and workers listen on. */
export const FOLLOW_UP_QUEUE = 'follow-up-reminder'

/**
 * pg-boss keeps the queue in Postgres itself (schema `pgboss`), so there's no new infrastructure:
 * jobs survive restarts, and they can be sent inside the same transaction as the data that caused
 * them. Workers claim jobs with `SELECT ... FOR UPDATE SKIP LOCKED`, so several API instances can
 * process the same queue without two of them taking the same job.
 */
@Global()
@Module({
  providers: [
    {
      provide: BOSS,
      useFactory: async () => {
        const boss = new PgBoss({ connectionString: config.databaseUrl, schema: 'pgboss', max: 3 })
        const logger = new Logger('pg-boss')
        boss.on('error', (error) => logger.error(error))
        await boss.start() // creates or migrates the pgboss schema on first run
        await boss.createQueue(FOLLOW_UP_QUEUE, {
          // A failed job (database down, deploy in the middle) is tried again, waiting longer each
          // time: about 30 s, 1 min, 2 min, 4 min, 8 min.
          retryLimit: 5,
          retryDelay: 30,
          retryBackoff: true,
        })
        return boss
      },
    },
  ],
  exports: [BOSS],
})
export class QueueModule implements OnApplicationShutdown {
  constructor(@Inject(BOSS) private readonly boss: PgBoss) {}

  /** On SIGTERM: stop taking new jobs and give running ones a few seconds to finish. */
  async onApplicationShutdown() {
    await this.boss.stop({ graceful: true, timeout: 5000 })
  }
}
