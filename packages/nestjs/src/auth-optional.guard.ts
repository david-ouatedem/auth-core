import { Injectable, Inject, Optional } from '@nestjs/common'
import type { CanActivate, ExecutionContext } from '@nestjs/common'
import type { AuthCore } from '@authcore/core'
import { DEFAULT_COOKIE_NAME, extractAccessToken } from '@authcore/core'
import { AUTH_CORE, AUTH_COOKIE_NAME } from './constants.js'

/**
 * Guard that optionally attaches `request.user` if a valid token is present.
 * Never rejects the request. Use for routes that behave differently
 * based on authentication state.
 *
 * @example
 * ```ts
 * @UseGuards(AuthOptionalGuard)
 * @Get('public')
 * getPublic(@CurrentUser() user: PublicUser | undefined) {
 *   return { user: user ?? null }
 * }
 * ```
 */
@Injectable()
export class AuthOptionalGuard implements CanActivate {
  constructor(
    @Inject(AUTH_CORE) private readonly auth: AuthCore,
    @Optional() @Inject(AUTH_COOKIE_NAME) private readonly cookieName: string = DEFAULT_COOKIE_NAME,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest()
    const token = extractAccessToken(request.headers, this.cookieName)

    if (token) {
      const user = await this.auth.verifyToken(token)
      if (user) {
        request.user = user
      }
    }

    return true
  }
}
