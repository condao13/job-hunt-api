import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { config } from '../config.js'
import * as schema from './schema.js'

/** Injection tokens: interfaces disappear at runtime, so Nest needs a value to look providers up by. */
export const PG_POOL = Symbol('PG_POOL')
export const DB = Symbol('DB')

export type Database = NodePgDatabase<typeof schema>

/**
 * @Global: every module can inject DB without importing this module again.
 * A pool keeps a few open connections and lends them out per query, instead of opening a new
 * connection for every request (expensive in Postgres).
 */
@Global()
@Module({
  providers: [
    { provide: PG_POOL, useFactory: () => new pg.Pool({ connectionString: config.databaseUrl, max: 10 }) },
    { provide: DB, inject: [PG_POOL], useFactory: (pool: pg.Pool): Database => drizzle(pool, { schema }) },
  ],
  exports: [DB, PG_POOL],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  /** Close the connections on shutdown (needs app.enableShutdownHooks() in main.ts). */
  async onApplicationShutdown() {
    await this.pool.end()
  }
}
