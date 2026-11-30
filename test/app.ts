import type { INestApplication } from '@nestjs/common'
import { Test, type TestingModuleBuilder } from '@nestjs/testing'
import { sql } from 'drizzle-orm'
import request from 'supertest'
import { AppModule } from '../src/app.module.js'
import { DB, type Database } from '../src/db/database.module.js'
import { runMigrations } from '../src/db/migrate.js'
import { configureApp } from '../src/main.js'

/**
 * Boots the real application (same modules, same pipes) against the test database.
 * Nothing is mocked: the tests prove the HTTP layer, the validation and the SQL together.
 */
export async function createTestApp(
  // Swap providers for fakes when a test needs to (a captured log stream, a fake LLM client...).
  customize: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) => builder,
): Promise<{ app: INestApplication; db: Database }> {
  await runMigrations(process.env.DATABASE_URL)
  const moduleRef = await customize(Test.createTestingModule({ imports: [AppModule] })).compile()
  const app = moduleRef.createNestApplication()
  configureApp(app)
  await app.init()
  return { app, db: app.get<Database>(DB) }
}

/** Empties the tables between tests, so each test starts from a known state. */
export async function resetDatabase(db: Database) {
  await db.execute(sql`truncate table users, applications restart identity cascade`)
  await db.execute(sql`truncate table pgboss.job`) // queued jobs from earlier tests
}

/** Signs up through the real endpoint and returns the token and the user. */
export async function registerUser(app: INestApplication, email = 'ana@example.com') {
  const res = await request(app.getHttpServer())
    .post('/auth/register')
    .send({ email, password: 'correct horse battery staple' })
    .expect(201)
  return { token: res.body.accessToken as string, user: res.body.user as { id: string; email: string } }
}

/** supertest with `Authorization: Bearer <token>` already set on every request. */
export function api(app: INestApplication, token?: string) {
  const server = app.getHttpServer()
  const withAuth = (test: request.Test) => (token ? test.set('Authorization', `Bearer ${token}`) : test)
  return {
    get: (url: string) => withAuth(request(server).get(url)),
    post: (url: string) => withAuth(request(server).post(url)),
    patch: (url: string) => withAuth(request(server).patch(url)),
    delete: (url: string) => withAuth(request(server).delete(url)),
  }
}
