import { SetMetadata } from '@nestjs/common'

export const IS_PUBLIC = 'isPublic'

/**
 * The auth guard is global, so every route needs a token unless it says otherwise. Secure by
 * default: a new controller can't be left open by forgetting a decorator. Only login, register and
 * the health check are public.
 */
export const Public = () => SetMetadata(IS_PUBLIC, true)
