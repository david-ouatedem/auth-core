import bcrypt from 'bcryptjs'

const DEFAULT_SALT_ROUNDS = 12

/**
 * Hash a plain-text password using bcrypt.
 *
 * @param password - Plain-text password. Never stored or logged.
 * @param saltRounds - bcrypt cost factor (default: 12, minimum: 12)
 * @returns bcrypt hash string
 */
export async function hashPassword(
  password: string,
  saltRounds: number = DEFAULT_SALT_ROUNDS,
): Promise<string> {
  const rounds = Math.max(saltRounds, DEFAULT_SALT_ROUNDS)
  return bcrypt.hash(password, rounds)
}

let decoyHash: Promise<string> | undefined

/**
 * Spend the same time as a real password check. Used when there is no password to compare
 * against, so response time does not reveal which emails have an account.
 */
export async function verifyDecoyPassword(password: string, saltRounds?: number): Promise<false> {
  decoyHash ??= hashPassword('authcore-decoy', saltRounds)
  await bcrypt.compare(password, await decoyHash)
  return false
}

/** Accounts without a password (OAuth, magic link, pending invitation) store a `!` sentinel. */
export function hasUsablePassword(hash: string): boolean {
  return !hash.startsWith('!')
}

/**
 * Verify a plain-text password against a bcrypt hash.
 * Uses bcrypt's internal timing-safe comparison.
 *
 * @param password - Plain-text candidate password
 * @param hash - bcrypt hash from the database
 * @returns true if the password matches the hash
 */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash)
}
