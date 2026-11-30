import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common'
import { and, asc, count, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { PgBoss } from 'pg-boss'
import { DB, type Database } from '../db/database.module.js'
import { applicationEvents, applications, type ApplicationEventRow, type ApplicationRow } from '../db/schema.js'
import { countByStatus, interviewRate, type Status } from '../domain/applications.js'
import { BOSS } from '../queue/queue.module.js'
import { scheduleFollowUp } from '../reminders/follow-up.js'
import {
  DEFAULT_LIMIT,
  DEFAULT_SORT,
  type CreateApplicationDto,
  type SortField,
  type SortValue,
  type UpdateApplicationDto,
} from './dto/application.dto.js'

export interface ListOptions {
  status?: Status
  q?: string
  limit?: number
  offset?: number
  sort?: SortValue
}

/**
 * The sort whitelist, from API field name to column. `Record<SortField, ...>` makes TypeScript
 * refuse to compile if a field is added to SORT_FIELDS without a column here.
 */
const SORT_COLUMNS: Record<SortField, AnyPgColumn> = {
  appliedOn: applications.appliedOn,
  createdAt: applications.createdAt,
  updatedAt: applications.updatedAt,
  company: applications.company,
  role: applications.role,
  status: applications.status,
  salaryUsd: applications.salaryUsd,
}

/** 409 with the version the client should reload, so it can show "this changed, reload?" */
function conflict(currentVersion: number) {
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    message: 'This application was changed since you read it. Reload it and try again.',
    currentVersion,
  })
}

/** "This application, if it belongs to this user": the condition behind every single-item route. */
function owned(userId: string, id: string): SQL {
  return and(eq(applications.id, id), eq(applications.userId, userId))!
}

/** WHERE clause shared by the page query and the count, so X-Total-Count always matches the list. */
function filters(userId: string, { status, q }: ListOptions): SQL {
  const conditions: SQL[] = [eq(applications.userId, userId)]
  if (status) conditions.push(eq(applications.status, status))
  if (q) {
    // ilike = case-insensitive LIKE. The value still goes as a parameter ($1), never glued into
    // the SQL; escaping only makes "%" and "_" typed by the user match themselves.
    const pattern = `%${escapeLike(q)}%`
    conditions.push(or(ilike(applications.company, pattern), ilike(applications.role, pattern))!)
  }
  return and(...conditions)!
}

/** In LIKE, % means "anything" and _ means "any one character"; a backslash makes them literal. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

/** "-appliedOn" → ORDER BY applied_on DESC, created_at DESC, id ASC */
function orderBy(sort: SortValue): SQL[] {
  const descending = sort.startsWith('-')
  const column = SORT_COLUMNS[(descending ? sort.slice(1) : sort) as SortField]
  let primary = descending ? desc(column) : asc(column)
  if (!column.notNull) {
    // Postgres puts NULLs first when sorting DESC; unknown salaries belong at the end either way.
    // Only for nullable columns: on applied_on, "nulls last" stops Postgres from reading the
    // (status, applied_on) index backwards, and the default list gets ~15x slower (README).
    primary = sql`${primary} nulls last`
  }
  // Tie-breakers: without a unique last key, rows with the same date can swap places between
  // two requests, and a row would show up on page 1 and again on page 2.
  return [primary, desc(applications.createdAt), asc(applications.id)]
}

/**
 * The service holds the use cases. The controller only translates HTTP into calls here, so the
 * same logic could run from a queue worker or a CLI. Nest creates one instance (a singleton) and
 * injects the database into it.
 */
@Injectable()
export class ApplicationsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(BOSS) private readonly boss: PgBoss,
  ) {}

  /**
   * One page of the list plus the total that matches the filter (ignoring limit/offset), which the
   * controller sends in the X-Total-Count header so a client can draw "page 3 of 7".
   */
  async list(userId: string, query: ListOptions = {}): Promise<{ items: ApplicationRow[]; total: number }> {
    const { limit = DEFAULT_LIMIT, offset = 0, sort = DEFAULT_SORT } = query
    const where = filters(userId, query)

    // The two queries are independent, so they run at the same time on two pool connections.
    const [items, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(applications)
        .where(where)
        .orderBy(...orderBy(sort))
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(applications).where(where),
    ])
    return { items, total }
  }

  /**
   * Someone else's application answers 404, exactly like one that doesn't exist. A 403 would
   * confirm to a stranger that the id is real.
   */
  async get(userId: string, id: string): Promise<ApplicationRow> {
    const [row] = await this.db.select().from(applications).where(owned(userId, id))
    if (!row) throw new NotFoundException(`No application with id ${id}`)
    return row
  }

  async create(userId: string, input: CreateApplicationDto): Promise<ApplicationRow> {
    return this.db.transaction(async (tx) => {
      // RETURNING gives back the row as stored, with the id and timestamps Postgres generated.
      // userId comes from the token, never from the body (the DTO doesn't even accept it).
      const [row] = await tx.insert(applications).values({ ...input, userId }).returning()
      // The first event records the initial status, so the history starts at the beginning.
      const [event] = await tx
        .insert(applicationEvents)
        .values({ applicationId: row.id, fromStatus: null, toStatus: row.status })
        .returning({ id: applicationEvents.id })
      if (row.status === 'Applied') await scheduleFollowUp(this.boss, tx, { applicationId: row.id, eventId: event.id })
      return row
    })
  }

  /**
   * Updates the fields sent, if nobody changed the application since the client read it
   * (optimistic concurrency), and records a status change in application_events in the same
   * transaction: if the event insert fails, the update is rolled back too.
   */
  async update(userId: string, id: string, { version, ...changes }: UpdateApplicationDto): Promise<ApplicationRow> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx.select().from(applications).where(owned(userId, id))
      if (!current) throw new NotFoundException(`No application with id ${id}`) // throwing = rollback
      if (current.version !== version) throw conflict(current.version)
      if (Object.keys(changes).length === 0) return current

      // The version check lives in the WHERE, so the database decides atomically. If another
      // request updated the row after our SELECT, it bumped the version, our UPDATE matches no row,
      // and we answer 409 instead of overwriting their change ("lost update").
      // The same guarantee makes current.status a safe "from" for the event: no lock needed.
      const [row] = await tx
        .update(applications)
        .set({ ...changes, version: sql`${applications.version} + 1` })
        .where(and(owned(userId, id), eq(applications.version, version)))
        .returning()
      if (!row) {
        const [latest] = await tx.select({ version: applications.version }).from(applications).where(owned(userId, id))
        if (!latest) throw new NotFoundException(`No application with id ${id}`) // deleted meanwhile
        throw conflict(latest.version)
      }

      if (row.status !== current.status) {
        const [event] = await tx
          .insert(applicationEvents)
          .values({ applicationId: id, fromStatus: current.status, toStatus: row.status })
          .returning({ id: applicationEvents.id })
        // Same transaction: the job exists if and only if this status change was saved.
        if (row.status === 'Applied') await scheduleFollowUp(this.boss, tx, { applicationId: id, eventId: event.id })
      }
      return row
    })
  }

  /** The status changes of one application, oldest first. 404 if the application doesn't exist. */
  async history(userId: string, id: string): Promise<ApplicationEventRow[]> {
    await this.get(userId, id) // ownership check: events have no user_id of their own
    return this.db
      .select()
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, id))
      .orderBy(asc(applicationEvents.createdAt), asc(applicationEvents.id))
  }

  async remove(userId: string, id: string): Promise<void> {
    const deleted = await this.db.delete(applications).where(owned(userId, id)).returning({ id: applications.id })
    if (deleted.length === 0) throw new NotFoundException(`No application with id ${id}`)
  }

  async stats(userId: string) {
    // The database counts: one row per status travels to Node instead of one row per application.
    // A status with no applications has no group, so it starts at 0 (see the README).
    const groups = await this.db
      .select({ status: applications.status, count: count() })
      .from(applications)
      .where(eq(applications.userId, userId))
      .groupBy(applications.status)
    const byStatus = countByStatus([])
    for (const group of groups) byStatus[group.status] = group.count
    const total = groups.reduce((sum, group) => sum + group.count, 0)
    return { total, byStatus, interviewRate: interviewRate(byStatus) }
  }
}
