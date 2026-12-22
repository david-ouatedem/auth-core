import type { PublicUser } from '@authcore/types'
import type { AuthCore, LoginResult, SessionResult } from './auth.js'
import { AuthError } from './errors.js'
import { readCookie } from './utils/cookie.js'
import { DEFAULT_REFRESH_EXPIRY, parseDurationMs } from './utils/duration.js'
import { generateCsrfToken, hashToken, safeCompareTokens } from './utils/token.js'

export const DEFAULT_COOKIE_NAME = 'authcore_token'

/** Every auth endpoint, with its default path relative to where the adapter is mounted. */
export const AUTH_ROUTES = {
  register: { method: 'POST', path: '/register' },
  login: { method: 'POST', path: '/login' },
  logout: { method: 'POST', path: '/logout' },
  me: { method: 'GET', path: '/me' },
  verifyEmail: { method: 'POST', path: '/verify-email' },
  resendVerification: { method: 'POST', path: '/resend-verification' },
  forgotPassword: { method: 'POST', path: '/forgot-password' },
  resetPassword: { method: 'POST', path: '/reset-password' },
  invite: { method: 'POST', path: '/invite' },
  acceptInvitation: { method: 'POST', path: '/accept-invitation' },
  refresh: { method: 'POST', path: '/refresh' },
  revoke: { method: 'POST', path: '/revoke' },
  setupTwoFactor: { method: 'POST', path: '/2fa/setup' },
  enableTwoFactor: { method: 'POST', path: '/2fa/enable' },
  disableTwoFactor: { method: 'POST', path: '/2fa/disable' },
  verifyTwoFactor: { method: 'POST', path: '/2fa/verify' },
  useRecoveryCode: { method: 'POST', path: '/2fa/recovery' },
  sendMagicLink: { method: 'POST', path: '/magic-link' },
  consumeMagicLink: { method: 'GET', path: '/magic-link/consume' },
  oauth: { method: 'GET', path: '/oauth/:provider' },
  oauthCallback: { method: 'GET', path: '/oauth/:provider/callback' },
} as const

export type AuthRouteName = keyof typeof AUTH_ROUTES

export interface AuthHttpOptions {
  /**
   * Public URL of the app, e.g. 'https://myapp.com'. Used to build email links and OAuth
   * redirect URIs. Do not include the path the routes are mounted at.
   */
  baseUrl?: string
  /** Set httpOnly cookies instead of returning tokens in the response body. */
  useCookies?: boolean
  /** Overrides `session.cookieName`. */
  cookieName?: string
  /** Override route paths. OAuth paths must keep the ':provider' placeholder. */
  routes?: Partial<Record<AuthRouteName, string>>
  /**
   * Pages that email links open, as absolute URLs or paths on `baseUrl`. The token is appended
   * as `?token=`. By default `${baseUrl}/verify-email`, `/reset-password` and
   * `/accept-invitation`: pages of your app that POST the token to the matching endpoint.
   * Magic links open the API's own consume endpoint unless `magicLink` is set.
   */
  pages?: {
    verifyEmail?: string
    resetPassword?: string
    acceptInvitation?: string
    magicLink?: string
  }
  /**
   * Where to send the browser after an OAuth sign-in. Default '/' in cookie mode. In token mode
   * the response is JSON unless this is set, in which case tokens are passed in the URL fragment.
   * Accounts with 2FA arrive with `#requires2FA=true&challengeToken=…` in both modes.
   */
  oauthSuccessRedirect?: string
  /** Same as `oauthSuccessRedirect`, for magic links. */
  magicLinkSuccessRedirect?: string
}

export type RequestHeaders = Record<string, string | string[] | undefined>

export interface AuthHttpRequest {
  method: string
  headers: RequestHeaders
  body?: unknown
  query?: Record<string, unknown>
  /** The ':provider' route parameter, for OAuth routes. */
  provider?: string
  /** Path the routes are mounted at, e.g. '/auth'. */
  mountPath?: string
}

export interface AuthHttpResponse {
  status: number
  headers: Record<string, string>
  /** Serialized `Set-Cookie` values. */
  cookies: string[]
  /** JSON body. Absent for redirects. */
  body?: unknown
}

export interface AuthHttpHandler {
  handle(route: AuthRouteName, request: AuthHttpRequest): Promise<AuthHttpResponse>
  /** Resolved route paths. */
  paths: Record<AuthRouteName, string>
}

const OAUTH_STATE_MAX_AGE_SECONDS = 600
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function header(headers: RequestHeaders, name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

/** Read the access token from the `Authorization: Bearer` header, falling back to the auth cookie. */
export function extractAccessToken(headers: RequestHeaders, cookieName: string): string | null {
  const authorization = header(headers, 'authorization')
  if (authorization?.startsWith('Bearer ')) return authorization.slice('Bearer '.length)
  return readCookie(header(headers, 'cookie'), cookieName)
}

/**
 * Double-submit CSRF check: requests that change state and carry any auth cookie must echo the
 * `${cookieName}_csrf` cookie in the `X-CSRF-Token` header.
 */
export function isCsrfValid(method: string, headers: RequestHeaders, cookieName: string): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return true
  const cookies = header(headers, 'cookie')
  const expected = readCookie(cookies, `${cookieName}_csrf`)
  if (!expected) {
    return readCookie(cookies, cookieName) === null && readCookie(cookies, `${cookieName}_refresh`) === null
  }
  const received = header(headers, 'x-csrf-token')
  return received !== undefined && safeCompareTokens(expected, received)
}

/**
 * The HTTP behaviour of every auth endpoint, independent of any framework. Adapters translate
 * their request into an {@link AuthHttpRequest} and write the {@link AuthHttpResponse} back.
 */
export function createHttpHandler(auth: AuthCore, options: AuthHttpOptions = {}): AuthHttpHandler {
  const { session, features = [], email, oauth } = auth.config
  const { useCookies = false, pages = {} } = options
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '')
  const cookieName = options.cookieName ?? session.cookieName ?? DEFAULT_COOKIE_NAME
  const refreshCookie = `${cookieName}_refresh`
  const csrfCookie = `${cookieName}_csrf`
  const stateCookie = `${cookieName}_oauth`
  const csrfEnabled = session.csrf === true
  const sessionMaxAge = parseDurationMs('session.refreshExpiresIn', session.refreshExpiresIn ?? DEFAULT_REFRESH_EXPIRY) / 1000

  const paths = Object.fromEntries(
    Object.entries(AUTH_ROUTES).map(([name, route]) => [name, options.routes?.[name as AuthRouteName] ?? route.path]),
  ) as Record<AuthRouteName, string>

  if (!baseUrl && ((email && features.length > 0) || Object.keys(oauth ?? {}).length > 0)) {
    console.warn('[AuthCore] `baseUrl` is not set: email links and OAuth redirects will not work')
  }

  function serializeCookie(name: string, value: string, maxAge: number, httpOnly = true): string {
    const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', `Max-Age=${maxAge}`, 'SameSite=Lax']
    if (maxAge === 0) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT')
    if (httpOnly) parts.push('HttpOnly')
    if (process.env['NODE_ENV'] === 'production') parts.push('Secure')
    return parts.join('; ')
  }

  const newCsrfCookie = () => serializeCookie(csrfCookie, generateCsrfToken(), sessionMaxAge, false)

  function sessionCookies({ token, refreshToken }: SessionResult): string[] {
    return [
      serializeCookie(cookieName, token, sessionMaxAge),
      serializeCookie(refreshCookie, refreshToken, sessionMaxAge),
      ...(csrfEnabled ? [newCsrfCookie()] : []),
    ]
  }

  function clearedCookies(): string[] {
    if (!useCookies) return []
    return [
      serializeCookie(cookieName, '', 0),
      serializeCookie(refreshCookie, '', 0),
      ...(csrfEnabled ? [serializeCookie(csrfCookie, '', 0, false)] : []),
    ]
  }

  function json(status: number, body: unknown, cookies: string[] = []): AuthHttpResponse {
    return { status, headers: { 'cache-control': 'no-store' }, cookies, body }
  }

  function redirect(location: string, cookies: string[] = [], status = 302): AuthHttpResponse {
    return {
      status,
      headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', location },
      cookies,
    }
  }

  function signedIn(result: LoginResult, status = 200): AuthHttpResponse {
    if ('requires2FA' in result) return json(200, result)
    const { user, token, refreshToken } = result
    if (useCookies) return json(status, { user }, sessionCookies(result))
    return json(status, { user, token, refreshToken })
  }

  /** Finish a sign-in that happens through browser navigation (OAuth, magic link). */
  function signedInByNavigation(result: LoginResult, target: string | undefined, cookies: string[] = []): AuthHttpResponse {
    if (!useCookies && !target) {
      const response = signedIn(result)
      return { ...response, cookies: [...response.cookies, ...cookies] }
    }
    const location = target ?? '/'
    if ('requires2FA' in result) {
      const fragment = new URLSearchParams({ requires2FA: 'true', challengeToken: result.challengeToken })
      return redirect(`${location}#${fragment}`, cookies)
    }
    if (useCookies) return redirect(location, [...sessionCookies(result), ...cookies])
    const fragment = new URLSearchParams({ token: result.token, refreshToken: result.refreshToken })
    return redirect(`${location}#${fragment}`, cookies)
  }

  async function requireUser(request: AuthHttpRequest): Promise<PublicUser> {
    const token = extractAccessToken(request.headers, cookieName)
    if (!token) throw new AuthError('Authentication required', 'UNAUTHORIZED', 401)
    const user = await auth.verifyToken(token)
    if (!user) throw new AuthError('Invalid or expired token', 'UNAUTHORIZED', 401)
    return user
  }

  function field(body: unknown, name: string): string {
    const value = body && typeof body === 'object' ? (body as Record<string, unknown>)[name] : undefined
    if (typeof value !== 'string' || value === '') {
      throw new AuthError(`${name} is required`, 'VALIDATION_ERROR', 400)
    }
    return value
  }

  function readRefreshToken({ body, headers }: AuthHttpRequest): string | null {
    const fromBody = body && typeof body === 'object' ? (body as { refreshToken?: unknown }).refreshToken : undefined
    if (typeof fromBody === 'string' && fromBody) return fromBody
    return readCookie(header(headers, 'cookie'), refreshCookie)
  }

  const query = (request: AuthHttpRequest, name: string): string => {
    const value = request.query?.[name]
    return typeof value === 'string' ? value : ''
  }

  function resolveUrl(target: string): string {
    return /^[a-z][a-z\d+.-]*:/i.test(target) ? target : `${baseUrl}${target}`
  }

  const pageUrl = (page: 'verifyEmail' | 'resetPassword' | 'acceptInvitation'): string =>
    resolveUrl(pages[page] ?? paths[page])

  /** Public URL of an API route. Tolerates a `baseUrl` that already includes the mount path. */
  function apiUrl(request: AuthHttpRequest, path: string): string {
    const mountPath = (request.mountPath ?? '').replace(/\/+$/, '')
    return `${baseUrl.endsWith(mountPath) ? baseUrl : `${baseUrl}${mountPath}`}${path}`
  }

  function oauthRedirectUri(request: AuthHttpRequest): string {
    return apiUrl(request, paths.oauthCallback.replace(':provider', encodeURIComponent(request.provider ?? '')))
  }

  const routes: Record<AuthRouteName, (request: AuthHttpRequest) => Promise<AuthHttpResponse>> = {
    register: async ({ body }) =>
      signedIn(await auth.register(body, { verificationUrl: pageUrl('verifyEmail') }), 201),

    login: async ({ body }) => signedIn(await auth.login(body)),

    logout: async (request) => {
      const refreshToken = readRefreshToken(request)
      try {
        if (refreshToken) await auth.revoke(refreshToken)
      } catch (err) {
        // The browser must be signed out even if the server-side revocation failed.
        console.error('[AuthCore] Could not revoke the session on logout', err)
      }
      return json(200, { message: 'Logged out successfully' }, clearedCookies())
    },

    me: async (request) => {
      const user = await requireUser(request)
      const needsCsrfCookie =
        csrfEnabled && useCookies && !readCookie(header(request.headers, 'cookie'), csrfCookie)
      return json(200, user, needsCsrfCookie ? [newCsrfCookie()] : [])
    },

    verifyEmail: async ({ body }) => {
      await auth.verifyEmail(body)
      return json(200, { message: 'Email verified successfully' })
    },

    resendVerification: async ({ body }) => {
      await auth.resendVerification(body, { verificationUrl: pageUrl('verifyEmail') })
      return json(200, { message: 'If that account needs verification, an email has been sent.' })
    },

    forgotPassword: async ({ body }) => {
      try {
        await auth.forgotPassword(body, { resetUrl: pageUrl('resetPassword') })
      } catch (err) {
        // Always 200, so the response never reveals whether the account exists.
        console.error('[AuthCore] Could not process the password reset request', err)
      }
      return json(200, { message: 'If that email exists, a reset link has been sent.' })
    },

    resetPassword: async ({ body }) => {
      await auth.resetPassword(body)
      return json(200, { message: 'Password updated successfully' })
    },

    invite: async (request) => {
      const inviter = await requireUser(request)
      await auth.invite(request.body, { inviteUrl: pageUrl('acceptInvitation'), inviter })
      return json(200, { message: 'Invitation sent' })
    },

    acceptInvitation: async ({ body }) => signedIn(await auth.acceptInvitation(body)),

    refresh: async (request) => {
      const refreshToken = readRefreshToken(request)
      if (!refreshToken) throw new AuthError('Refresh token is required', 'INVALID_TOKEN', 401)
      return signedIn(await auth.refresh(refreshToken))
    },

    revoke: async (request) => {
      const refreshToken = readRefreshToken(request)
      if (refreshToken) await auth.revoke(refreshToken)
      return json(200, { message: 'Revoked' }, clearedCookies())
    },

    setupTwoFactor: async (request) => json(200, await auth.setupTwoFactor((await requireUser(request)).id)),

    enableTwoFactor: async (request) => {
      const user = await requireUser(request)
      await auth.enableTwoFactor(user.id, field(request.body, 'code'))
      return json(200, { message: 'Two-factor authentication enabled' })
    },

    disableTwoFactor: async (request) => {
      const user = await requireUser(request)
      await auth.disableTwoFactor(user.id, field(request.body, 'password'))
      return json(200, { message: 'Two-factor authentication disabled' })
    },

    verifyTwoFactor: async ({ body }) =>
      signedIn(await auth.verifyTwoFactor(field(body, 'challengeToken'), field(body, 'code'))),

    useRecoveryCode: async ({ body }) =>
      signedIn(await auth.useRecoveryCode(field(body, 'challengeToken'), field(body, 'code'))),

    sendMagicLink: async (request) => {
      const magicLinkUrl = pages.magicLink
        ? resolveUrl(pages.magicLink)
        : apiUrl(request, paths.consumeMagicLink)
      try {
        await auth.sendMagicLink(request.body, { magicLinkUrl })
      } catch (err) {
        // Misconfiguration is reported. Anything else must not reveal whether the account exists.
        if (err instanceof AuthError) throw err
        console.error('[AuthCore] Could not process the magic link request', err)
      }
      return json(200, { message: 'If that email exists, a sign-in link has been sent.' })
    },

    consumeMagicLink: async (request) => {
      const result = await auth.consumeMagicLink({ token: query(request, 'token') })
      // Called by a frontend page (`pages.magicLink`) rather than opened from the email.
      const accept = header(request.headers, 'accept') ?? ''
      if (accept.includes('application/json') && !accept.includes('text/html')) return signedIn(result)
      return signedInByNavigation(result, options.magicLinkSuccessRedirect)
    },

    oauth: async (request) => {
      const { authorizationUrl, state } = await auth.oauthStart(request.provider ?? '', oauthRedirectUri(request))
      return redirect(authorizationUrl, [
        serializeCookie(stateCookie, hashToken(state), OAUTH_STATE_MAX_AGE_SECONDS),
      ])
    },

    oauthCallback: async (request) => {
      if (request.method.toUpperCase() === 'POST') {
        // Providers using `form_post` (Apple) submit a cross-site form, which browsers send without
        // our SameSite=Lax cookies. Bouncing through a GET navigation brings them back.
        const body = (request.body ?? {}) as Record<string, unknown>
        const params = new URLSearchParams()
        for (const name of ['code', 'state', 'error']) {
          if (typeof body[name] === 'string') params.set(name, body[name])
        }
        return redirect(`${oauthRedirectUri(request)}?${params}`, [], 303)
      }

      const state = query(request, 'state')
      const expected = readCookie(header(request.headers, 'cookie'), stateCookie)
      if (!expected || !safeCompareTokens(expected, hashToken(state))) {
        throw new AuthError('This sign-in was not started from this browser, or it expired', 'INVALID_TOKEN', 401)
      }
      const code = query(request, 'code')
      if (!code) throw new AuthError('The sign-in was cancelled or refused by the provider', 'OAUTH_DENIED', 400)

      const result = await auth.oauthCallback(request.provider ?? '', {
        code,
        state,
        redirectUri: oauthRedirectUri(request),
      })
      return signedInByNavigation(result, options.oauthSuccessRedirect, [serializeCookie(stateCookie, '', 0)])
    },
  }

  return {
    paths,
    async handle(route, request) {
      try {
        // The POST callback only redirects, and is cross-site by design.
        if (csrfEnabled && route !== 'oauthCallback' && !isCsrfValid(request.method, request.headers, cookieName)) {
          // Hand out a token when the browser has none, so that a retry can succeed.
          const missing = !readCookie(header(request.headers, 'cookie'), csrfCookie)
          return json(
            403,
            { error: 'CSRF token missing or invalid', code: 'CSRF_INVALID' },
            missing ? [newCsrfCookie()] : [],
          )
        }
        return await routes[route](request)
      } catch (err) {
        if (err instanceof AuthError) {
          if (err.statusCode >= 500) console.error('[AuthCore]', err)
          return json(err.statusCode, { error: err.message, code: err.code })
        }
        console.error('[AuthCore]', err)
        return json(500, { error: 'Internal server error' })
      }
    },
  }
}
