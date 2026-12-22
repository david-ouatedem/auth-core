import type { DatabaseAdapter, EmailAdapter, EmailTemplate, User } from '@authcore/types'
import { consumeToken } from './consumeToken.js'
import { generateOpaqueToken, hashToken } from '../utils/token.js'
import { findUserByEmail, normalizeEmail } from '../utils/email.js'
import { hashPassword } from '../utils/password.js'
import { defaultInvitationTemplate } from './templates.js'

const INVITATION_TTL_MS = 48 * 60 * 60 * 1000 // 48 hours
const INVITATION_TTL_HOURS = 48
const INVITED_NO_PASSWORD_SENTINEL = '!INVITED_NO_PASSWORD'

export class UserExistsError extends Error {
  constructor() {
    super('A user with this email already exists')
    this.name = 'UserExistsError'
  }
}

/**
 * Create an invitation for a new user.
 * Creates the user record (with no usable password) and sends an invitation email.
 * Inviting someone who has not accepted yet replaces the previous invitation.
 *
 * @throws Error if a user with the given email already exists
 */
export async function createInvitation(params: {
  email: string
  role: string
  db: DatabaseAdapter
  emailProvider: EmailAdapter
  from: string
  inviteUrl: string
  template?: EmailTemplate<{ email: string; link: string; ttlHours: number; role: string }>
}): Promise<{ rawToken: string; user: User }> {
  const {
    email, role, db, emailProvider, from, inviteUrl,
    template = defaultInvitationTemplate,
  } = params

  const existing = await findUserByEmail(db, email)
  if (existing && existing.passwordHash !== INVITED_NO_PASSWORD_SENTINEL) throw new UserExistsError()

  const user = existing
    ? await db.updateUser(existing.id, { role })
    : await db.createUser({
        email: normalizeEmail(email),
        passwordHash: INVITED_NO_PASSWORD_SENTINEL,
        role,
      })
  await db.deleteTokensByUserAndType(user.id, 'INVITATION')

  const rawToken = generateOpaqueToken()
  const hashedToken = hashToken(rawToken)

  await db.createToken({
    userId: user.id,
    type: 'INVITATION',
    token: hashedToken,
    expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
  })

  const link = `${inviteUrl}?token=${rawToken}`
  const rendered = template({ email: user.email, link, ttlHours: INVITATION_TTL_HOURS, role })

  await emailProvider.send({
    from,
    to: user.email,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  })

  return { rawToken, user }
}

/**
 * Accept an invitation by setting the user's password.
 * Marks the user's email as verified and deletes the invitation token.
 *
 * @throws Error if the token is invalid or expired
 */
export async function acceptInvitation(params: {
  rawToken: string
  newPassword: string
  db: DatabaseAdapter
  saltRounds?: number
}): Promise<{ userId: string }> {
  const { rawToken, newPassword, db, saltRounds } = params

  const tokenRecord = await consumeToken({
    rawToken,
    type: 'INVITATION',
    db,
    errorMessage: 'Invalid or expired invitation token',
  })

  const passwordHash = await hashPassword(newPassword, saltRounds)
  await db.updateUser(tokenRecord.userId, { passwordHash, emailVerified: true })

  return { userId: tokenRecord.userId }
}
