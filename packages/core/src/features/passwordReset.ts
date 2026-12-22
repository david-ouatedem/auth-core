import type { DatabaseAdapter, EmailAdapter, EmailTemplate, User } from '@authcore/types'
import { InvalidTokenError } from '../errors.js'
import { consumeToken } from './consumeToken.js'
import { generateOpaqueToken, hashToken } from '../utils/token.js'
import { findUserByEmail } from '../utils/email.js'
import { hashPassword } from '../utils/password.js'
import { defaultResetPasswordTemplate } from './templates.js'

const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000 // 1 hour
const PASSWORD_RESET_TTL_HOURS = 1

/**
 * Initiate a password reset flow.
 * Always returns successfully even if the email is not found — prevents email enumeration.
 * Callers should catch and swallow errors from the email send step if needed.
 */
export async function createPasswordReset(params: {
  email: string
  db: DatabaseAdapter
  emailProvider: EmailAdapter
  from: string
  resetUrl: string
  template?: EmailTemplate<{ email: string; link: string; ttlHours: number }>
}): Promise<void> {
  const { email, db, emailProvider, from, resetUrl, template = defaultResetPasswordTemplate } = params

  // Always returns 200 — do not reveal whether the email exists
  const user = await findUserByEmail(db, email)
  if (!user) return

  const rawToken = generateOpaqueToken()
  const hashedToken = hashToken(rawToken)

  await db.createToken({
    userId: user.id,
    type: 'PASSWORD_RESET',
    token: hashedToken,
    expiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_MS),
  })

  const link = `${resetUrl}?token=${rawToken}`
  const rendered = template({ email: user.email, link, ttlHours: PASSWORD_RESET_TTL_HOURS })

  await emailProvider.send({
    from,
    to: user.email,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  })
}

/**
 * Complete a password reset using the raw token from the reset email.
 *
 * Ends every session, and marks the email as verified since the link proves ownership.
 *
 * @throws Error if the token is invalid or expired
 */
export async function resetPassword(params: {
  rawToken: string
  newPassword: string
  db: DatabaseAdapter
  saltRounds?: number
}): Promise<User> {
  const { rawToken, newPassword, db, saltRounds } = params

  const tokenRecord = await consumeToken({
    rawToken,
    type: 'PASSWORD_RESET',
    db,
    errorMessage: 'Invalid or expired reset token',
  })

  const passwordHash = await hashPassword(newPassword, saltRounds)
  const user = await db.findUserById(tokenRecord.userId)
  if (!user) throw new InvalidTokenError('Invalid or expired reset token')

  // Links added before the email was verified may belong to someone else.
  if (!user.emailVerified) await db.deleteOAuthAccountsByUser(user.id)
  const updated = await db.updateUser(user.id, { passwordHash, emailVerified: true })
  await db.deleteTokensByUserAndType(user.id, 'PASSWORD_RESET')
  await db.deleteTokensByUserAndType(user.id, 'REFRESH')
  return updated
}
