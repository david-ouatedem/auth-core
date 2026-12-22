import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthCoreConfig, OAuthProvider } from '@authcore/types'
import { createAuth } from '../auth.js'
import { createHttpHandler, isCsrfValid } from '../http.js'
import type { AuthHttpOptions, AuthHttpRequest, AuthHttpResponse, AuthRouteName } from '../http.js'
import { readCookie } from '../utils/cookie.js'
import { generateTotpCode } from '../utils/totp.js'
import { createCaptureEmail } from './helpers/captureEmailAdapter.js'
import { createMemoryDb } from './helpers/memoryDb.js'

const SECRET = 'http-test-secret-long-enough-for-validation'
const CREDENTIALS = { email: 'user@example.com', password: 'correct horse battery' }

const google: OAuthProvider = {
  id: 'google',
  scopes: [],
  authorize: ({ state, redirectUri }) =>
    `https://provider.example/?${new URLSearchParams({ state, redirect_uri: redirectUri })}`,
  exchangeCode: async () => ({ accessToken: 'remote' }),
  getUserInfo: async () => ({ id: 'g-1', email: CREDENTIALS.email, emailVerified: true }),
}

function setup(options: AuthHttpOptions = {}, config: Partial<AuthCoreConfig> = {}) {
  const memory = createMemoryDb()
  const mail = createCaptureEmail()
  const auth = createAuth({
    db: memory.db,
    session: { strategy: 'jwt', secret: SECRET },
    email: { provider: mail.provider, from: 'auth@example.com' },
    features: ['passwordReset', 'magicLink', 'invitation'],
    oauth: { google },
    ...config,
  })
  const handler = createHttpHandler(auth, { baseUrl: 'https://app.example.com', ...options })

  /** Minimal browser: keeps cookies between calls. */
  const jar = new Map<string, string>()
  async function send(route: AuthRouteName, request: Partial<AuthHttpRequest> = {}): Promise<AuthHttpResponse> {
    const response = await handler.handle(route, {
      method: 'POST',
      mountPath: '/auth',
      ...request,
      headers: {
        ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...request.headers,
      },
    })
    for (const cookie of response.cookies) {
      const [pair] = cookie.split(';')
      const [name, value] = pair!.split('=') as [string, string]
      if (cookie.includes('Max-Age=0')) jar.delete(name)
      else jar.set(name, value)
    }
    return response
  }
  const lastEmail = () => mail.sent.at(-1)!.text
  return { ...memory, auth, handler, send, jar, mail, lastEmail }
}

const locationOf = (response: AuthHttpResponse) => new URL(response.headers['location']!, 'https://app.example.com')
const fragmentOf = (response: AuthHttpResponse) => new URLSearchParams(locationOf(response).hash.slice(1))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('sessions', () => {
  it('returns tokens in the body, and no cookies, by default', async () => {
    const { send } = setup()
    const response = await send('register', { body: CREDENTIALS })
    expect(response.status).toBe(201)
    expect(response.body).toMatchObject({ token: expect.any(String), refreshToken: expect.any(String) })
    expect(response.cookies).toEqual([])
    expect(response.headers['cache-control']).toBe('no-store')
  })

  it('keeps tokens out of the body in cookie mode, in persistent httpOnly cookies', async () => {
    const { send } = setup({ useCookies: true })
    const response = await send('register', { body: CREDENTIALS })
    expect(Object.keys(response.body as object)).toEqual(['user'])
    expect(response.cookies).toHaveLength(2)
    for (const cookie of response.cookies) {
      expect(cookie).toMatch(/HttpOnly/)
      expect(cookie).toMatch(/SameSite=Lax/)
      expect(cookie).toMatch(/Max-Age=2592000/)
      expect(cookie).not.toMatch(/Secure/)
    }
  })

  it('marks cookies Secure in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const { send } = setup({ useCookies: true })
    const response = await send('register', { body: CREDENTIALS })
    expect(response.cookies.every((c) => c.endsWith('Secure'))).toBe(true)
  })

  it('refreshes from the cookie, then signs out and revokes', async () => {
    const { send, jar, tokens } = setup({ useCookies: true })
    await send('register', { body: CREDENTIALS })
    expect((await send('refresh')).status).toBe(200)
    const stolen = jar.get('authcore_token_refresh')!
    await send('logout')
    expect(jar.size).toBe(0)
    expect(tokens.size).toBe(0)
    expect((await send('refresh', { body: { refreshToken: stolen } })).status).toBe(401)
  })

  it('signs the browser out even when revocation fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { send, db, jar } = setup({ useCookies: true })
    await send('register', { body: CREDENTIALS })
    db.findToken = async () => {
      throw new Error('database down')
    }
    expect((await send('logout')).status).toBe(200)
    expect(jar.size).toBe(0)
  })

  it('rejects a 2FA challenge token on protected routes', async () => {
    const { send, auth } = setup()
    const { user } = await auth.register(CREDENTIALS)
    const { secret } = await auth.setupTwoFactor(user.id)
    await auth.enableTwoFactor(user.id, generateTotpCode(secret))
    const { challengeToken } = (await send('login', { body: CREDENTIALS })).body as { challengeToken: string }
    const asBearer = { headers: { authorization: `Bearer ${challengeToken}` } }
    expect((await send('me', { method: 'GET', ...asBearer })).status).toBe(401)
    expect((await send('disableTwoFactor', { ...asBearer, body: { password: CREDENTIALS.password } })).status).toBe(401)
  })

  it.each<[AuthRouteName, string]>([
    ['me', 'GET'],
    ['invite', 'POST'],
    ['setupTwoFactor', 'POST'],
    ['enableTwoFactor', 'POST'],
    ['disableTwoFactor', 'POST'],
  ])('%s requires a session', async (route, method) => {
    const { send } = setup()
    expect(await send(route, { method, body: {} })).toMatchObject({ status: 401, body: { code: 'UNAUTHORIZED' } })
  })
})

describe('malformed input', () => {
  const bodies = [undefined, null, 'text', 42, [], {}, { email: {}, password: [], token: 1, code: 1, challengeToken: 1, refreshToken: 1 }]
  const routes: AuthRouteName[] = [
    'register', 'login', 'refresh', 'revoke', 'logout', 'verifyEmail', 'resendVerification', 'forgotPassword',
    'resetPassword', 'acceptInvitation', 'verifyTwoFactor', 'useRecoveryCode', 'sendMagicLink',
  ]
  it.each(routes)('%s never answers 500', async (route) => {
    const { send } = setup()
    for (const body of bodies) expect((await send(route, { body })).status).toBeLessThan(500)
  })

  it('survives malformed cookies and authorization headers', async () => {
    const { send } = setup()
    for (const headers of [{ cookie: 'authcore_token=%E0%A4%A' }, { cookie: ';;=' }, { authorization: 'Bearer é' }]) {
      expect((await send('me', { method: 'GET', headers })).status).toBe(401)
    }
  })

  it('hides internal errors', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { send, db } = setup()
    db.findUserByEmail = async () => {
      throw new Error('password authentication failed for db.internal')
    }
    const response = await send('login', { body: CREDENTIALS })
    expect(response).toMatchObject({ status: 500, body: { error: 'Internal server error' } })
    expect(log).toHaveBeenCalled()
  })
})

describe('invitations', () => {
  it('applies the inviter role, so a plain user cannot create an admin', async () => {
    const { send, users } = setup()
    const { token } = (await send('register', { body: CREDENTIALS })).body as { token: string }
    const headers = { authorization: `Bearer ${token}` }
    const refused = await send('invite', { headers, body: { email: 'evil@example.com', role: 'admin' } })
    expect(refused).toMatchObject({ status: 403, body: { code: 'INVITE_NOT_ALLOWED' } })
    expect(users.size).toBe(1)
    expect((await send('invite', { headers, body: { email: 'friend@example.com' } })).status).toBe(200)
  })
})

describe('CSRF', () => {
  const csrf = { session: { strategy: 'jwt' as const, secret: SECRET, csrf: true } }

  it('requires the header once a session exists', async () => {
    const { send, jar } = setup({ useCookies: true }, csrf)
    await send('register', { body: CREDENTIALS })
    expect(await send('refresh')).toMatchObject({ status: 403, body: { code: 'CSRF_INVALID' } })
    expect((await send('refresh', { headers: { 'x-csrf-token': 'é' } })).status).toBe(403)
    const headers = { 'x-csrf-token': jar.get('authcore_token_csrf')! }
    expect((await send('refresh', { headers })).status).toBe(200)
  })

  it('is not bypassed by a missing CSRF cookie, and hands one out to recover', async () => {
    const { send, jar } = setup({ useCookies: true }, csrf)
    await send('register', { body: CREDENTIALS })
    jar.delete('authcore_token_csrf')
    expect((await send('refresh')).status).toBe(403)
    const headers = { 'x-csrf-token': jar.get('authcore_token_csrf')! }
    expect((await send('refresh', { headers })).status).toBe(200)
  })

  it('lets anonymous and safe requests through', () => {
    expect(isCsrfValid('POST', {}, 'authcore_token')).toBe(true)
    expect(isCsrfValid('GET', { cookie: 'authcore_token=x' }, 'authcore_token')).toBe(true)
    expect(isCsrfValid('DELETE', { cookie: 'authcore_token=x' }, 'authcore_token')).toBe(false)
  })
})

describe('OAuth', () => {
  async function start(context: ReturnType<typeof setup>) {
    const response = await context.send('oauth', { method: 'GET', provider: 'google' })
    return { state: locationOf(response).searchParams.get('state')!, redirectUri: locationOf(response).searchParams.get('redirect_uri') }
  }

  it.each([
    ['https://app.example.com', '/auth'],
    ['https://app.example.com/', '/auth'],
    ['https://app.example.com/auth', '/auth'],
  ])('builds the redirect URI from %s mounted at %s', async (baseUrl, mountPath) => {
    const { send } = setup({ baseUrl })
    const response = await send('oauth', { method: 'GET', provider: 'google', mountPath })
    expect(locationOf(response).searchParams.get('redirect_uri')).toBe(
      'https://app.example.com/auth/oauth/google/callback',
    )
  })

  it('completes in the browser that started it, once', async () => {
    const context = setup({ useCookies: true, oauthSuccessRedirect: '/dashboard' })
    const { state } = await start(context)
    const query = { code: 'c', state }
    const response = await context.send('oauthCallback', { method: 'GET', provider: 'google', query })
    expect(response).toMatchObject({ status: 302, headers: { location: '/dashboard' } })
    expect(context.jar.has('authcore_token')).toBe(true)
    expect((await context.send('oauthCallback', { method: 'GET', provider: 'google', query })).status).toBe(401)
  })

  it('refuses a callback started in another browser', async () => {
    const attacker = await start(setup())
    const victim = setup()
    await start(victim)
    const response = await victim.send('oauthCallback', {
      method: 'GET',
      provider: 'google',
      query: { code: 'attacker-code', state: attacker.state },
    })
    expect(response).toMatchObject({ status: 401, body: { code: 'INVALID_TOKEN' } })
    expect(victim.users.size).toBe(0)
  })

  it('reports a cancelled sign-in', async () => {
    const context = setup()
    const { state } = await start(context)
    const query = { error: 'access_denied', state }
    const response = await context.send('oauthCallback', { method: 'GET', provider: 'google', query })
    expect(response).toMatchObject({ status: 400, body: { code: 'OAUTH_DENIED' } })
  })

  it('turns a cross-site form_post (Apple) into a same-site GET, even with CSRF on', async () => {
    const { send } = setup({}, { session: { strategy: 'jwt', secret: SECRET, csrf: true } })
    const response = await send('oauthCallback', {
      provider: 'google',
      headers: { cookie: 'authcore_token=x' },
      body: { code: 'c', state: 's', user: '{"name":"private"}' },
    })
    expect(response.status).toBe(303)
    expect(response.headers['location']).toBe('https://app.example.com/auth/oauth/google/callback?code=c&state=s')
  })
})

describe('sign-in by navigation with 2FA', () => {
  async function withTwoFactor(options: AuthHttpOptions) {
    const context = setup(options)
    const { user } = await context.auth.register(CREDENTIALS)
    const { secret } = await context.auth.setupTwoFactor(user.id)
    await context.auth.enableTwoFactor(user.id, generateTotpCode(secret))
    await context.send('sendMagicLink', { body: { email: CREDENTIALS.email } })
    const link = new URL(context.lastEmail().match(/https:\S+/)![0])
    return { ...context, secret, link }
  }

  it('sends the challenge to the app and sets no session cookie', async () => {
    const { send, jar, secret, link } = await withTwoFactor({ useCookies: true, magicLinkSuccessRedirect: '/welcome' })
    expect(link.pathname).toBe('/auth/magic-link/consume')
    const query = Object.fromEntries(link.searchParams)
    const response = await send('consumeMagicLink', { method: 'GET', query })
    expect(locationOf(response).pathname).toBe('/welcome')
    expect(jar.size).toBe(0)

    const challengeToken = fragmentOf(response).get('challengeToken')!
    expect((await send('verifyTwoFactor', { body: { challengeToken, code: generateTotpCode(secret) } })).status).toBe(200)
    expect(jar.has('authcore_token')).toBe(true)
  })

  it('answers JSON to a frontend page that consumes the link itself', async () => {
    const { send, link } = await withTwoFactor({ useCookies: true, pages: { magicLink: '/magic' } })
    expect(link.pathname).toBe('/magic')
    const query = Object.fromEntries(link.searchParams)
    const response = await send('consumeMagicLink', { method: 'GET', query, headers: { accept: 'application/json' } })
    expect(response).toMatchObject({ status: 200, body: { requires2FA: true } })
  })
})

describe('email links', () => {
  it('opens pages of the app, configurable per page', async () => {
    const { send, lastEmail } = setup({ pages: { resetPassword: 'https://other.example.com/new-password' } })
    await send('register', { body: CREDENTIALS })
    await send('forgotPassword', { body: { email: CREDENTIALS.email } })
    expect(lastEmail()).toContain('https://other.example.com/new-password?token=')
  })

  it('sends, resends and confirms the verification email', async () => {
    const { send, lastEmail, mail } = setup({}, { features: ['emailVerification'] })
    await send('register', { body: CREDENTIALS })
    expect((await send('login', { body: CREDENTIALS })).body).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' })
    expect((await send('resendVerification', { body: { email: CREDENTIALS.email } })).status).toBe(200)
    expect(mail.sent).toHaveLength(2)
    const link = new URL(lastEmail().match(/https:\S+/)![0])
    expect(link.pathname).toBe('/verify-email')
    expect((await send('verifyEmail', { body: { token: link.searchParams.get('token') } })).status).toBe(200)
    expect((await send('login', { body: CREDENTIALS })).status).toBe(200)
  })

  it('warns when baseUrl is missing but links are needed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setup({ baseUrl: '' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('baseUrl'))
  })
})

describe('readCookie', () => {
  it('matches the exact name and decodes the value', () => {
    expect(readCookie('xtoken=1; token=a%3Db; token_refresh=2', 'token')).toBe('a=b')
    expect(readCookie(undefined, 'token')).toBeNull()
  })
})
