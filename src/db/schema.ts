import { sql } from 'drizzle-orm'
import { date, index, integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { STATUSES } from '../domain/applications.js'

/**
 * The database schema, written in TypeScript. `npm run db:generate` compares it with the last
 * migration and writes the SQL for the difference into ./drizzle. Never edit old migrations:
 * add a new one.
 */

// A Postgres ENUM type: the database itself rejects any other value.
export const applicationStatus = pgEnum('application_status', STATUSES)

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  // Stored lowercased by the API, so the unique index also means "unique ignoring case".
  email: text('email').notNull().unique(),
  // Only the argon2 hash. The password itself is never stored or logged.
  passwordHash: text('password_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
})

export const applications = pgTable(
  'applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Every application belongs to one user, and every query filters by it.
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    company: text('company').notNull(),
    role: text('role').notNull(),
    status: applicationStatus('status').notNull().default('Applied'),
    // mode: 'string' keeps dates as 'YYYY-MM-DD' strings, with no time zone surprises.
    appliedOn: date('applied_on', { mode: 'string' }).notNull(),
    salaryUsd: integer('salary_usd'),
    region: text('region').notNull().default(''),
    link: text('link').notNull().default(''),
    notes: text('notes').notNull().default(''),
    // Optimistic concurrency: every update adds 1. A PATCH says which version it read, and only
    // applies if the row is still at that version.
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    // mode: 'date' gives JS Dates, which JSON turns into ISO 8601 strings (2026-11-30T14:24:34.036Z).
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [
    // Every list query is "this user's applications, newest first", sometimes with a status. This
    // index returns a user's rows already in date order, so the first page stops after a few rows;
    // a status filter just skips non-matching ones. Starting with user_id, it also serves the
    // foreign key (Postgres doesn't index FKs by itself). Measured in the README.
    index('applications_user_applied_on_idx').on(table.userId, table.appliedOn),
    // Trigram (pg_trgm) indexes make `ilike '%acme%'` searches use an index instead of reading the
    // whole table. A plain B-tree can't help when the pattern starts with %. See the README's query performance notes.
    index('applications_company_trgm_idx').using('gin', sql`${table.company} gin_trgm_ops`),
    index('applications_role_trgm_idx').using('gin', sql`${table.role} gin_trgm_ops`),
  ],
)

/**
 * One row per status change (and one for the initial status, with fromStatus null). Written in
 * the same transaction as the change itself: either both rows are saved or neither is.
 */
export const applicationEvents = pgTable(
  'application_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // ON DELETE CASCADE: deleting an application deletes its history; no orphan events.
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    fromStatus: applicationStatus('from_status'),
    toStatus: applicationStatus('to_status').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  // The history query is "events of one application, in order": this index answers it directly.
  // Postgres does not index foreign keys by itself, and the cascade delete also uses this index.
  (table) => [index('application_events_application_id_created_at_idx').on(table.applicationId, table.createdAt)],
)

/**
 * Follow-up reminders created by the queue worker. One per "moved to Applied" event:
 * the UNIQUE on event_id is what makes the worker idempotent. If the same job runs twice (a retry
 * after a crash, a duplicate delivery), the second insert hits the constraint and does nothing.
 */
export const reminders = pgTable(
  'reminders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .unique()
      .references(() => applicationEvents.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [index('reminders_application_id_idx').on(table.applicationId)],
)

export type ApplicationRow = typeof applications.$inferSelect
export type NewApplicationRow = typeof applications.$inferInsert
export type ApplicationEventRow = typeof applicationEvents.$inferSelect
export type UserRow = typeof users.$inferSelect
export type ReminderRow = typeof reminders.$inferSelect
