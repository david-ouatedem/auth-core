# Configuration

The `AuthCoreConfig` object is the single configuration point for AuthCore.

```ts
interface AuthCoreConfig {
  db: DatabaseAdapter
  session: SessionConfig
  email?: EmailConfig
  features?: Array<'emailVerification' | 'passwordReset' | 'invitation' | 'magicLink'>
  password?: { minLength?: number; saltRounds?: number }
  rbac?: { defaultRole?: string; canInvite?: (inviter, invitation) => boolean | Promise<boolean> }
  callbacks?: AuthCallbacks
  oauth?: Record<string, OAuthProvider>
  appName?: string            // shown in authenticator apps (2FA)
}
```

## `db` (required)

A `DatabaseAdapter` implementation. See [Prisma Adapter](/adapters/prisma).

```ts
import { prismaAdapter } from '@authcore/prisma-adapter'

const config = {
  db: prismaAdapter(prisma),
  // ...
}
```

## `session` (required)

```ts
interface SessionConfig {
  strategy: 'jwt'
  secret: string              // at least 32 characters, createAuth throws otherwise
  expiresIn?: string          // access-token (JWT) expiry. default: '7d'. With refresh tokens, use '15m'.
  refreshExpiresIn?: string   // refresh-token expiry. default: '30d'.
  cookieName?: string         // default: 'authcore_token'. Refresh cookie = `${cookieName}_refresh`. CSRF cookie = `${cookieName}_csrf`.
  csrf?: boolean              // opt-in synchronizer-token CSRF protection in cookie mode. default: false.
}
```

`cookieName` is the **single source of truth** for the auth cookie name. It's read by both the route handlers that set the cookie and the middleware/guards that read it. Per-router overrides (`router({ cookieName })`) are honored for backward compatibility but the canonical place is `session.cookieName`.

`refreshExpiresIn` controls how long refresh tokens are valid. Refresh tokens rotate on every `POST /auth/refresh` — the old one is invalidated as the new one is issued. See [Refresh Tokens](/security/refresh-tokens).

`csrf: true` enables CSRF protection in cookie mode. Off by default for backward compatibility. See [CSRF](/security/csrf).

## `email` (optional)

Required if you enable `emailVerification`, `passwordReset`, `invitation` or `magicLink`.

```ts
interface EmailConfig {
  provider: EmailAdapter
  from: string                 // e.g. 'noreply@myapp.com'
  templates?: EmailTemplates   // per-feature template overrides; defaults used when unset
}

interface EmailTemplates {
  verifyEmail?:   (ctx: { email: string; link: string; ttlHours: number }) => { subject, html, text }
  resetPassword?: (ctx: { email: string; link: string; ttlHours: number }) => { subject, html, text }
  invitation?:    (ctx: { email: string; link: string; ttlHours: number; role: string }) => { subject, html, text }
  magicLink?:     (ctx: { email: string; link: string; ttlMinutes: number }) => { subject, html, text }
}
```

See [Resend](/adapters/resend) or [Nodemailer](/adapters/nodemailer) adapters and [Email Templates](/security/email-templates) for customization.

## `features` (optional)

Enable built-in features. Each feature adds routes to the auth router.

```ts
const config = {
  features: ['emailVerification', 'passwordReset', 'invitation'],
  email: {
    provider: resendAdapter(process.env.RESEND_API_KEY!),
    from: 'noreply@myapp.com',
  },
  // ...
}
```

| Feature | Effect | Token TTL |
|---------|--------|-----------|
| `emailVerification` | Sends a verification email on registration; unverified users cannot log in or refresh their session; adds `/verify-email` and `/resend-verification` | 24h |
| `passwordReset` | Adds `/forgot-password` and `/reset-password` routes | 1h |
| `invitation` | Adds `/invite` (protected) and `/accept-invitation` (public) routes | 48h |
| `magicLink` | Adds `/magic-link` and `/magic-link/consume`. See [Magic link](/security/magic-link) | 15min |

[OAuth](/security/oauth) is enabled by the `oauth` option and [2FA](/security/two-factor) is always available: neither has a feature flag.

## `rbac` (optional)

```ts
const config = {
  rbac: { defaultRole: 'user' },  // default: 'user'
}
```

Every user gets a `role` field (string). The default role for new registrations is `'user'`, configurable via `rbac.defaultRole`. The role is embedded in the JWT payload, so authorization checks need no extra DB lookup. Combine with `auth.requireRole(...)` middleware (Express/Fastify) or `RolesGuard` + `@Roles(...)` (NestJS).

### `rbac.canInvite`

Decides who may invite whom through `/invite`. By default, an inviter can only grant `defaultRole` or their own role; anything else is refused with 403 `INVITE_NOT_ALLOWED`. To reserve invitations to admins:

```ts
rbac: {
  canInvite: (inviter, { email, role }) => inviter.role === 'admin',
}
```

Direct calls to `auth.invite(input, { inviteUrl })` are trusted server code: pass `inviter` to apply the rule.

## `password` (optional)

```ts
const config = {
  password: {
    minLength: 8,    // default: 8. The maximum is 72 bytes, bcrypt's limit.
    saltRounds: 12,  // default: 12 (silently clamped from below for safety)
  },
  // ...
}
```

## `callbacks` (optional)

Lifecycle hooks called after auth events.

```ts
const config = {
  callbacks: {
    onSignUp: async (user) => { /* ... */ },
    onSignIn: async (user) => { /* ... */ },
    onSignOut: async (userId) => { /* ... */ },
    onEmailVerified: async (user) => { /* ... */ },       // confirmed through a verification link
    onInvite: async (invited, inviter) => { /* ... */ },  // inviter is null for direct server calls
    onPasswordReset: async (user) => { /* ... */ },
    onTokenRefresh: async (user) => { /* ... */ },        // fires after every refresh
    onFailedLogin: async (email, reason) => { /* ... */ },// 'INVALID_CREDENTIALS' | 'EMAIL_NOT_VERIFIED' | 'INVALID_TWO_FACTOR_CODE' — wire to rate limiter
  },
  // ...
}
```

## Auth Routes

The following routes are registered by `auth.router()` (Express), `auth.plugin()` (Fastify), `AuthModule.register()` (NestJS) or `createNextAuthHandler()` (Next.js):

| Method | Path | Description |
|--------|------|-------------|
| POST | `/register` | Create a new user |
| POST | `/login` | Authenticate and get a token |
| POST | `/logout` | Clear session (cookie mode) |
| GET | `/me` | Get current user (protected) |
| POST | `/verify-email` | Verify email with token |
| POST | `/resend-verification` | Send a new verification email (always 200) |
| POST | `/forgot-password` | Request password reset (always 200) |
| POST | `/reset-password` | Reset password with token |
| POST | `/invite` | Invite a user by email + role (protected) |
| POST | `/accept-invitation` | Accept invitation, set password (public) |
| POST | `/refresh` | Exchange a refresh token for a new JWT + rotated refresh token |
| POST | `/revoke` | Revoke a refresh token (idempotent) |
| POST | `/2fa/setup`, `/2fa/enable`, `/2fa/disable` | Manage 2FA (protected) |
| POST | `/2fa/verify`, `/2fa/recovery` | Complete a sign-in that requires 2FA |
| POST | `/magic-link` | Send a sign-in link (always 200) |
| GET | `/magic-link/consume` | Sign in with a link |
| GET | `/oauth/:provider`, `/oauth/:provider/callback` | OAuth sign-in |

All route paths are customizable via the `routes` option of the Express router and the Fastify plugin.

## HTTP options

Every framework adapter accepts these options:

| Option | Default | Description |
|--------|---------|-------------|
| `baseUrl` | `''` | Public URL of the app, e.g. `https://myapp.com`, without the path the routes are mounted at. Required for emails and OAuth. |
| `useCookies` | `false` | Set httpOnly cookies instead of returning tokens in the body |
| `pages` | see below | Pages that email links open: absolute URLs, or paths on `baseUrl` |
| `oauthSuccessRedirect` | `'/'` in cookie mode | Where the browser goes after an OAuth sign-in |
| `magicLinkSuccessRedirect` | `'/'` in cookie mode | Same, for magic links |

```ts
auth.router({
  baseUrl: 'https://api.myapp.com',
  pages: {
    verifyEmail: 'https://myapp.com/verify-email',        // default: `${baseUrl}/verify-email`
    resetPassword: 'https://myapp.com/reset-password',    // default: `${baseUrl}/reset-password`
    acceptInvitation: 'https://myapp.com/join',           // default: `${baseUrl}/accept-invitation`
    magicLink: 'https://myapp.com/magic-link',            // default: the API's own consume endpoint
  },
})
```

The token is appended as `?token=`. These are pages of **your app**: they read the token and POST it to the matching endpoint.

## Direct-core callers: `forgotPassword` requires `resetUrl`

If you call `createAuth()` from `@authcore/core` directly (not through a framework adapter), you must pass `resetUrl` as the second argument:

```ts
await auth.forgotPassword({ email: user.email }, { resetUrl: 'https://app.example.com/reset-password' })
```

Framework adapters build this URL for you. Without it the call throws `AuthError('resetUrl is required', 'MISSING_URL', 500)`.
