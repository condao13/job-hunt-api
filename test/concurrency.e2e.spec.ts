import type { INestApplication } from '@nestjs/common'
import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Database } from '../src/db/database.module.js'
import { applicationEvents, applications } from '../src/db/schema.js'
import { api, createTestApp, registerUser, resetDatabase } from './app.js'

const valid = { company: 'Acme', role: 'Engineer', appliedOn: '2026-11-20' }

describe('optimistic concurrency (e2e, real Postgres)', () => {
  let app: INestApplication
  let db: Database
  let token: string
  let userId: string
  const http = () => api(app, token)
  const create = async () => (await http().post('/applications').send(valid).expect(201)).body

  beforeAll(async () => {
    ;({ app, db } = await createTestApp())
  })
  beforeEach(async () => {
    await resetDatabase(db)
    ;({ token, user: { id: userId } } = await registerUser(app))
  })
  afterAll(() => app.close())

  it('starts at version 1 and adds 1 on every update', async () => {
    const created = await create()
    expect(created.version).toBe(1)
    const first = await http().patch(`/applications/${created.id}`).send({ notes: 'a', version: 1 }).expect(200)
    const second = await http().patch(`/applications/${created.id}`).send({ notes: 'b', version: 2 }).expect(200)
    expect([first.body.version, second.body.version]).toEqual([2, 3])
    expect((await http().get(`/applications/${created.id}`)).body.version).toBe(3)
  })

  it('refuses a stale edit with 409 instead of losing the other one', async () => {
    const created = await create()
    // Ana and Bruno both open the application at version 1.
    await http().patch(`/applications/${created.id}`).send({ notes: 'Recruiter called', version: 1 }).expect(200) // Ana
    const stale = await http().patch(`/applications/${created.id}`).send({ status: 'Rejected', version: 1 }).expect(409) // Bruno
    expect(stale.body).toMatchObject({ statusCode: 409, currentVersion: 2 })

    const { body: now } = await http().get(`/applications/${created.id}`)
    expect(now).toMatchObject({ notes: 'Recruiter called', status: 'Applied', version: 2 }) // Ana's edit survived

    // Bruno reloads, sees Ana's note, and applies his change on top of it.
    await http().patch(`/applications/${created.id}`).send({ status: 'Rejected', version: now.version }).expect(200)
  })

  it('answers 409 when the row changes between the read and the write', async () => {
    const created = await create()
    let patch!: Promise<request.Response>

    await db.transaction(async (tx) => {
      // Another request has already updated the row (version 1 → 2) but hasn't committed yet...
      await tx
        .update(applications)
        .set({ status: 'Interview', version: sql`${applications.version} + 1` })
        .where(eq(applications.id, created.id))
      await tx.insert(applicationEvents).values({ applicationId: created.id, fromStatus: 'Applied', toStatus: 'Interview' })
      // ...when a PATCH based on version 1 arrives. Its SELECT still sees version 1 (uncommitted
      // data is invisible), so only the version check in the UPDATE's WHERE can catch this.
      patch = http().patch(`/applications/${created.id}`).send({ status: 'Rejected', version: 1 }).then((res) => res)
      await new Promise((resolve) => setTimeout(resolve, 300))
    })

    const res = await patch
    expect(res.status).toBe(409)
    expect(res.body.currentVersion).toBe(2)
    const { body: events } = await http().get(`/applications/${created.id}/history`)
    expect(events.map((e: { toStatus: string }) => e.toStatus)).toEqual(['Applied', 'Interview'])
  })

  it('requires a valid version', async () => {
    const created = await create()
    await http().patch(`/applications/${created.id}`).send({ notes: 'x' }).expect(400)
    await http().patch(`/applications/${created.id}`).send({ notes: 'x', version: 0 }).expect(400)
    await http().patch(`/applications/${created.id}`).send({ notes: 'x', version: '1' }).expect(400)
  })

  it('still answers 404 (not 409) for an unknown id', async () => {
    await http().patch('/applications/00000000-0000-4000-8000-000000000000').send({ notes: 'x', version: 1 }).expect(404)
  })

  it('does not bump the version when nothing changes', async () => {
    const created = await create()
    const res = await http().patch(`/applications/${created.id}`).send({ version: 1 }).expect(200)
    expect(res.body.version).toBe(1)
  })
})
