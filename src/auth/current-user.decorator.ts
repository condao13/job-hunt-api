import { createParamDecorator, type ExecutionContext } from '@nestjs/common'
import type { Request } from 'express'

/** Who is calling, as the auth guard found it in the token. */
export interface AuthUser {
  id: string
  email: string
}

/** In a controller: `list(@CurrentUser() user: AuthUser)`. Only valid on routes behind the guard. */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): AuthUser => {
  const request = context.switchToHttp().getRequest<Request & { user: AuthUser }>()
  return request.user
})
