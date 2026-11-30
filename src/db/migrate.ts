import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { config } from '../config.js'

/**
 * Applies every SQL file in ./drizzle that the database has not run yet, in order, each in a
 * transaction. Drizzle records what ran in the table drizzle.__drizzle_migrations.
 */
export async function runMigrations(databaseUrl = config.databaseUrl) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 })
  try {
    await migrate(drizzle(pool), { migrationsFolder: 'drizzle' })
  } finally {
    await pool.end()
  }
}

// Run directly: `npm run db:migrate` (or `node dist/db/migrate.js` in the container).
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMigrations()
    .then(() => console.log('Migrations applied.'))
    .catch((error) => {
      console.error(error)
      process.exit(1)
    })
}
