import { Injectable, Inject, ForbiddenException } from '@nestjs/common'
import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { isCsrfValid } from '@authcore/core'
import type { RequestHeaders } from '@authcore/core'
import { AUTH_COOKIE_NAME, AUTH_CSRF_ENABLED } from './constants.js'

/**
 * CSRF guard for your own controllers. State-changing requests that carry an auth cookie must
 * echo the `${cookieName}_csrf` cookie in the `X-CSRF-Token` header. Requests without any auth
 * cookie are let through. `AuthController` enforces the same rule by itself.
 *
 * If `session.csrf: false` (default), this guard is a no-op.
 *
 * Wire it globally in `main.ts` to protect all state-changing endpoints:
 *
 * ```ts
 * const app = await NestFactory.create(AppModule)
 * app.useGlobalGuards(app.get(CsrfGuard))
 * ```
 *
 * Or apply per-controller with `@UseGuards(CsrfGuard)`.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    @Inject(AUTH_CSRF_ENABLED) private readonly enabled: boolean,
    @Inject(AUTH_COOKIE_NAME) private readonly cookieName: string,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.enabled) return true
    const { method = 'GET', headers } = context
      .switchToHttp()
      .getRequest<{ method?: string; headers: RequestHeaders }>()
    if (!isCsrfValid(method, headers, this.cookieName)) {
      throw new ForbiddenException({ error: 'CSRF token missing or invalid', code: 'CSRF_INVALID' })
    }
    return true
  }
}
