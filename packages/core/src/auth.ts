import type { AuthCoreConfig, FailedLoginReason, OAuthProvider, PublicUser, User } from '@authcore/types'
import type { output, ZodTypeAny } from 'zod'
import { AuthError, InvalidTokenError } from './errors.js'
import { DEFAULT_REFRESH_EXPIRY, parseDurationMs } from './utils/duration.js'
import { findUserByEmail, normalizeEmail } from './utils/email.js'
import { hashPassword, hasUsablePassword, verifyDecoyPassword, verifyPassword } from './utils/password.js'
import {
  passwordFingerprint,
  safeCompareTokens,
  signJwt,
  signTwoFactorChallenge,
  verifyJwt,
  verifyTwoFactorChallenge,
} from './utils/token.js'
import {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  verifyEmailSchema,
  resendVerificationSchema,
} from './utils/validation.js'
import {
  createEmailVerification,
  verifyEmail as verifyEmailFeature,
} from './features/emailVerification.js'
import {
  createPasswordReset,
  resetPassword as resetPasswordFeature,
} from './features/passwordReset.js'
import {
  createInvitation,
  UserExistsError,
  acceptInvitation as acceptInvitationFeature,
} from './features/invitation.js'
import {
  issueRefreshToken,
  rotateRefreshToken,
  revokeRefreshToken,
  revokeAllRefreshTokensForUser,
} from './features/refresh.js'
import { startOAuth, completeOAuth } from './features/oauth.js'
import { sendMagicLink as sendMagicLinkFeature, consumeMagicLink as consumeMagicLinkFeature } from './features/magicLink.js'
import {
  setupTwoFactor as setupTwoFactorFeature,
  enableTwoFactor as enableTwoFactorFeature,
  disableTwoFactor as disableTwoFactorFeature,
  verifyTwoFactor as verifyTwoFactorFeature,
  useRecoveryCode as useRecoveryCodeFeature,
} from './features/twoFactor.js'
import {
  inviteSchema,
  acceptInvitationSchema,
  sendMagicLinkSchema,
  consumeMagicLinkSchema,
} from './utils/validation.js'

const MIN_SECRET_LENGTH = 32

export { AuthError } from './errors.js'

/** Successful authentication — full session minted. */
export interface SessionResult {
  user: PublicUser
  token: string
  refreshToken: string
}

/** First-factor passed, awaiting TOTP / recovery code. */
export interface TwoFactorChallengeResult {
  requires2FA: true
  /** Short-lived JWT (5 min default) to pass back to `verifyTwoFactor` / `useRecoveryCode`. */
  challengeToken: string
}

/** Login result is either a full session or a 2FA challenge. */
export type LoginResult = SessionResult | TwoFactorChallengeResult

/**
 * The AuthCore instance returned by createAuth.
 * Framework adapters (Express, Fastify, NestJS, Next.js) wrap this object.
 */
export interface AuthCore {
  /**
   * Register a new user. With the `emailVerification` feature and a `verificationUrl`, also
   * sends the verification email. Framework adapters always pass one.
   * @throws AuthError on validation failure (400) or duplicate email (409)
   */
  register(input: unknown, params?: { verificationUrl?: string }): Promise<SessionResult>

  /**
   * Authenticate a user with email/password.
   *
   * Returns a discriminated union — narrow on `'requires2FA' in result`:
   * - **Session**: `{ user, token, refreshToken }` when 2FA is off for that user.
   * - **Challenge**: `{ requires2FA: true, challengeToken }` when 2FA is on. Pass
   *   the `challengeToken` to {@link verifyTwoFactor} or {@link useRecoveryCode}
   *   along with the user's code to complete the login.
   *
   * @throws AuthError on invalid credentials (401)
   */
  login(input: unknown): Promise<LoginResult>

  /**
   * Verify a JWT and return the public user.
   * Returns null if the token is invalid or expired.
   */
  verifyToken(token: string): Promise<PublicUser | null>

  /**
   * Initiate email verification (requires emailVerification feature).
   * Sends a verification email.
   */
  sendEmailVerification(params: {
    userId: string
    email: string
    verificationUrl: string
  }): Promise<void>

  /**
   * Send a new verification email. Always resolves, whether or not the account exists or
   * is already verified, to prevent email enumeration.
   */
  resendVerification(input: unknown, params: { verificationUrl: string }): Promise<void>

  /**
   * Complete email verification using the raw token.
   * @throws AuthError if token is invalid or expired (400)
   */
  verifyEmail(input: unknown): Promise<void>

  /**
   * Initiate password reset. Always returns successfully when called via a framework
   * adapter (prevents email enumeration). Throws `MISSING_URL` (500) if called directly
   * without a `resetUrl`. Framework adapters always supply one built from baseUrl +
   * the configured reset-password route.
   */
  forgotPassword(input: unknown, params?: { resetUrl: string }): Promise<void>

  /**
   * Complete password reset using the raw token. Signs the user out everywhere.
   * @throws AuthError if token is invalid or expired (400)
   */
  resetPassword(input: unknown): Promise<void>

  /**
   * Invite a new user by email with an optional role.
   * Creates the user record and sends an invitation email. Inviting a pending user again
   * replaces the previous invitation.
   *
   * Pass `inviter` whenever the request comes from a user: `rbac.canInvite` is only enforced
   * then. Without it the call is treated as trusted server code and any role is allowed.
   *
   * @throws AuthError if user already exists (409), the inviter may not grant this role (403)
   *   or the feature is not enabled
   */
  invite(input: unknown, params: { inviteUrl: string; inviter?: PublicUser }): Promise<void>

  /**
   * Accept an invitation by setting a password.
   * @throws AuthError if token is invalid or expired (400)
   */
  acceptInvitation(input: unknown): Promise<SessionResult>

  /**
   * Exchange a refresh token for a new JWT + a freshly rotated refresh token.
   * The old refresh token is invalidated atomically.
   * @throws AuthError(401, 'INVALID_TOKEN') if the refresh token is missing, invalid, or expired
   */
  refresh(rawRefreshToken: string): Promise<SessionResult>

  /**
   * Revoke a single refresh token. Idempotent — succeeds even if the token doesn't exist.
   */
  revoke(rawRefreshToken: string): Promise<void>

  /**
   * Revoke every outstanding refresh token for a user ("log out everywhere").
   */
  revokeAll(userId: string): Promise<void>

  /**
   * Send a magic-link email. Always resolves successfully — does not reveal
   * whether the email exists in the database (enumeration-safe). By default
   * a new user is auto-created if none exists; the email is marked verified
   * because receipt of the link proves email ownership.
   *
   * Requires the `magicLink` feature flag and a configured email provider.
   *
   * @throws AuthError(500, 'FEATURE_DISABLED') if the feature flag is off.
   * @throws AuthError(500, 'EMAIL_NOT_CONFIGURED') if no email provider is set.
   * @throws AuthError(500, 'MISSING_URL') if `magicLinkUrl` is not supplied.
   */
  sendMagicLink(input: unknown, params: { magicLinkUrl: string }): Promise<void>

  /**
   * Consume a magic-link token. Returns a full session, or a 2FA challenge like {@link login}.
   * Tokens are single-use; a second call with the same raw token throws.
   * @throws AuthError(400, 'INVALID_TOKEN') if the token is unknown or expired.
   */
  consumeMagicLink(input: unknown): Promise<LoginResult>

  /**
   * Begin an OAuth flow with the provider registered under the given id (e.g. 'google').
   * Returns the authorization URL the user must be redirected to.
   * @throws AuthError if the provider isn't registered in `config.oauth`.
   */
  oauthStart(
    providerId: string,
    redirectUri: string,
  ): Promise<{ authorizationUrl: string; state: string }>

  /**
   * Complete an OAuth callback. Validates state, exchanges code for tokens, links or creates
   * the user according to the auto-link policy (email-verified only). Returns a 2FA challenge
   * like {@link login} when the user has it enabled.
   *
   * Callers must check that `state` was issued to the same browser (framework adapters use a
   * short-lived cookie), otherwise a victim can be signed in to an attacker's account.
   * @throws AuthError on invalid state (401), EMAIL_NOT_VERIFIED_BY_PROVIDER (409), or
   *   upstream provider failure (502).
   */
  oauthCallback(
    providerId: string,
    params: { code: string; state: string; redirectUri: string },
  ): Promise<(SessionResult & { isNewUser: boolean }) | TwoFactorChallengeResult>

  /**
   * Begin 2FA enrollment. Returns the new TOTP secret, an `otpauth://` URL
   * suitable for QR rendering, and 10 single-use recovery codes the user
   * MUST store. Calling it again overwrites a setup that was not confirmed.
   *
   * The secret is persisted on the user with `twoFactorEnabled` still
   * `false` — call {@link enableTwoFactor} with the first generated code to
   * flip the flag.
   *
   * @throws AuthError(404, 'USER_NOT_FOUND') if the user does not exist.
   * @throws AuthError(409, 'TWO_FACTOR_ALREADY_ENABLED') if 2FA is on; disable it first.
   */
  setupTwoFactor(userId: string): Promise<{
    secret: string
    otpauthUrl: string
    recoveryCodes: string[]
  }>

  /**
   * Confirm 2FA enrollment by verifying the first authenticator code.
   * @throws AuthError(400, 'TWO_FACTOR_NOT_SET_UP') if setup hasn't run.
   * @throws AuthError(400, 'INVALID_TWO_FACTOR_CODE') on a wrong code.
   */
  enableTwoFactor(userId: string, code: string): Promise<void>

  /**
   * Disable 2FA for the user. Requires the user's current password as a
   * confirmation step (prevents an attacker with a stolen session cookie from
   * silently turning off 2FA).
   *
   * @throws AuthError(401, 'INVALID_CREDENTIALS') if the password is wrong.
   * @throws AuthError(404, 'USER_NOT_FOUND') if the user does not exist.
   */
  disableTwoFactor(userId: string, password: string): Promise<void>

  /**
   * Complete a 2FA-pending login. Pass the `challengeToken` from {@link login}
   * along with the user's current TOTP code.
   *
   * @throws AuthError(401, 'INVALID_TOKEN') if the challenge JWT is invalid or expired.
   * @throws AuthError(401, 'INVALID_TWO_FACTOR_CODE') if the TOTP code is wrong.
   */
  verifyTwoFactor(challengeToken: string, code: string): Promise<SessionResult>

  /**
   * Complete a 2FA-pending login using a single-use recovery code. Same
   * challenge flow as {@link verifyTwoFactor}; the matching recovery code is
   * deleted before the session is returned.
   *
   * @throws AuthError(401, 'INVALID_TOKEN') if the challenge JWT is invalid or expired.
   * @throws AuthError(401, 'INVALID_RECOVERY_CODE') if the code is unknown.
   */
  useRecoveryCode(challengeToken: string, code: string): Promise<SessionResult>

  /** The resolved configuration this instance was created with. */
  readonly config: AuthCoreConfig
}

function toPublicUser(user: {
  id: string
  email: string
  emailVerified: boolean
  role: string
  twoFactorEnabled: boolean
  createdAt: Date
  updatedAt: Date
  passwordHash: string
}): PublicUser {
  return {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
    role: user.role,
    twoFactorEnabled: user.twoFactorEnabled,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  }
}

/**
 * Create an AuthCore instance from the provided configuration.
 * This is the main entry point for the core package.
 *
 * @example
 * ```ts
 * import { createAuth } from '@authcore/core'
 * import { prismaAdapter } from '@authcore/prisma-adapter'
 *
 * const auth = createAuth({
 *   db: prismaAdapter(prisma),
 *   session: { strategy: 'jwt', secret: process.env.AUTH_SECRET! },
 * })
 * ```
 */
export function createAuth(config: AuthCoreConfig): AuthCore {
  const { db, session, email, features = [], password: pwConfig = {}, callbacks = {}, rbac = {} } = config
  if (typeof session.secret !== 'string' || session.secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `session.secret must be at least ${MIN_SECRET_LENGTH} characters. Generate one with: openssl rand -hex 32`,
    )
  }

  const saltRounds = pwConfig.saltRounds ?? 12
  const minPasswordLength = pwConfig.minLength ?? 8
  const expiresIn = session.expiresIn ?? '7d'
  parseDurationMs('session.expiresIn', expiresIn)
  const refreshTtlMs = parseDurationMs('session.refreshExpiresIn', session.refreshExpiresIn ?? DEFAULT_REFRESH_EXPIRY)
  const defaultRole = rbac.defaultRole ?? 'user'

  const hasEmailVerification = features.includes('emailVerification')
  const hasPasswordReset = features.includes('passwordReset')
  const hasInvitation = features.includes('invitation')
  const hasMagicLink = features.includes('magicLink')

  function signAccessToken(user: User): string {
    return signJwt(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
        pwv: passwordFingerprint(user.passwordHash, session.secret),
      },
      session.secret,
      expiresIn,
    )
  }

  async function createSession(user: User): Promise<SessionResult> {
    const refreshToken = await issueRefreshToken({ userId: user.id, db, ttlMs: refreshTtlMs })
    return { user: toPublicUser(user), token: signAccessToken(user), refreshToken }
  }

  async function failLogin(userEmail: string, reason: FailedLoginReason, error: AuthError): Promise<never> {
    await callbacks.onFailedLogin?.(userEmail, reason)
    throw error
  }

  async function sendVerification(user: User, verificationUrl: string): Promise<void> {
    if (!email) throw new AuthError('Email provider is not configured', 'EMAIL_NOT_CONFIGURED', 500)
    await createEmailVerification({
      userId: user.id,
      email: user.email,
      db,
      emailProvider: email.provider,
      from: email.from,
      verificationUrl,
      ...(email.templates?.verifyEmail ? { template: email.templates.verifyEmail } : {}),
    })
  }

  /** Resolve the user behind a 2FA challenge token before checking their second factor. */
  async function completeTwoFactor(
    challengeToken: string,
    code: string,
    verify: (userId: string, code: string) => Promise<User>,
    invalidCode: { reason: string; message: string },
  ): Promise<SessionResult> {
    const payload = verifyTwoFactorChallenge(challengeToken, session.secret)
    if (!payload) throw new AuthError('Invalid or expired 2FA challenge', 'INVALID_TOKEN', 401)
    requireString(code, 'code')

    let user: User
    try {
      user = await verify(payload.sub, code)
    } catch (err) {
      const reason = err instanceof Error ? err.message : ''
      if (reason === invalidCode.reason) {
        const target = await db.findUserById(payload.sub)
        return failLogin(
          target?.email ?? '',
          'INVALID_TWO_FACTOR_CODE',
          new AuthError(invalidCode.message, reason, 401),
        )
      }
      if (reason === 'TWO_FACTOR_NOT_ENABLED') {
        throw new AuthError('2FA is not enabled for this user', reason, 400)
      }
      if (reason === 'USER_NOT_FOUND') throw new AuthError('User not found', reason, 404)
      throw err
    }
    const result = await createSession(user)
    await callbacks.onSignIn?.(result.user)
    return result
  }

  return {
    async register(input, params) {
      const { email: userEmail, password } = parse(registerSchema(minPasswordLength), input)
      const emailExists = () =>
        new AuthError('An account with this email already exists', 'EMAIL_EXISTS', 409)

      if (await findUserByEmail(db, userEmail)) throw emailExists()

      const passwordHash = await hashPassword(password, saltRounds)
      let user: User
      try {
        user = await db.createUser({ email: normalizeEmail(userEmail), passwordHash, role: defaultRole })
      } catch (err) {
        // A concurrent request may have taken the email between the check and the insert.
        if (await findUserByEmail(db, userEmail)) throw emailExists()
        throw err
      }

      const result = await createSession(user)
      if (hasEmailVerification && email && params?.verificationUrl) {
        try {
          await sendVerification(user, params.verificationUrl)
        } catch (err) {
          // The account exists at this point; the user can ask for another email.
          console.error('[AuthCore] Could not send the verification email', err)
        }
      }
      await callbacks.onSignUp?.(result.user)

      return result
    },

    async login(input) {
      const { email: userEmail, password } = parse(loginSchema, input)

      const user = await findUserByEmail(db, userEmail)
      const valid =
        user && hasUsablePassword(user.passwordHash)
          ? await verifyPassword(password, user.passwordHash)
          : await verifyDecoyPassword(password, saltRounds)
      if (!user || !valid) {
        return failLogin(
          userEmail,
          'INVALID_CREDENTIALS',
          new AuthError('Invalid email or password', 'INVALID_CREDENTIALS', 401),
        )
      }

      if (hasEmailVerification && !user.emailVerified) {
        return failLogin(userEmail, 'EMAIL_NOT_VERIFIED', emailNotVerified())
      }

      if (user.twoFactorEnabled) {
        return { requires2FA: true, challengeToken: signTwoFactorChallenge(user.id, session.secret) }
      }

      const result = await createSession(user)
      await callbacks.onSignIn?.(result.user)
      return result
    },

    async verifyToken(token) {
      const payload = verifyJwt(token, session.secret)
      if (!payload) return null

      const user = await db.findUserById(payload.sub)
      if (!user) return null
      // Tokens issued before 1.0 have no fingerprint and stay valid until they expire.
      if (
        payload.pwv !== undefined &&
        !safeCompareTokens(payload.pwv, passwordFingerprint(user.passwordHash, session.secret))
      ) {
        return null
      }

      return toPublicUser(user)
    },

    async sendEmailVerification({ userId, email: userEmail, verificationUrl }) {
      if (!hasEmailVerification) {
        throw new AuthError('emailVerification feature is not enabled', 'FEATURE_DISABLED', 500)
      }
      if (!email) {
        throw new AuthError('Email provider is not configured', 'EMAIL_NOT_CONFIGURED', 500)
      }
      await createEmailVerification({
        userId,
        email: userEmail,
        db,
        emailProvider: email.provider,
        from: email.from,
        verificationUrl,
        ...(email.templates?.verifyEmail ? { template: email.templates.verifyEmail } : {}),
      })
    },

    async resendVerification(input, { verificationUrl }) {
      const parsed = resendVerificationSchema.safeParse(input)
      if (!hasEmailVerification || !parsed.success) return

      try {
        const user = await findUserByEmail(db, parsed.data.email)
        if (user && !user.emailVerified) await sendVerification(user, verificationUrl)
      } catch (err) {
        console.error('[AuthCore] Could not send the verification email', err)
      }
    },

    async verifyEmail(input) {
      const { token } = parse(verifyEmailSchema, input)
      const user = await withTokenErrors(400, () => verifyEmailFeature({ rawToken: token, db }))
      await callbacks.onEmailVerified?.(toPublicUser(user))
    },

    async forgotPassword(input, params) {
      // Every early return below looks the same to the caller, to prevent email enumeration.
      if (!hasPasswordReset) return
      const parsed = forgotPasswordSchema.safeParse(input)
      if (!parsed.success || !email) return

      if (!params?.resetUrl) {
        throw new AuthError(
          'resetUrl is required when the passwordReset feature is enabled',
          'MISSING_URL',
          500,
        )
      }

      try {
        await createPasswordReset({
          email: parsed.data.email,
          db,
          emailProvider: email.provider,
          from: email.from,
          resetUrl: params.resetUrl,
          ...(email.templates?.resetPassword ? { template: email.templates.resetPassword } : {}),
        })
      } catch (err) {
        console.error('[AuthCore] Could not send the password reset email', err)
      }
    },

    async resetPassword(input) {
      const { token, password } = parse(resetPasswordSchema(minPasswordLength), input)
      const user = await withTokenErrors(400, () =>
        resetPasswordFeature({ rawToken: token, newPassword: password, db, saltRounds }),
      )
      await callbacks.onPasswordReset?.(toPublicUser(user))
    },

    async invite(input, { inviteUrl, inviter }) {
      if (!hasInvitation) {
        throw new AuthError('invitation feature is not enabled', 'FEATURE_DISABLED', 500)
      }
      if (!email) {
        throw new AuthError('Email provider is not configured', 'EMAIL_NOT_CONFIGURED', 500)
      }

      const { email: invitedEmail, role = defaultRole } = parse(inviteSchema, input)

      if (inviter) {
        const allowed = rbac.canInvite
          ? await rbac.canInvite(inviter, { email: invitedEmail, role })
          : role === defaultRole || role === inviter.role
        if (!allowed) {
          throw new AuthError('You are not allowed to send this invitation', 'INVITE_NOT_ALLOWED', 403)
        }
      }

      try {
        const { user } = await createInvitation({
          email: invitedEmail,
          role,
          db,
          emailProvider: email.provider,
          from: email.from,
          inviteUrl,
          ...(email.templates?.invitation ? { template: email.templates.invitation } : {}),
        })
        await callbacks.onInvite?.(toPublicUser(user), inviter ?? null)
      } catch (err) {
        if (err instanceof UserExistsError) throw new AuthError(err.message, 'EMAIL_EXISTS', 409)
        throw err
      }
    },

    async acceptInvitation(input) {
      const { token, password } = parse(acceptInvitationSchema(minPasswordLength), input)
      const { userId } = await withTokenErrors(400, () =>
        acceptInvitationFeature({ rawToken: token, newPassword: password, db, saltRounds }),
      )

      const user = await db.findUserById(userId)
      if (!user) throw new AuthError('User not found', 'USER_NOT_FOUND', 404)

      const result = await createSession(user)
      await callbacks.onSignUp?.(result.user)
      return result
    },

    async refresh(rawRefreshToken) {
      if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
        throw new AuthError('Refresh token is required', 'INVALID_TOKEN', 401)
      }
      const rotated = await withTokenErrors(401, () =>
        rotateRefreshToken({ rawToken: rawRefreshToken, db, ttlMs: refreshTtlMs }),
      )
      const user = await db.findUserById(rotated.userId)
      if (!user) throw new AuthError('User no longer exists', 'INVALID_TOKEN', 401)

      // Sign-up grants a first session, but it cannot be extended without verifying the email.
      if (hasEmailVerification && !user.emailVerified) {
        await revokeRefreshToken({ rawToken: rotated.newRawToken, db })
        throw emailNotVerified()
      }

      const publicUser = toPublicUser(user)
      await callbacks.onTokenRefresh?.(publicUser)
      return { user: publicUser, token: signAccessToken(user), refreshToken: rotated.newRawToken }
    },

    async revoke(rawRefreshToken) {
      if (!rawRefreshToken || typeof rawRefreshToken !== 'string') return
      const revoked = await revokeRefreshToken({ rawToken: rawRefreshToken, db })
      if (revoked) await callbacks.onSignOut?.(revoked.userId)
    },

    async revokeAll(userId) {
      await revokeAllRefreshTokensForUser({ userId, db })
      await callbacks.onSignOut?.(userId)
    },

    async sendMagicLink(input, { magicLinkUrl }) {
      if (!hasMagicLink) {
        throw new AuthError('magicLink feature is not enabled', 'FEATURE_DISABLED', 500)
      }
      if (!email) {
        throw new AuthError('Email provider is not configured', 'EMAIL_NOT_CONFIGURED', 500)
      }
      if (!magicLinkUrl) {
        throw new AuthError(
          'magicLinkUrl is required when the magicLink feature is enabled',
          'MISSING_URL',
          500,
        )
      }

      // Every outcome below looks the same to the caller, to prevent email enumeration.
      const parsed = sendMagicLinkSchema.safeParse(input)
      if (!parsed.success) return

      try {
        await sendMagicLinkFeature({
          email: parsed.data.email,
          db,
          emailProvider: email.provider,
          from: email.from,
          magicLinkUrl,
          defaultRole,
          ...(email.templates?.magicLink ? { template: email.templates.magicLink } : {}),
        })
      } catch (err) {
        console.error('[AuthCore] Could not send the magic link', err)
      }
    },

    async consumeMagicLink(input) {
      if (!hasMagicLink) {
        throw new AuthError('magicLink feature is not enabled', 'FEATURE_DISABLED', 500)
      }
      const parsed = consumeMagicLinkSchema.safeParse(input)
      if (!parsed.success) throw new AuthError('Token is required', 'INVALID_TOKEN', 400)

      const { user } = await withTokenErrors(400, () =>
        consumeMagicLinkFeature({ rawToken: parsed.data.token, db }),
      )
      if (user.twoFactorEnabled) {
        return { requires2FA: true, challengeToken: signTwoFactorChallenge(user.id, session.secret) }
      }

      const result = await createSession(user)
      await callbacks.onSignIn?.(result.user)
      return result
    },

    async oauthStart(providerId, redirectUri) {
      return startOAuth({ provider: getProvider(config, providerId), redirectUri, secret: session.secret })
    },

    async oauthCallback(providerId, { code, state, redirectUri }) {
      const provider = getProvider(config, providerId)
      let completed
      try {
        completed = await completeOAuth({
          provider,
          state,
          code,
          redirectUri,
          secret: session.secret,
          db,
          defaultRole,
        })
      } catch (err) {
        // Re-wrap OAuthError-shaped errors as AuthError so callers get a consistent type.
        if (err && typeof err === 'object' && (err as { isOAuthError?: boolean }).isOAuthError) {
          const e = err as Error & { code: string; statusCode: number }
          throw new AuthError(e.message, e.code, e.statusCode, { cause: e.cause })
        }
        throw err
      }

      const { user, isNewUser } = completed
      if (user.twoFactorEnabled) {
        return { requires2FA: true, challengeToken: signTwoFactorChallenge(user.id, session.secret) }
      }

      const result = await createSession(user)
      await (isNewUser ? callbacks.onSignUp : callbacks.onSignIn)?.(result.user)
      return { ...result, isNewUser }
    },

    async setupTwoFactor(userId) {
      const user = await db.findUserById(userId)
      if (!user) throw new AuthError('User not found', 'USER_NOT_FOUND', 404)
      if (user.twoFactorEnabled) {
        throw new AuthError(
          '2FA is already enabled. Disable it before setting it up again',
          'TWO_FACTOR_ALREADY_ENABLED',
          409,
        )
      }
      return setupTwoFactorFeature({ userId, email: user.email, issuer: config.appName ?? 'AuthCore', db })
    },

    async enableTwoFactor(userId, code) {
      requireString(code, 'code')
      try {
        await enableTwoFactorFeature({ userId, code, db })
      } catch (err) {
        const reason = err instanceof Error ? err.message : ''
        if (reason === 'USER_NOT_FOUND') throw new AuthError('User not found', reason, 404)
        if (reason === 'TWO_FACTOR_NOT_SET_UP') {
          throw new AuthError('2FA has not been set up — call setupTwoFactor first', reason, 400)
        }
        if (reason === 'INVALID_TWO_FACTOR_CODE') {
          throw new AuthError('Invalid authenticator code', reason, 400)
        }
        throw err
      }
    },

    async disableTwoFactor(userId, password) {
      requireString(password, 'password')
      const user = await db.findUserById(userId)
      if (!user) throw new AuthError('User not found', 'USER_NOT_FOUND', 404)
      if (!(await verifyPassword(password, user.passwordHash))) {
        throw new AuthError('Invalid password', 'INVALID_CREDENTIALS', 401)
      }
      await disableTwoFactorFeature({ userId, db })
    },

    async verifyTwoFactor(challengeToken, code) {
      return completeTwoFactor(
        challengeToken,
        code,
        (userId, value) => verifyTwoFactorFeature({ userId, code: value, db }),
        { reason: 'INVALID_TWO_FACTOR_CODE', message: 'Invalid authenticator code' },
      )
    },

    async useRecoveryCode(challengeToken, code) {
      return completeTwoFactor(
        challengeToken,
        code,
        (userId, value) => useRecoveryCodeFeature({ userId, rawCode: value, db }),
        { reason: 'INVALID_RECOVERY_CODE', message: 'Invalid recovery code' },
      )
    },

    config,
  }
}

function parse<T extends ZodTypeAny>(schema: T, input: unknown): output<T> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    throw new AuthError(parsed.error.errors[0]?.message ?? 'Validation failed', 'VALIDATION_ERROR', 400)
  }
  return parsed.data
}

function requireString(value: unknown, name: string): void {
  if (typeof value !== 'string' || value === '') {
    throw new AuthError(`${name} is required`, 'VALIDATION_ERROR', 400)
  }
}

/** Only token problems are the client's fault. Anything else, e.g. a database outage, must surface as is. */
async function withTokenErrors<T>(statusCode: number, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof InvalidTokenError) throw new AuthError(err.message, 'INVALID_TOKEN', statusCode)
    throw err
  }
}

function emailNotVerified(): AuthError {
  return new AuthError('Please verify your email address before signing in', 'EMAIL_NOT_VERIFIED', 403)
}

function getProvider(config: AuthCoreConfig, providerId: string): OAuthProvider {
  const provider = Object.hasOwn(config.oauth ?? {}, providerId) ? config.oauth?.[providerId] : undefined
  if (!provider) {
    throw new AuthError(`OAuth provider '${providerId}' is not configured`, 'OAUTH_PROVIDER_UNKNOWN', 400)
  }
  return provider
}
