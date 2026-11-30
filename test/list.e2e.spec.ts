import type { INestApplication } from '@nestjs/common'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Database } from '../src/db/database.module.js'
import { applications, type NewApplicationRow } from '../src/db/schema.js'
import { api, createTestApp, registerUser, resetDatabase } from './app.js'

const base = { company: 'Acme', role: 'Engineer', appliedOn: '2026-11-01', region: 'LATAM' }

describe('GET /applications: pagination, sorting and search (e2e, real Postgres)', () => {
  let app: INestApplication
  let db: Database
  let token: string
  let userId: string
  const http = () => api(app, token)
  const companies = (res: { body: { company: string }[] }) => res.body.map((a: { company: string }) => a.company)

  /** Inserts straight into the table: faster than one POST per row when a test needs many rows. */
  const insert = (rows: Partial<NewApplicationRow>[]) =>
    db.insert(applications).values(rows.map((row) => ({ ...base, userId, ...row })))

  beforeAll(async () => {
    ;({ app, db } = await createTestApp())
  })
  beforeEach(async () => {
    await resetDatabase(db)
    ;({ token, user: { id: userId } } = await registerUser(app))
  })
  afterAll(() => app.close())

  it('pages with limit and offset and sends the total in X-Total-Count', async () => {
    await insert([1, 2, 3, 4, 5].map((day) => ({ company: `C${day}`, appliedOn: `2026-11-0${day}` })))

    // Newest first: C5 C4 | C3 C2 | C1
    const page2 = await http().get('/applications?limit=2&offset=2').expect(200)
    expect(companies(page2)).toEqual(['C3', 'C2'])
    expect(page2.headers['x-total-count']).toBe('5')

    const pastTheEnd = await http().get('/applications?limit=2&offset=10').expect(200)
    expect(pastTheEnd.body).toEqual([])
    expect(pastTheEnd.headers['x-total-count']).toBe('5')
  })

  it('returns 20 items when no limit is sent', async () => {
    await insert(Array.from({ length: 25 }, (_, i) => ({ company: `C${i}` })))
    const res = await http().get('/applications').expect(200)
    expect(res.body).toHaveLength(20)
    expect(res.headers['x-total-count']).toBe('25')
  })

  it('sorts by a whitelisted field in both directions, unknown salaries last', async () => {
    await insert([
      { company: 'Bravo', salaryUsd: 5000 },
      { company: 'Alpha', salaryUsd: null },
      { company: 'Charlie', salaryUsd: 7000 },
    ])
    const sorted = async (sort: string) => companies(await http().get('/applications').query({ sort }).expect(200))

    expect(await sorted('company')).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(await sorted('-company')).toEqual(['Charlie', 'Bravo', 'Alpha'])
    expect(await sorted('salaryUsd')).toEqual(['Bravo', 'Charlie', 'Alpha'])
    expect(await sorted('-salaryUsd')).toEqual(['Charlie', 'Bravo', 'Alpha'])
  })

  it('counts only the applications that match the status filter', async () => {
    await insert([{ status: 'Interview' }, { status: 'Interview' }, { status: 'Applied' }])
    const res = await http().get('/applications?status=Interview&limit=1').expect(200)
    expect(res.body).toHaveLength(1)
    expect(res.headers['x-total-count']).toBe('2')
  })

  it('never shows the same row on two pages when the sort key ties', async () => {
    // One INSERT: same applied_on and, since now() is fixed per transaction, the same created_at too.
    // Only the id tie-breaker keeps the order stable here.
    await insert(Array.from({ length: 10 }, (_, i) => ({ company: `Same day ${i}` })))
    const ids: string[] = []
    for (const offset of [0, 3, 6, 9]) {
      const res = await http().get('/applications').query({ limit: 3, offset }).expect(200)
      ids.push(...res.body.map((a: { id: string }) => a.id))
    }
    expect(ids).toHaveLength(10)
    expect(new Set(ids).size).toBe(10)
  })

  it.each([
    { sort: 'password' },
    { sort: 'appliedOn; drop table applications' },
    { sort: '-' },
    { limit: 0 },
    { limit: 101 },
    { limit: 'abc' },
    { limit: 2.5 },
    { offset: -1 },
  ])('answers 400 for %o', async (query) => {
    await http().get('/applications').query(query).expect(400)
  })

  it('searches company and role without caring about case', async () => {
    await insert([
      { company: 'Acme Corp', role: 'Backend Engineer' },
      { company: 'Globex', role: 'ACME integrations', status: 'Interview' },
      { company: 'Initech', role: 'Frontend Engineer' },
    ])
    const search = (query: Record<string, string>) => http().get('/applications').query(query).expect(200)

    const acme = await search({ q: 'acme' })
    expect(companies(acme).sort()).toEqual(['Acme Corp', 'Globex'])
    expect(acme.headers['x-total-count']).toBe('2')

    expect(companies(await search({ q: '  ENGINEER ' }))).toHaveLength(2) // trimmed, any case
    expect(companies(await search({ q: 'acme', status: 'Interview' }))).toEqual(['Globex'])
    expect(companies(await search({ q: 'nothing like this' }))).toEqual([])
  })

  it('treats % and _ typed by the user as plain characters', async () => {
    await insert([{ company: '100% Remote Co' }, { company: 'Plain Co' }, { company: 'snake_case Labs' }, { company: 'snakeXcase' }])
    const search = async (q: string) => companies(await http().get('/applications').query({ q }).expect(200))

    expect(await search('%')).toEqual(['100% Remote Co'])
    expect(await search('snake_case')).toEqual(['snake_case Labs'])
  })

  it('answers 400 for a search longer than 100 characters', async () => {
    await http().get('/applications').query({ q: 'a'.repeat(101) }).expect(400)
  })

  it('lets a browser on another origin read X-Total-Count and X-Request-Id (CORS)', async () => {
    const res = await http().get('/applications').set('Origin', 'http://localhost:5173').expect(200)
    expect(res.headers['access-control-expose-headers'].split(',')).toEqual(['X-Total-Count', 'X-Request-Id'])
  })
})
