import argon2 from 'argon2'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { config } from '../config.js'
import { applicationEvents, applications, users, type NewApplicationRow } from './schema.js'

/** Fictional sample data (the same as the React app's), so the API has something to show. */
/** Log in with these to see the sample data (local development only). */
export const DEMO_USER = { email: 'demo@example.com', password: 'demo-password' }

export const SAMPLE: Omit<NewApplicationRow, 'userId'>[] = [
  { company: 'Northwind Analytics', role: 'Frontend Engineer (Vue)', status: 'Interview', appliedOn: '2026-11-10', salaryUsd: 5000, region: 'LATAM', link: 'https://example.com/jobs/northwind-frontend', notes: 'Technical interview booked.' },
  { company: 'Bluefin Logistics', role: 'Full-Stack Engineer (Node.js)', status: 'Applied', appliedOn: '2026-11-12', salaryUsd: 4500, region: 'Brazil' },
  { company: 'Lumen Health', role: 'Software Engineer, Platform', status: 'Applied', appliedOn: '2026-11-24', region: 'Americas', notes: 'Referral from a former colleague.' },
  { company: 'Orbit Payments', role: 'Senior TypeScript Engineer', status: 'Rejected', appliedOn: '2026-10-28', salaryUsd: 6500, region: 'LATAM', notes: 'Wanted 8+ years with React.' },
  { company: 'Granite Data', role: 'Data Visualization Engineer', status: 'Wishlist', appliedOn: '2026-11-26', region: 'Anywhere', link: 'https://example.com/jobs/granite-dataviz' },
  { company: 'Atlas Learning', role: 'Full-Stack Developer (React/Node)', status: 'Offer', appliedOn: '2026-10-15', salaryUsd: 4800, region: 'LATAM', notes: 'Offer valid until Dec 5.' },
]

export async function seed(databaseUrl = config.databaseUrl) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 })
  try {
    const db = drizzle(pool)
    const passwordHash = await argon2.hash(DEMO_USER.password)
    // One transaction: either the demo account is fully recreated or nothing changes.
    // Only the demo user's data is replaced; other accounts are left alone.
    await db.transaction(async (tx) => {
      await tx.delete(users).where(eq(users.email, DEMO_USER.email)) // cascades to applications and events
      const [demo] = await tx.insert(users).values({ email: DEMO_USER.email, passwordHash }).returning()
      const rows = await tx
        .insert(applications)
        .values(SAMPLE.map((row) => ({ ...row, userId: demo.id })))
        .returning()
      // Same rule as the API: every application starts its history with its initial status.
      await tx.insert(applicationEvents).values(rows.map((row) => ({ applicationId: row.id, toStatus: row.status })))
    })
  } finally {
    await pool.end()
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  seed()
    .then(() => console.log(`Seeded ${SAMPLE.length} applications for ${DEMO_USER.email} (password: ${DEMO_USER.password}).`))
    .catch((error) => {
      console.error(error)
      process.exit(1)
    })
}
