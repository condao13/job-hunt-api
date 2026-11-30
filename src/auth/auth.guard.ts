import { type CanActivate, type ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { JwtService } from '@nestjs/jwt'
import type { Request } from 'express'
import type { AuthUser } from './current-user.decorator.js'
import { IS_PUBLIC } from './public.decorator.js'

/** What we put in the token. `sub` (subject) is the standard JWT claim for "who this is about". */
export interface TokenPayload {
  sub: string
  email: string
}

/**
 * Runs before every handler (registered as APP_GUARD). Reads `Authorization: Bearer <token>`,
 * checks the signature and the expiry, and puts the user on the request. Any problem is a 401:
 * "we don't know who you are". (403 would be "we know who you are, and you can't do this".)
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])
    if (isPublic) return true

    const request = context.switchToHttp().getRequest<Request & { user?: AuthUser }>()
    const [scheme, token] = request.headers.authorization?.split(' ') ?? []
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Missing bearer token')

    try {
      const payload = await this.jwt.verifyAsync<TokenPayload>(token)
      request.user = { id: payload.sub, email: payload.email }
      return true
    } catch {
      // Bad signature, expired, malformed: the client doesn't need to know which.
      throw new UnauthorizedException('Invalid or expired token')
    }
  }
}
