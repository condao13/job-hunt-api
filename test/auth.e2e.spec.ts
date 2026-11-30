import type { INestApplication } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Database } from '../src/db/database.module.js'
import { users } from '../src/db/schema.js'
import { api, createTestApp, registerUser, resetDatabase } from './app.js'

const password = 'correct horse battery staple'
const valid = { company: 'Acme', role: 'Engineer', appliedOn: '2026-11-20' }

describe('auth (e2e, real Postgres)', () => {
  let app: INestApplication
  let db: Database
  const anonymous = () => request(app.getHttpServer())

  beforeAll(async () => {
    ;({ app, db } = await createTestApp())
  })
  beforeEach(() => resetDatabase(db))
  afterAll(() => app.close())

  describe('register and login', () => {
    it('registers, stores only an argon2 hash, and returns a working token', async () => {
      const res = await anonymous().post('/auth/register').send({ email: ' Ana@Example.COM ', password }).expect(201)
      expect(res.body).toMatchObject({ tokenType: 'Bearer', expiresIn: 3600, user: { email: 'ana@example.com' } })
      expect(JSON.stringify(res.body)).not.toContain(password)

      const [stored] = await db.select().from(users).where(eq(users.email, 'ana@example.com'))
      expect(stored.passwordHash).toMatch(/^\$argon2id\$/)
      expect(stored.passwordHash).not.toContain(password)

      await anonymous().get('/applications').set('Authorization', `Bearer ${res.body.accessToken}`).expect(200)
    })

    it('answers 409 for an email that already exists, whatever the case', async () => {
      await registerUser(app, 'ana@example.com')
      await anonymous().post('/auth/register').send({ email: 'ANA@example.com', password }).expect(409)
    })

    it('validates the sign-up', async () => {
      await anonymous().post('/auth/register').send({ email: 'not-an-email', password }).expect(400)
      await anonymous().post('/auth/register').send({ email: 'ana@example.com', password: 'short' }).expect(400)
      await anonymous().post('/auth/register').send({ email: 'ana@example.com', password: 'x'.repeat(129) }).expect(400)
    })

    it('logs in, and gives the same 401 for a wrong password and an unknown email', async () => {
      await registerUser(app, 'ana@example.com')
      const ok = await anonymous().post('/auth/login').send({ email: 'ANA@example.com', password }).expect(200)
      expect(ok.body.accessToken).toEqual(expect.any(String))

      const wrongPassword = await anonymous().post('/auth/login').send({ email: 'ana@example.com', password: 'wrong password' }).expect(401)
      const unknownEmail = await anonymous().post('/auth/login').send({ email: 'bruno@example.com', password }).expect(401)
      expect(wrongPassword.body.message).toBe(unknownEmail.body.message)
    })

    it('never lets anyone log in as the placeholder account from the migration', async () => {
      await db.insert(users).values({ email: 'legacy@jobhunt.local', passwordHash: '!' })
      await anonymous().post('/auth/login').send({ email: 'legacy@jobhunt.local', password: '!' }).expect(401)
    })
  })

  describe('the guard', () => {
    it('answers 401 without a token, with a malformed one, or with the wrong scheme', async () => {
      const { token } = await registerUser(app)
      await anonymous().get('/applications').expect(401)
      await anonymous().get('/applications').set('Authorization', 'Bearer not-a-jwt').expect(401)
      await anonymous().get('/applications').set('Authorization', `Basic ${token}`).expect(401)
      await anonymous().post('/applications').send(valid).expect(401)
    })

    it('rejects a token signed with another key or already expired', async () => {
      const { user } = await registerUser(app)
      const payload = { sub: user.id, email: user.email }
      const forged = await new JwtService({ secret: 'someone-elses-key' }).signAsync(payload)
      const expired = await app.get(JwtService).signAsync(payload, { expiresIn: -10 })

      await anonymous().get('/applications').set('Authorization', `Bearer ${forged}`).expect(401)
      await anonymous().get('/applications').set('Authorization', `Bearer ${expired}`).expect(401)
    })

    it('keeps the health check public', async () => {
      await anonymous().get('/health').expect(200)
    })
  })

  describe('each user sees only their own applications', () => {
    it('hides Ana’s data from Bruno on every route', async () => {
      const ana = api(app, (await registerUser(app, 'ana@example.com')).token)
      const bruno = api(app, (await registerUser(app, 'bruno@example.com')).token)
      const { body: anas } = await ana.post('/applications').send(valid).expect(201)

      const list = await bruno.get('/applications').expect(200)
      expect(list.body).toEqual([])
      expect(list.headers['x-total-count']).toBe('0')
      expect((await bruno.get('/applications/stats').expect(200)).body.total).toBe(0)

      // 404, not 403: Bruno can't even tell that the id exists.
      await bruno.get(`/applications/${anas.id}`).expect(404)
      await bruno.get(`/applications/${anas.id}/history`).expect(404)
      await bruno.patch(`/applications/${anas.id}`).send({ status: 'Rejected', version: 1 }).expect(404)
      await bruno.delete(`/applications/${anas.id}`).expect(404)

      // ...and nothing he tried changed it.
      const { body: still } = await ana.get(`/applications/${anas.id}`).expect(200)
      expect(still).toMatchObject({ status: 'Applied', version: 1 })
      expect((await ana.get('/applications/stats')).body.total).toBe(1)
    })

    it('ignores an owner sent in the body', async () => {
      const ana = await registerUser(app, 'ana@example.com')
      const bruno = await registerUser(app, 'bruno@example.com')
      // The DTO doesn't declare userId, so the ValidationPipe refuses it instead of trusting it.
      await api(app, bruno.token).post('/applications').send({ ...valid, userId: ana.user.id }).expect(400)
    })
  })
})
