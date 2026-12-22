import { randomUUID } from 'node:crypto'
import type { DatabaseAdapter, User } from '@authcore/types'

/**
 * Called once someone proves they own the email of an account that was never verified.
 *
 * Whoever created the account may not be that person, so every credential set up before the
 * proof is dropped (password, sessions, linked OAuth accounts). Without this, an attacker could
 * pre-register a victim's email and keep access after the victim signs in.
 */
export async function claimUnverifiedAccount(db: DatabaseAdapter, user: User): Promise<User> {
  await db.deleteTokensByUserAndType(user.id, 'REFRESH')
  await db.deleteOAuthAccountsByUser(user.id)
  return db.updateUser(user.id, { emailVerified: true, passwordHash: `!UNCLAIMED:${randomUUID()}` })
}
