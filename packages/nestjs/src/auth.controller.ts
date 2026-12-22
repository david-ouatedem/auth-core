import {
  All,
  Controller,
  Get,
  HttpException,
  Inject,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common'
import type { Request, Response } from 'express'
import type { AuthCore, AuthHttpHandler, AuthHttpOptions, AuthRouteName } from '@authcore/core'
import { AUTH_ROUTES, createHttpHandler } from '@authcore/core'
import { Public } from './decorators.js'
import { AUTH_CORE, AUTH_MODULE_OPTIONS } from './constants.js'

/**
 * Exposes every auth endpoint under `/auth`. Marked `@Public()` so that a globally registered
 * `AuthGuard` does not lock people out of signing in: the protected endpoints check the session
 * themselves.
 */
@Public()
@Controller('auth')
export class AuthController {
  private readonly handler: AuthHttpHandler

  constructor(
    @Inject(AUTH_CORE) auth: AuthCore,
    @Inject(AUTH_MODULE_OPTIONS) options: AuthHttpOptions,
  ) {
    this.handler = createHttpHandler(auth, options)
  }

  @Post('register')
  register(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('register', req, res)
  }

  @Post('login')
  login(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('login', req, res)
  }

  @Post('logout')
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('logout', req, res)
  }

  @Get('me')
  me(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('me', req, res)
  }

  @Post('verify-email')
  verifyEmail(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('verifyEmail', req, res)
  }

  @Post('resend-verification')
  resendVerification(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('resendVerification', req, res)
  }

  @Post('forgot-password')
  forgotPassword(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('forgotPassword', req, res)
  }

  @Post('reset-password')
  resetPassword(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('resetPassword', req, res)
  }

  @Post('invite')
  invite(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('invite', req, res)
  }

  @Post('accept-invitation')
  acceptInvitation(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('acceptInvitation', req, res)
  }

  @Post('refresh')
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('refresh', req, res)
  }

  @Post('revoke')
  revoke(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('revoke', req, res)
  }

  @Post('2fa/setup')
  setupTwoFactor(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('setupTwoFactor', req, res)
  }

  @Post('2fa/enable')
  enableTwoFactor(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('enableTwoFactor', req, res)
  }

  @Post('2fa/disable')
  disableTwoFactor(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('disableTwoFactor', req, res)
  }

  @Post('2fa/verify')
  verifyTwoFactor(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('verifyTwoFactor', req, res)
  }

  @Post('2fa/recovery')
  useRecoveryCode(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('useRecoveryCode', req, res)
  }

  @Post('magic-link')
  sendMagicLink(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('sendMagicLink', req, res)
  }

  @Get('magic-link/consume')
  consumeMagicLink(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.run('consumeMagicLink', req, res)
  }

  @Get('oauth/:provider')
  oauth(
    @Param('provider') provider: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.run('oauth', req, res, provider)
  }

  /** GET for most providers, POST for Apple. */
  @All('oauth/:provider/callback')
  oauthCallback(
    @Param('provider') provider: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.run('oauthCallback', req, res, provider)
  }

  private async run(route: AuthRouteName, req: Request, res: Response, provider?: string): Promise<unknown> {
    const { status, headers, cookies, body } = await this.handler.handle(route, {
      method: req.method,
      headers: req.headers,
      body: req.body as unknown,
      query: req.query,
      mountPath: mountPathOf(req, route),
      ...(provider !== undefined ? { provider } : {}),
    })
    res.set(headers)
    for (const cookie of cookies) res.append('Set-Cookie', cookie)
    // Thrown rather than sent, so that the app's exception filters apply.
    if (status >= 400) throw new HttpException(body as Record<string, unknown>, status)
    res.status(status)
    return body
  }
}

/** Everything before the route itself, including a global prefix: '/api/auth/login' gives '/api/auth'. */
function mountPathOf(req: Request, route: AuthRouteName): string {
  const pathname = req.originalUrl.split('?')[0]!.replace(/\/+$/, '')
  const depth = AUTH_ROUTES[route].path.split('/').length - 1
  return pathname.split('/').slice(0, -depth).join('/')
}
