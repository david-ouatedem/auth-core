/**
 * Integration tests for @authcore/nestjs
 *
 * Prerequisites:
 *   docker compose up -d   (starts Postgres on port 5433)
 *   pnpm --filter @authcore/prisma-adapter db:push
 *
 * Tests use a real Postgres DB and a real NestJS app.
 * They are skipped automatically if DATABASE_URL is not set.
 */
import 'reflect-metadata'
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { Test } from '@nestjs/testing'
import type { INestApplication } from '@nestjs/common'
import { Controller, Get, UseGuards, Module } from '@nestjs/common'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'
import { prismaAdapter } from '@authcore/prisma-adapter'
import { AuthModule } from '../auth.module.js'
import { AuthGuard } from '../auth.guard.js'
import {
  AUTH_CORE,
  AUTH_COOKIE_NAME,
  AUTH_CSRF_ENABLED,
  AUTH_MODULE_OPTIONS,
  AUTH_USE_COOKIES,
} from '../constants.js'
import { RolesGuard } from '../roles.guard.js'
import { CurrentUser, Roles } from '../decorators.js'
import type { PublicUser } from '@authcore/core'
import * as dotenv from 'dotenv'
import { resolve } from 'node:path'
import type { DatabaseAdapter, EmailAdapter } from '@authcore/core'

dotenv.config({ path: resolve(process.cwd(), '.env') })

/** In-memory EmailAdapter that captures every send() for assertions. */
function createCaptureEmail(): {
  provider: EmailAdapter
  sent: Array<{ from: string; to: string; subject: string; html: string; text: string }>
} {
  const sent: Array<{ from: string; to: string; subject: string; html: string; text: string }> = []
  return {
    provider: { async send(options) { sent.push({ ...options }) } },
    sent,
  }
}

const DATABASE_URL = process.env['DATABASE_URL']
const AUTH_SECRET = process.env['AUTH_SECRET'] ?? 'test-secret-at-least-32-chars-long-enough!!'

const describeIf = DATABASE_URL ? describe : describe.skip

// Test controllers for custom route protection
@Controller('dashboard')
@UseGuards(AuthGuard)
class DashboardController {
  @Get()
  getDashboard(@CurrentUser() user: PublicUser) {
    return { user }
  }
}

@Controller('admin')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
class AdminController {
  @Get()
  getAdmin(@CurrentUser() user: PublicUser) {
    return { message: 'Admin area', user }
  }
}

@Module({
  controllers: [DashboardController, AdminController],
})
class TestAppModule {}

let prisma: PrismaClient
let app: INestApplication

describeIf('@authcore/nestjs integration', () => {
  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: DATABASE_URL } },
    })
    await prisma.$connect()

    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.register({
          db: prismaAdapter(prisma),
          session: { strategy: 'jwt', secret: AUTH_SECRET, expiresIn: '1h' },
        }),
        TestAppModule,
      ],
    }).compile()

    app = moduleRef.createNestApplication()
    await app.init()
  })

  afterAll(async () => {
    await app.close()
    await prisma.$disconnect()
  })

  beforeEach(async () => {
    await prisma.token.deleteMany()
    const oauthDelegate = (prisma as unknown as { oAuthAccount?: { deleteMany: () => Promise<unknown> } }).oAuthAccount
    if (oauthDelegate?.deleteMany) await oauthDelegate.deleteMany()
    await prisma.user.deleteMany()
  })

  // ---- Registration ----

  describe('POST /auth/register', () => {
    it('creates a user and returns 201 with user + token', async () => {
      const res = await request(app.getHttpServer()).post('/auth/register').send({
        email: 'alice@example.com',
        password: 'securepassword123',
      })

      expect(res.status).toBe(201)
      expect(res.body.user.email).toBe('alice@example.com')
      expect(res.body.user.emailVerified).toBe(false)
      expect(res.body.user.role).toBe('user')
      expect(res.body.token).toBeTruthy()
      expect(res.body.user).not.toHaveProperty('passwordHash')
    })

    it('returns 409 if email is already taken', async () => {
      await request(app.getHttpServer()).post('/auth/register').send({
        email: 'alice@example.com',
        password: 'securepassword123',
      })

      const res = await request(app.getHttpServer()).post('/auth/register').send({
        email: 'alice@example.com',
        password: 'anotherpassword123',
      })

      expect(res.status).toBe(409)
      expect(res.body.code).toBe('EMAIL_EXISTS')
    })

    it('returns 400 on invalid email', async () => {
      const res = await request(app.getHttpServer()).post('/auth/register').send({
        email: 'not-an-email',
        password: 'password123',
      })

      expect(res.status).toBe(400)
      expect(res.body.code).toBe('VALIDATION_ERROR')
    })

    it('returns 400 on short password', async () => {
      const res = await request(app.getHttpServer()).post('/auth/register').send({
        email: 'user@example.com',
        password: 'short',
      })

      expect(res.status).toBe(400)
    })
  })

  // ---- Login ----

  describe('POST /auth/login', () => {
    beforeEach(async () => {
      await request(app.getHttpServer()).post('/auth/register').send({
        email: 'bob@example.com',
        password: 'mypassword123',
      })
    })

    it('returns 200 with user + token for valid credentials', async () => {
      const res = await request(app.getHttpServer()).post('/auth/login').send({
        email: 'bob@example.com',
        password: 'mypassword123',
      })

      expect(res.status).toBe(200)
      expect(res.body.user.email).toBe('bob@example.com')
      expect(res.body.token).toBeTruthy()
      expect(res.body.user).not.toHaveProperty('passwordHash')
    })

    it('returns 401 for wrong password', async () => {
      const res = await request(app.getHttpServer()).post('/auth/login').send({
        email: 'bob@example.com',
        password: 'wrongpassword',
      })

      expect(res.status).toBe(401)
      expect(res.body.code).toBe('INVALID_CREDENTIALS')
    })

    it('returns 401 for non-existent email', async () => {
      const res = await request(app.getHttpServer()).post('/auth/login').send({
        email: 'nobody@example.com',
        password: 'password123',
      })

      expect(res.status).toBe(401)
    })
  })

  // ---- Logout ----

  describe('POST /auth/logout', () => {
    it('returns 200 with a logout message', async () => {
      const res = await request(app.getHttpServer()).post('/auth/logout')
      expect(res.status).toBe(200)
      expect(res.body.message).toMatch(/logged out/i)
    })
  })

  // ---- Protected route /auth/me ----

  describe('GET /auth/me', () => {
    it('returns the user for a valid token', async () => {
      const registerRes = await request(app.getHttpServer()).post('/auth/register').send({
        email: 'carol@example.com',
        password: 'mypassword123',
      })
      const { token } = registerRes.body as { token: string }

      const res = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${token}`)

      expect(res.status).toBe(200)
      expect(res.body.email).toBe('carol@example.com')
    })

    it('returns 401 with no token', async () => {
      const res = await request(app.getHttpServer()).get('/auth/me')
      expect(res.status).toBe(401)
    })

    it('returns 401 with a bad token', async () => {
      const res = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', 'Bearer garbage.token.value')
      expect(res.status).toBe(401)
    })
  })

  // ---- Protected custom route /dashboard ----

  describe('GET /dashboard (protected via AuthGuard)', () => {
    it('returns user data for authenticated request', async () => {
      const registerRes = await request(app.getHttpServer()).post('/auth/register').send({
        email: 'dave@example.com',
        password: 'mypassword123',
      })
      const { token } = registerRes.body as { token: string }

      const res = await request(app.getHttpServer())
        .get('/dashboard')
        .set('Authorization', `Bearer ${token}`)

      expect(res.status).toBe(200)
      expect(res.body.user.email).toBe('dave@example.com')
    })

    it('returns 401 without a token', async () => {
      const res = await request(app.getHttpServer()).get('/dashboard')
      expect(res.status).toBe(401)
    })
  })

  // ---- RBAC: /admin (requires admin role) ----

  describe('GET /admin (protected via AuthGuard + RolesGuard)', () => {
    it('returns 403 for a regular user', async () => {
      const registerRes = await request(app.getHttpServer()).post('/auth/register').send({
        email: 'regular@example.com',
        password: 'mypassword123',
      })
      const { token } = registerRes.body as { token: string }

      const res = await request(app.getHttpServer())
        .get('/admin')
        .set('Authorization', `Bearer ${token}`)

      expect(res.status).toBe(403)
    })
  })

  // ---- Full auth flow ----

  describe('Full auth flow', () => {
    it('register -> login -> /me all work end-to-end', async () => {
      // 1. Register
      const regRes = await request(app.getHttpServer()).post('/auth/register').send({
        email: 'fullflow@example.com',
        password: 'password12345',
      })
      expect(regRes.status).toBe(201)

      // 2. Login
      const loginRes = await request(app.getHttpServer()).post('/auth/login').send({
        email: 'fullflow@example.com',
        password: 'password12345',
      })
      expect(loginRes.status).toBe(200)
      const { token } = loginRes.body as { token: string }

      // 3. /me with login token
      const meRes = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${token}`)
      expect(meRes.status).toBe(200)
      expect(meRes.body.email).toBe('fullflow@example.com')
      expect(meRes.body.role).toBe('user')
    })
  })

  // ---- RolesGuard happy path: admin sees /admin ----

  describe('GET /admin happy path (admin role)', () => {
    it('returns 200 for an admin user', async () => {
      await request(app.getHttpServer()).post('/auth/register').send({
        email: 'happy-admin@example.com',
        password: 'adminpass123',
      })
      await prisma.user.update({
        where: { email: 'happy-admin@example.com' },
        data: { role: 'admin' },
      })
      // Re-login to get a token carrying the admin role
      const loginRes = await request(app.getHttpServer()).post('/auth/login').send({
        email: 'happy-admin@example.com',
        password: 'adminpass123',
      })
      const { token } = loginRes.body as { token: string }

      const res = await request(app.getHttpServer())
        .get('/admin')
        .set('Authorization', `Bearer ${token}`)
      expect(res.status).toBe(200)
      expect(res.body.user.role).toBe('admin')
    })
  })
})

// ---- Extended: forgot-password security regression + invite happy path ----

describeIf('@authcore/nestjs — extended flows', () => {
  let extApp: INestApplication
  let captureProvider: ReturnType<typeof createCaptureEmail>

  beforeAll(async () => {
    captureProvider = createCaptureEmail()
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.register({
          db: prismaAdapter(prisma),
          session: { strategy: 'jwt', secret: AUTH_SECRET, expiresIn: '1h' },
          email: { provider: captureProvider.provider, from: 'auth@test.com' },
          features: ['passwordReset', 'invitation'],
          rbac: { canInvite: () => true },
          baseUrl: 'https://app.example.com',
        }),
      ],
    }).compile()
    extApp = moduleRef.createNestApplication()
    await extApp.init()
  })

  afterAll(async () => {
    await extApp.close()
  })

  beforeEach(async () => {
    await prisma.token.deleteMany()
    await prisma.user.deleteMany()
    captureProvider.sent.length = 0
  })

  it('forgot-password / reset-password E2E does NOT leak AUTH_SECRET', async () => {
    await request(extApp.getHttpServer()).post('/auth/register').send({
      email: 'reset@example.com',
      password: 'originalpass123',
    })

    const forgotRes = await request(extApp.getHttpServer())
      .post('/auth/forgot-password')
      .send({ email: 'reset@example.com' })
    expect(forgotRes.status).toBe(200)
    expect(captureProvider.sent).toHaveLength(1)

    const email = captureProvider.sent[0]!
    expect(email.html).toContain('https://app.example.com/reset-password?token=')
    expect(email.html).not.toContain(AUTH_SECRET)
    expect(email.text).not.toContain(AUTH_SECRET)

    const rawToken = email.html.match(/token=([a-f0-9]+)/)![1]!

    const resetRes = await request(extApp.getHttpServer()).post('/auth/reset-password').send({
      token: rawToken,
      password: 'newpassword456',
    })
    expect(resetRes.status).toBe(200)

    const loginRes = await request(extApp.getHttpServer()).post('/auth/login').send({
      email: 'reset@example.com',
      password: 'newpassword456',
    })
    expect(loginRes.status).toBe(200)
  })

  it('invitation flow: invite + accept-invitation E2E', async () => {
    const inviterReg = await request(extApp.getHttpServer()).post('/auth/register').send({
      email: 'inviter@example.com',
      password: 'inviterpass123',
    })
    const inviterToken = inviterReg.body.token

    const inviteRes = await request(extApp.getHttpServer())
      .post('/auth/invite')
      .set('Authorization', `Bearer ${inviterToken}`)
      .send({ email: 'invited@example.com', role: 'editor' })
    expect(inviteRes.status).toBe(200)
    expect(captureProvider.sent[0]!.html).toContain('https://app.example.com/accept-invitation?token=')

    const rawToken = captureProvider.sent[0]!.html.match(/token=([a-f0-9]+)/)![1]!

    const acceptRes = await request(extApp.getHttpServer()).post('/auth/accept-invitation').send({
      token: rawToken,
      password: 'invitedpass123',
    })
    expect(acceptRes.status).toBe(200)
    expect(acceptRes.body.user.email).toBe('invited@example.com')
    expect(acceptRes.body.user.role).toBe('editor')
    expect(acceptRes.body.token).toBeTruthy()
  })
})

// ---- Extended: cookie mode + custom cookieName ----

describeIf('@authcore/nestjs — cookie mode', () => {
  let cookieApp: INestApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.register({
          db: prismaAdapter(prisma),
          session: { strategy: 'jwt', secret: AUTH_SECRET, expiresIn: '1h' },
          useCookies: true,
        }),
      ],
    }).compile()
    cookieApp = moduleRef.createNestApplication()
    // Add cookie-parser middleware so request.cookies is populated
    const cookieParser = (await import('cookie-parser')).default
    cookieApp.use(cookieParser())
    await cookieApp.init()
  })

  afterAll(async () => {
    await cookieApp.close()
  })

  beforeEach(async () => {
    await prisma.token.deleteMany()
    const oauthDelegate = (prisma as unknown as { oAuthAccount?: { deleteMany: () => Promise<unknown> } }).oAuthAccount
    if (oauthDelegate?.deleteMany) await oauthDelegate.deleteMany()
    await prisma.user.deleteMany()
  })

  it('login sets cookie and /me reads it', async () => {
    const regRes = await request(cookieApp.getHttpServer()).post('/auth/register').send({
      email: 'cookie@example.com',
      password: 'cookiepass123',
    })
    expect(regRes.status).toBe(201)
    expect(regRes.body.token).toBeUndefined()
    const setCookie = regRes.headers['set-cookie']!
    expect(setCookie[0]).toMatch(/^authcore_token=/)

    const meRes = await request(cookieApp.getHttpServer())
      .get('/auth/me')
      .set('Cookie', setCookie)
    expect(meRes.status).toBe(200)
    expect(meRes.body.email).toBe('cookie@example.com')
  })
})

describeIf('@authcore/nestjs — custom cookieName', () => {
  let customApp: INestApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.register({
          db: prismaAdapter(prisma),
          session: { strategy: 'jwt', secret: AUTH_SECRET, expiresIn: '1h', cookieName: 'my_token' },
          useCookies: true,
        }),
      ],
    }).compile()
    customApp = moduleRef.createNestApplication()
    const cookieParser = (await import('cookie-parser')).default
    customApp.use(cookieParser())
    await customApp.init()
  })

  afterAll(async () => {
    await customApp.close()
  })

  beforeEach(async () => {
    await prisma.token.deleteMany()
    const oauthDelegate = (prisma as unknown as { oAuthAccount?: { deleteMany: () => Promise<unknown> } }).oAuthAccount
    if (oauthDelegate?.deleteMany) await oauthDelegate.deleteMany()
    await prisma.user.deleteMany()
  })

  it('login writes AND /me reads the custom cookie name', async () => {
    const regRes = await request(customApp.getHttpServer()).post('/auth/register').send({
      email: 'custom@example.com',
      password: 'custompass123',
    })
    expect(regRes.status).toBe(201)
    const setCookie = regRes.headers['set-cookie']!
    expect(setCookie[0]).toMatch(/^my_token=/)

    const meRes = await request(customApp.getHttpServer())
      .get('/auth/me')
      .set('Cookie', setCookie)
    expect(meRes.status).toBe(200)
    expect(meRes.body.email).toBe('custom@example.com')
  })
})

// ---- 0.10: refresh tokens ----

describeIf('@authcore/nestjs — refresh tokens', () => {
  let refreshApp: INestApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.register({
          db: prismaAdapter(prisma),
          session: { strategy: 'jwt', secret: AUTH_SECRET, expiresIn: '15m', refreshExpiresIn: '30d' },
        }),
      ],
    }).compile()
    refreshApp = moduleRef.createNestApplication()
    await refreshApp.init()
  })

  afterAll(async () => {
    await refreshApp.close()
  })

  beforeEach(async () => {
    await prisma.token.deleteMany()
    const oauthDelegate = (prisma as unknown as { oAuthAccount?: { deleteMany: () => Promise<unknown> } }).oAuthAccount
    if (oauthDelegate?.deleteMany) await oauthDelegate.deleteMany()
    await prisma.user.deleteMany()
  })

  it('register returns a 64-char hex refreshToken', async () => {
    const res = await request(refreshApp.getHttpServer()).post('/auth/register').send({
      email: 'refresh@example.com',
      password: 'refreshpass123',
    })
    expect(res.status).toBe(201)
    expect(res.body.refreshToken).toMatch(/^[a-f0-9]{64}$/)
  })

  it('POST /auth/refresh rotates the refresh token; old token rejected on reuse', async () => {
    const reg = await request(refreshApp.getHttpServer()).post('/auth/register').send({
      email: 'rot@example.com',
      password: 'rotpass123',
    })
    const oldRefresh = reg.body.refreshToken as string

    const refRes = await request(refreshApp.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: oldRefresh })
    expect(refRes.status).toBe(200)
    expect(refRes.body.refreshToken).not.toBe(oldRefresh)

    const reused = await request(refreshApp.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: oldRefresh })
    expect(reused.status).toBe(401)
    expect(reused.body.code).toBe('INVALID_TOKEN')
  })

  it('POST /auth/refresh without refreshToken returns 401', async () => {
    const res = await request(refreshApp.getHttpServer()).post('/auth/refresh').send({})
    expect(res.status).toBe(401)
    expect(res.body.code).toBe('INVALID_TOKEN')
  })

  it('POST /auth/revoke makes the refresh token unusable', async () => {
    const reg = await request(refreshApp.getHttpServer()).post('/auth/register').send({
      email: 'revoke@example.com',
      password: 'revokepass123',
    })
    const refresh = reg.body.refreshToken as string

    const rev = await request(refreshApp.getHttpServer())
      .post('/auth/revoke')
      .send({ refreshToken: refresh })
    expect(rev.status).toBe(200)

    const tryRefresh = await request(refreshApp.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: refresh })
    expect(tryRefresh.status).toBe(401)
  })
})

// ---- 0.10: CSRF (opt-in) ----

describeIf('@authcore/nestjs — CSRF (opt-in)', () => {
  let csrfApp: INestApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.register({
          db: prismaAdapter(prisma),
          session: { strategy: 'jwt', secret: AUTH_SECRET, csrf: true },
          useCookies: true,
        }),
      ],
    }).compile()
    csrfApp = moduleRef.createNestApplication()
    const cookieParser = (await import('cookie-parser')).default
    csrfApp.use(cookieParser())
    // Bind CsrfGuard globally
    const { CsrfGuard } = await import('../csrf.guard.js')
    csrfApp.useGlobalGuards(csrfApp.get(CsrfGuard))
    await csrfApp.init()
  })

  afterAll(async () => {
    await csrfApp.close()
  })

  beforeEach(async () => {
    await prisma.token.deleteMany()
    const oauthDelegate = (prisma as unknown as { oAuthAccount?: { deleteMany: () => Promise<unknown> } }).oAuthAccount
    if (oauthDelegate?.deleteMany) await oauthDelegate.deleteMany()
    await prisma.user.deleteMany()
  })

  it('register sets the authcore_token_csrf cookie (not httpOnly)', async () => {
    const res = await request(csrfApp.getHttpServer()).post('/auth/register').send({
      email: 'csrf@example.com',
      password: 'csrfpass123',
    })
    expect(res.status).toBe(201)
    const csrfCookie = (res.headers['set-cookie'] as string[]).find((c) =>
      c.startsWith('authcore_token_csrf='),
    )
    expect(csrfCookie).toBeTruthy()
    expect(csrfCookie!.toLowerCase()).not.toContain('httponly')
  })

  it('state-changing request without X-CSRF-Token returns 403', async () => {
    const reg = await request(csrfApp.getHttpServer()).post('/auth/register').send({
      email: 'csrf2@example.com',
      password: 'csrfpass123',
    })
    const setCookie = reg.headers['set-cookie'] as string[]
    const cookieHeader = setCookie.map((c) => c.split(';')[0]).join('; ')

    const blocked = await request(csrfApp.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', cookieHeader)
      .send({})
    expect(blocked.status).toBe(403)
    expect(blocked.body.code).toBe('CSRF_INVALID')
  })

  it('matching X-CSRF-Token passes the guard', async () => {
    const reg = await request(csrfApp.getHttpServer()).post('/auth/register').send({
      email: 'csrf3@example.com',
      password: 'csrfpass123',
    })
    const setCookie = reg.headers['set-cookie'] as string[]
    const cookieHeader = setCookie.map((c) => c.split(';')[0]).join('; ')
    const csrfPair = setCookie.find((c) => c.startsWith('authcore_token_csrf='))!
    const csrfValue = csrfPair.split(';')[0]!.split('=')[1]!

    const allowed = await request(csrfApp.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfValue)
      .send({})
    // CSRF passed AND the refresh cookie carried a refresh token, so refresh
    // completed successfully. The signal: status != 403 (which would mean
    // CSRF blocked the request).
    expect(allowed.status).toBe(200)
    expect(allowed.body.user.email).toBe('csrf3@example.com')
  })

  it('GET requests skip the CSRF check', async () => {
    const reg = await request(csrfApp.getHttpServer()).post('/auth/register').send({
      email: 'csrfget@example.com',
      password: 'csrfpass123',
    })
    const setCookie = reg.headers['set-cookie'] as string[]
    const cookieHeader = setCookie.map((c) => c.split(';')[0]).join('; ')

    const meRes = await request(csrfApp.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookieHeader)
    expect(meRes.status).toBe(200)
  })
})

// ---- 0.11: OAuth ----

function makeFakeNestProvider(opts: { email?: string; emailVerified?: boolean } = {}) {
  const { email = 'oauth@example.com', emailVerified = true } = opts
  return {
    id: 'google',
    scopes: ['openid', 'email', 'profile'],
    authorize: ({ state, codeChallenge, redirectUri }: { state: string; codeChallenge: string; redirectUri: string }) =>
      `https://provider.example/authorize?state=${state}&challenge=${codeChallenge}&redirect=${encodeURIComponent(redirectUri)}`,
    exchangeCode: async () => ({ accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresIn: 3600 }),
    getUserInfo: async () => ({ id: 'remote-1', email, emailVerified, name: 'Remote' }),
  }
}

describeIf('@authcore/nestjs OAuth (0.11)', () => {
  let oauthApp: INestApplication

  // Top-level describeIf doesn't inherit the main suite's beforeEach. Without
  // this, prior tests leak users + oauth accounts across these tests.
  beforeEach(async () => {
    await prisma.token.deleteMany()
    await prisma.oAuthAccount.deleteMany()
    await prisma.user.deleteMany()
  })

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.register({
          db: prismaAdapter(prisma),
          session: { strategy: 'jwt', secret: AUTH_SECRET },
          oauth: { google: makeFakeNestProvider({ email: 'nest-oauth@example.com' }) },
        }),
      ],
    }).compile()
    oauthApp = moduleRef.createNestApplication()
    await oauthApp.init()
  })

  afterAll(async () => {
    await oauthApp.close()
  })

  it('GET /auth/oauth/google → 302 redirect to provider authorize URL', async () => {
    const res = await request(oauthApp.getHttpServer()).get('/auth/oauth/google')
    expect(res.status).toBe(302)
    expect(res.headers['location']).toContain('https://provider.example/authorize')
    expect(res.headers['location']).toContain('state=')
  })

  it('callback completes OAuth flow and returns JSON (api mode)', async () => {
    const startRes = await request(oauthApp.getHttpServer()).get('/auth/oauth/google')
    const url = new URL(startRes.headers['location']!)
    const state = url.searchParams.get('state')!

    const cbRes = await request(oauthApp.getHttpServer())
      .get(`/auth/oauth/google/callback?code=remote-code&state=${encodeURIComponent(state)}`)
      .set('Cookie', startRes.headers['set-cookie']!)

    expect(cbRes.status).toBe(200)
    expect(cbRes.body.user.email).toBe('nest-oauth@example.com')
    expect(cbRes.body.token).toBeTruthy()
    expect(cbRes.body.refreshToken).toBeTruthy()
  })

  it('rejects callback with bad state (401)', async () => {
    const res = await request(oauthApp.getHttpServer())
      .get('/auth/oauth/google/callback')
      .query({ code: 'abc', state: 'forged.signature' })
    expect(res.status).toBe(401)
  })
})

describeIf('@authcore/nestjs — success redirects (cookie mode)', () => {
  let redirectApp: INestApplication
  const capture = createCaptureEmail()

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.register({
          db: prismaAdapter(prisma),
          session: { strategy: 'jwt', secret: AUTH_SECRET },
          oauth: { google: makeFakeNestProvider({ email: 'nest-redirect@example.com' }) },
          features: ['magicLink'],
          email: { provider: capture.provider, from: 'auth@example.com' },
          baseUrl: 'http://localhost',
          useCookies: true,
          oauthSuccessRedirect: 'https://myapp.com/oauth-done',
          magicLinkSuccessRedirect: 'https://myapp.com/magic-done',
        }),
      ],
    }).compile()
    redirectApp = moduleRef.createNestApplication()
    await redirectApp.init()
  })

  afterAll(async () => {
    await redirectApp.close()
  })

  beforeEach(async () => {
    capture.sent.length = 0
    await prisma.token.deleteMany()
    await prisma.oAuthAccount.deleteMany()
    await prisma.user.deleteMany()
  })

  function expectAuthCookies(res: request.Response) {
    const setCookie = res.headers['set-cookie'] as unknown as string[]
    expect(setCookie.some((c) => c.startsWith('authcore_token='))).toBe(true)
    expect(setCookie.some((c) => c.startsWith('authcore_token_refresh='))).toBe(true)
  }

  it('OAuth callback redirects to oauthSuccessRedirect', async () => {
    const startRes = await request(redirectApp.getHttpServer()).get('/auth/oauth/google')
    const state = new URL(startRes.headers['location']!).searchParams.get('state')!

    const res = await request(redirectApp.getHttpServer())
      .get('/auth/oauth/google/callback')
      .set('Cookie', startRes.headers['set-cookie'] as unknown as string[])
      .query({ code: 'remote-code', state })

    expect(res.status).toBe(302)
    expect(res.headers['location']).toBe('https://myapp.com/oauth-done')
    expectAuthCookies(res)
  })

  it('magic-link consume redirects to magicLinkSuccessRedirect', async () => {
    await request(redirectApp.getHttpServer()).post('/auth/magic-link').send({ email: 'nest-magic@example.com' })
    expect(capture.sent).toHaveLength(1)
    const link = new URL(capture.sent[0]!.html.match(/href="(http[^"]+)"/)![1]!)

    const res = await request(redirectApp.getHttpServer()).get(`${link.pathname}${link.search}`)

    expect(res.status).toBe(302)
    expect(res.headers['location']).toBe('https://myapp.com/magic-done')
    expectAuthCookies(res)
  })
})

describe('AuthModule.registerAsync()', () => {
  const SETTINGS = 'SETTINGS'

  @Module({
    providers: [{ provide: SETTINGS, useValue: { secret: AUTH_SECRET, cookieName: 'custom_session' } }],
    exports: [SETTINGS],
  })
  class SettingsModule {}

  it('awaits the factory, injects imported providers and derives every option', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.registerAsync({
          imports: [SettingsModule],
          inject: [SETTINGS],
          useFactory: async (settings: { secret: string; cookieName: string }) => ({
            db: {} as DatabaseAdapter,
            session: { strategy: 'jwt', secret: settings.secret, cookieName: settings.cookieName, csrf: true },
            baseUrl: 'https://api.example.com',
            useCookies: true,
            oauthSuccessRedirect: 'https://app.example.com/oauth-done',
            magicLinkSuccessRedirect: 'https://app.example.com/magic-done',
          }),
        }),
        TestAppModule,
      ],
    }).compile()

    expect(moduleRef.get(AUTH_CORE, { strict: false }).config.session.secret).toBe(AUTH_SECRET)
    expect(moduleRef.get(AUTH_COOKIE_NAME, { strict: false })).toBe('custom_session')
    expect(moduleRef.get(AUTH_USE_COOKIES, { strict: false })).toBe(true)
    expect(moduleRef.get(AUTH_CSRF_ENABLED, { strict: false })).toBe(true)
    expect(moduleRef.get(AUTH_MODULE_OPTIONS, { strict: false })).toMatchObject({
      baseUrl: 'https://api.example.com',
      oauthSuccessRedirect: 'https://app.example.com/oauth-done',
      magicLinkSuccessRedirect: 'https://app.example.com/magic-done',
    })

    const asyncApp = moduleRef.createNestApplication()
    await asyncApp.init()
    try {
      const res = await request(asyncApp.getHttpServer()).get('/dashboard')
      expect(res.status).toBe(401)
    } finally {
      await asyncApp.close()
    }
  })

  it('fails to start when the factory rejects', async () => {
    const compiling = Test.createTestingModule({
      imports: [
        AuthModule.registerAsync({
          useFactory: async () => {
            throw new Error('config unavailable')
          },
        }),
      ],
    }).compile()

    await expect(compiling).rejects.toThrow('config unavailable')
  })
})

describeIf('AuthModule.registerAsync() with an injected PrismaService', () => {
  class PrismaService extends PrismaClient {
    constructor() {
      super({ datasources: { db: { url: DATABASE_URL } } })
    }
  }

  @Module({ providers: [PrismaService], exports: [PrismaService] })
  class PrismaModule {}

  it('registers a user, authenticates and builds email links from baseUrl', async () => {
    const { provider, sent } = createCaptureEmail()
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.registerAsync({
          imports: [PrismaModule],
          inject: [PrismaService],
          useFactory: (injected: PrismaService) => ({
            db: prismaAdapter(injected),
            session: { strategy: 'jwt', secret: AUTH_SECRET },
            email: { provider, from: 'auth@example.com' },
            features: ['passwordReset'],
            baseUrl: 'https://api.example.com',
          }),
        }),
        TestAppModule,
      ],
    }).compile()
    const service = moduleRef.get(PrismaService, { strict: false })
    const asyncApp = moduleRef.createNestApplication()
    await asyncApp.init()

    try {
      await service.token.deleteMany()
      await service.user.deleteMany()

      const credentials = { email: 'async@example.com', password: 'securepassword123' }
      const registered = await request(asyncApp.getHttpServer()).post('/auth/register').send(credentials)
      expect(registered.status).toBe(201)

      const dashboard = await request(asyncApp.getHttpServer())
        .get('/dashboard')
        .set('Authorization', `Bearer ${registered.body.token}`)
      expect(dashboard.status).toBe(200)
      expect(dashboard.body.user.email).toBe(credentials.email)

      await request(asyncApp.getHttpServer()).post('/auth/forgot-password').send({ email: credentials.email })
      expect(sent).toHaveLength(1)
      expect(sent[0]!.html).toContain('https://api.example.com/')
    } finally {
      await asyncApp.close()
      await service.$disconnect()
    }
  })
})

// ---- 1.0: wiring of the shared HTTP handler ----

describeIf('@authcore/nestjs 1.0', () => {
  let app: INestApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.register({
          db: prismaAdapter(prisma),
          session: { strategy: 'jwt', secret: AUTH_SECRET },
          oauth: { google: makeFakeNestProvider({ email: 'nest-1@example.com' }) },
          baseUrl: 'http://localhost',
          useCookies: true,
          oauthSuccessRedirect: '/dashboard',
        }),
        TestAppModule,
      ],
    }).compile()
    app = moduleRef.createNestApplication()
    app.setGlobalPrefix('api')
    app.useGlobalGuards(app.get(AuthGuard))
    await app.init()
  })

  afterAll(async () => {
    await app.close()
  })

  beforeEach(async () => {
    await prisma.token.deleteMany()
    await prisma.oAuthAccount.deleteMany()
    await prisma.user.deleteMany()
  })

  it('lets people sign up when AuthGuard is global, without cookie-parser', async () => {
    const agent = request.agent(app.getHttpServer())
    await agent.get('/api/auth/me').expect(401)
    await agent.post('/api/auth/register').send({ email: 'g@example.com', password: 'password123' }).expect(201)
    await agent.get('/api/auth/me').expect(200)
    await agent.get('/api/dashboard').expect(200)
  })

  it('honours oauthSuccessRedirect and includes the global prefix in the redirect URI', async () => {
    const agent = request.agent(app.getHttpServer())
    const start = await agent.get('/api/auth/oauth/google')
    const url = new URL(start.headers['location']!)
    expect(url.searchParams.get('redirect')).toBe('http://localhost/api/auth/oauth/google/callback')
    const done = await agent
      .get('/api/auth/oauth/google/callback')
      .query({ code: 'c', state: url.searchParams.get('state')! })
    expect(done.status).toBe(302)
    expect(done.headers['location']).toBe('/dashboard')
  })

  it('accepts the form Apple posts to the OAuth callback', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/auth/oauth/google/callback')
      .type('form')
      .send({ code: 'c', state: 's' })
    expect(res.status).toBe(303)
  })
})
