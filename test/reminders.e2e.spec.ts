import type { INestApplication } from '@nestjs/common'
import { count, eq, sql } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Database } from '../src/db/database.module.js'
import { reminders } from '../src/db/schema.js'
import { BOSS, FOLLOW_UP_QUEUE } from '../src/queue/queue.module.js'
import { scheduleFollowUp } from '../src/reminders/follow-up.js'
import { FollowUpWorker } from '../src/reminders/follow-up.worker.js'
import { api, createTestApp, registerUser, resetDatabase } from './app.js'

const valid = { company: 'Acme', role: 'Engineer', appliedOn: '2026-11-20' }
const WEEK_MS = 7 * 24 * 60 * 60 * 1000

describe('follow-up reminders through the queue (e2e, real Postgres)', () => {
  let app: INestApplication
  let db: Database
  let token: string
  const http = () => api(app, token)
  const worker = () => app.get(FollowUpWorker)

  /** Jobs as pg-boss stored them, straight from its table. */
  const queuedJobs = async () => {
    const result = await db.execute<{ data: { applicationId: string; eventId: string }; start_after: Date }>(
      sql`select data, start_after from pgboss.job where name = ${FOLLOW_UP_QUEUE} order by created_on`,
    )
    return result.rows
  }
  const historyOf = async (id: string) => (await http().get(`/applications/${id}/history`)).body as { id: string; toStatus: string }[]
  const reminderCount = async () => (await db.select({ n: count() }).from(reminders))[0].n

  beforeAll(async () => {
    ;({ app, db } = await createTestApp())
  })
  beforeEach(async () => {
    await resetDatabase(db)
    ;({ token } = await registerUser(app))
  })
  afterAll(() => app.close())

  describe('scheduling', () => {
    it('schedules a check 7 days after an application is created as Applied', async () => {
      const before = Date.now()
      const { body: created } = await http().post('/applications').send(valid).expect(201)
      const [event] = await historyOf(created.id)

      const jobs = await queuedJobs()
      expect(jobs).toHaveLength(1)
      expect(jobs[0].data).toEqual({ applicationId: created.id, eventId: event.id })
      const due = new Date(jobs[0].start_after).getTime()
      expect(due).toBeGreaterThanOrEqual(before + WEEK_MS - 5000)
      expect(due).toBeLessThanOrEqual(Date.now() + WEEK_MS + 5000)
    })

    it('schedules only when the status becomes Applied', async () => {
      const { body: created } = await http().post('/applications').send({ ...valid, status: 'Wishlist' }).expect(201)
      expect(await queuedJobs()).toHaveLength(0)

      await http().patch(`/applications/${created.id}`).send({ notes: 'researching', version: 1 }).expect(200)
      expect(await queuedJobs()).toHaveLength(0)

      await http().patch(`/applications/${created.id}`).send({ status: 'Applied', version: 2 }).expect(200)
      const history = await historyOf(created.id)
      expect((await queuedJobs()).map((job) => job.data.eventId)).toEqual([history[1].id])
    })

    it('sends the job inside the transaction: a rollback leaves no job behind', async () => {
      const boss = app.get<PgBoss>(BOSS)
      await expect(
        db.transaction(async (tx) => {
          await scheduleFollowUp(boss, tx, { applicationId: crypto.randomUUID(), eventId: crypto.randomUUID() })
          throw new Error('something after it failed')
        }),
      ).rejects.toThrow('something after it failed')
      expect(await queuedJobs()).toHaveLength(0)
    })
  })

  describe('the worker', () => {
    it('creates the reminder once, however many times the job runs', async () => {
      const { body: created } = await http().post('/applications').send(valid)
      const [job] = await queuedJobs()

      expect(await worker().handle(job.data)).toBe('created')
      expect(await worker().handle(job.data)).toBe('already-created') // a retry or duplicate delivery
      expect(await reminderCount()).toBe(1)

      const { body: list } = await http().get('/reminders').expect(200)
      expect(list).toEqual([expect.objectContaining({ applicationId: created.id, company: 'Acme', role: 'Engineer' })])
    })

    it('does nothing if the status changed in the meantime', async () => {
      const { body: created } = await http().post('/applications').send(valid)
      const [job] = await queuedJobs()
      await http().patch(`/applications/${created.id}`).send({ status: 'Interview', version: 1 }).expect(200)

      expect(await worker().handle(job.data)).toBe('status-changed')
      expect(await reminderCount()).toBe(0)
    })

    it('lets only the newest job decide after Applied → Interview → Applied', async () => {
      const { body: created } = await http().post('/applications').send(valid)
      await http().patch(`/applications/${created.id}`).send({ status: 'Interview', version: 1 }).expect(200)
      await http().patch(`/applications/${created.id}`).send({ status: 'Applied', version: 2 }).expect(200)
      const [oldJob, newJob] = await queuedJobs()

      expect(await worker().handle(oldJob.data)).toBe('status-changed')
      expect(await worker().handle(newJob.data)).toBe('created')
    })

    it('does nothing if the application was deleted', async () => {
      const { body: created } = await http().post('/applications').send(valid)
      const [job] = await queuedJobs()
      await http().delete(`/applications/${created.id}`).expect(204)
      expect(await worker().handle(job.data)).toBe('application-deleted')
    })
  })

  it('runs end to end: a due job is picked up by the worker and becomes a reminder', async () => {
    const { body: created } = await http().post('/applications').send(valid)
    const [{ data }] = await queuedJobs()
    // Same payload, due now instead of in 7 days, so the running worker picks it up.
    await app.get<PgBoss>(BOSS).send(FOLLOW_UP_QUEUE, data)

    const deadline = Date.now() + 10_000
    while ((await reminderCount()) === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200))

    const { body: list } = await http().get('/reminders').expect(200)
    expect(list.map((r: { applicationId: string }) => r.applicationId)).toEqual([created.id])

    // Someone else doesn't see it.
    const bruno = api(app, (await registerUser(app, 'bruno@example.com')).token)
    expect((await bruno.get('/reminders').expect(200)).body).toEqual([])
  })
})
