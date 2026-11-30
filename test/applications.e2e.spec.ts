import type { INestApplication } from '@nestjs/common'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Database } from '../src/db/database.module.js'
import { api, createTestApp, registerUser, resetDatabase } from './app.js'

const valid = {
  company: 'Acme',
  role: 'Full-Stack Engineer',
  appliedOn: '2026-11-20',
  salaryUsd: 4500,
  region: 'LATAM',
}

describe('/applications (e2e, real Postgres)', () => {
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

  it('creates an application with defaults and reads it back', async () => {
    const created = await http().post('/applications').send(valid).expect(201)
    expect(created.body).toMatchObject({ ...valid, status: 'Applied', link: '', notes: '', version: 1 })
    expect(created.body.id).toMatch(/^[0-9a-f-]{36}$/)

    const read = await http().get(`/applications/${created.body.id}`).expect(200)
    expect(read.body).toEqual(created.body)
  })

  it('trims text and answers 400 with every problem found', async () => {
    const res = await http()
      .post('/applications')
      .send({ company: '   ', role: 'Dev', appliedOn: '30/11/2026', salaryUsd: -5, link: 'example.com' })
      .expect(400)
    const messages: string[] = res.body.message
    expect(messages.some((m) => m.startsWith('company'))).toBe(true)
    expect(messages.some((m) => m.startsWith('appliedOn'))).toBe(true)
    expect(messages.some((m) => m.startsWith('salaryUsd'))).toBe(true)
    expect(messages.some((m) => m.startsWith('link'))).toBe(true)
  })

  it('rejects properties the API does not know', async () => {
    await http().post('/applications').send({ ...valid, isAdmin: true }).expect(400)
  })

  it('accepts an unknown salary (null)', async () => {
    const res = await http().post('/applications').send({ ...valid, salaryUsd: null }).expect(201)
    expect(res.body.salaryUsd).toBeNull()
  })

  it('lists newest first and filters by status', async () => {
    await http().post('/applications').send({ ...valid, company: 'Old', appliedOn: '2026-10-01' })
    await http().post('/applications').send({ ...valid, company: 'New', appliedOn: '2026-11-25', status: 'Interview' })

    const all = await http().get('/applications').expect(200)
    expect(all.body.map((a: { company: string }) => a.company)).toEqual(['New', 'Old'])

    const interviews = await http().get('/applications?status=Interview').expect(200)
    expect(interviews.body).toHaveLength(1)
    await http().get('/applications?status=Hired').expect(400)
  })

  it('updates only the fields sent and moves updatedAt forward', async () => {
    const { body: created } = await http().post('/applications').send(valid)
    const { body: updated } = await http()
      .patch(`/applications/${created.id}`)
      .send({ status: 'Interview', version: created.version })
      .expect(200)
    expect(updated).toMatchObject({ status: 'Interview', company: 'Acme', salaryUsd: 4500, version: 2 })
    expect(Date.parse(updated.updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt))
  })

  it('deletes, then answers 404 for that id', async () => {
    const { body: created } = await http().post('/applications').send(valid)
    await http().delete(`/applications/${created.id}`).expect(204)
    await http().get(`/applications/${created.id}`).expect(404)
    await http().delete(`/applications/${created.id}`).expect(404)
  })

  it('answers 400 for ids that are not UUIDs', async () => {
    await http().get('/applications/123').expect(400)
  })

  it('computes stats', async () => {
    for (const status of ['Wishlist', 'Applied', 'Interview', 'Rejected']) {
      await http().post('/applications').send({ ...valid, status })
    }
    const res = await http().get('/applications/stats').expect(200)
    expect(res.body).toEqual({
      total: 4,
      byStatus: { Wishlist: 1, Applied: 1, Interview: 1, Offer: 0, Rejected: 1 },
      interviewRate: 1 / 3,
    })
  })

  it('computes stats on an empty table', async () => {
    const res = await http().get('/applications/stats').expect(200)
    expect(res.body).toEqual({
      total: 0,
      byStatus: { Wishlist: 0, Applied: 0, Interview: 0, Offer: 0, Rejected: 0 },
      interviewRate: null,
    })
  })

  it('health check reaches the database', async () => {
    await http().get('/health').expect(200, { status: 'ok', database: 'up' })
  })
})
