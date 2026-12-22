import type { DatabaseAdapter, User } from '@authcore/types'

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** Accounts created before 1.0 may be stored with mixed-case emails, hence the exact-match fallback. */
export async function findUserByEmail(db: DatabaseAdapter, email: string): Promise<User | null> {
  const normalized = normalizeEmail(email)
  const user = await db.findUserByEmail(normalized)
  if (user || normalized === email) return user
  return db.findUserByEmail(email)
}
