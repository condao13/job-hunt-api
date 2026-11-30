import { ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import argon2 from 'argon2'
import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { config } from '../config.js'
import { DB, type Database } from '../db/database.module.js'
import { users, type UserRow } from '../db/schema.js'
import type { TokenPayload } from './auth.guard.js'
import type { LoginDto, RegisterDto, TokenResponse } from './dto/auth.dto.js'

@Injectable()
export class AuthService {
  /**
   * A real argon2 hash of a random value, used when the email doesn't exist. Login then takes the
   * same time either way, so response times don't reveal which emails have accounts.
   */
  private readonly dummyHash = argon2.hash(randomUUID())

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly jwt: JwtService,
  ) {}

  async register({ email, password }: RegisterDto): Promise<TokenResponse> {
    // argon2id: slow on purpose and memory-hard, so stolen hashes are expensive to brute-force.
    // The salt is random per user and stored inside the hash string ($argon2id$v=19$m=...).
    const passwordHash = await argon2.hash(password)
    try {
      const [user] = await this.db.insert(users).values({ email, passwordHash }).returning()
      return this.issueToken(user)
    } catch (error) {
      // Let the unique constraint decide instead of "SELECT, then INSERT": two sign-ups with the
      // same email at the same time can't both pass. 23505 = unique_violation.
      if (pgErrorCode(error) === '23505') throw new ConflictException('This email is already registered')
      throw error
    }
  }

  async login({ email, password }: LoginDto): Promise<TokenResponse> {
    const [user] = await this.db.select().from(users).where(eq(users.email, email))
    const valid = await verifyPassword(user?.passwordHash ?? (await this.dummyHash), password)
    // Same answer for "no such email" and "wrong password".
    if (!user || !valid) throw new UnauthorizedException('Wrong email or password')
    return this.issueToken(user)
  }

  private async issueToken(user: UserRow): Promise<TokenResponse> {
    const payload: TokenPayload = { sub: user.id, email: user.email }
    return {
      accessToken: await this.jwt.signAsync(payload),
      tokenType: 'Bearer',
      expiresIn: config.jwt.expiresInSeconds,
      user: { id: user.id, email: user.email },
    }
  }
}

/** argon2.verify throws on something that isn't an argon2 hash (like the legacy account's "!"). */
async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password)
  } catch {
    return false
  }
}

/** Drizzle wraps driver errors; the Postgres error code is on the error or on its cause. */
function pgErrorCode(error: unknown): string | undefined {
  const withCode = (value: unknown) => (value as { code?: unknown } | undefined)?.code
  const code = withCode(error) ?? withCode((error as { cause?: unknown } | undefined)?.cause)
  return typeof code === 'string' ? code : undefined
}
