import type { INestApplication } from '@nestjs/common'
import { count, eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Database } from '../src/db/database.module.js'
import { applicationEvents, applications } from '../src/db/schema.js'
import { api, createTestApp, registerUser, resetDatabase } from './app.js'

const valid = { company: 'Acme', role: 'Engineer', appliedOn: '2026-11-20' }
const transitions = (events: { fromStatus: string | null; toStatus: string }[]) =>
  events.map((e) => `${e.fromStatus ?? '∅'}→${e.toStatus}`)

describe('status history (e2e, real Postgres)', () => {
  let app: INestApplication
  let db: Database
  let token: string
  let userId: string
  const http = () => api(app, token)

  beforeAll(async () => {
    ;({ app, db } = await createTestApp())
  })
  beforeEach(async () => {
    await resetDatabase(db)
    ;({ token, user: { id: userId } } = await registerUser(app))
  })
  afterAll(() => app.close())

  it('records the initial status and every change, oldest first', async () => {
    const { body: created } = await http().post('/applications').send(valid).expect(201)
    let version = created.version
    const patch = async (changes: object) => {
      const res = await http().patch(`/applications/${created.id}`).send({ ...changes, version }).expect(200)
      version = res.body.version
    }
    await patch({ status: 'Interview' })
    await patch({ notes: 'Call went well' }) // no status change
    await patch({ status: 'Interview' }) // same status
    await patch({ status: 'Offer' })

    const res = await http().get(`/applications/${created.id}/history`).expect(200)
    expect(transitions(res.body)).toEqual(['∅→Applied', 'Applied→Interview', 'Interview→Offer'])
    expect(res.body[0]).toMatchObject({ applicationId: created.id })
  })

  it('answers 404 for an unknown application and 400 for a bad id', async () => {
    await http().get('/applications/00000000-0000-4000-8000-000000000000/history').expect(404)
    await http().get('/applications/123/history').expect(400)
  })

  it('deletes the history with the application (ON DELETE CASCADE)', async () => {
    const { body: created } = await http().post('/applications').send(valid)
    await http().patch(`/applications/${created.id}`).send({ status: 'Rejected', version: 1 }).expect(200)
    await http().delete(`/applications/${created.id}`).expect(204)

    const [{ left }] = await db.select({ left: count() }).from(applicationEvents).where(eq(applicationEvents.applicationId, created.id))
    expect(left).toBe(0)
  })

  it('rolls the update back when the event cannot be written', async () => {
    const { body: created } = await http().post('/applications').send(valid)
    // Make the second write of the transaction fail on purpose: no event may go to Offer.
    await db.execute(sql`alter table application_events add constraint test_no_offer check (to_status <> 'Offer')`)
    try {
      await http().patch(`/applications/${created.id}`).send({ status: 'Offer', notes: 'should not stick', version: 1 }).expect(500)
    } finally {
      await db.execute(sql`alter table application_events drop constraint test_no_offer`)
    }

    // The update ran first and succeeded, but the transaction undid it with the failed insert.
    const [row] = await db.select().from(applications).where(eq(applications.id, created.id))
    expect(row).toMatchObject({ status: 'Applied', notes: '', version: 1 })
    const history = await http().get(`/applications/${created.id}/history`).expect(200)
    expect(transitions(history.body)).toEqual(['∅→Applied'])
  })

})
