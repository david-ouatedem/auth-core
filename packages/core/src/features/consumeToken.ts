import type { DatabaseAdapter, Token, TokenType } from '@authcore/types'
import { InvalidTokenError } from '../errors.js'

/**
 * Atomically claim a single-use token. The row is deleted before the caller acts on it,
 * and only the request that actually removed it proceeds, so concurrent replays fail.
 */
export async function consumeToken(params: {
  rawToken: string
  type: TokenType
  db: DatabaseAdapter
  errorMessage: string
}): Promise<Token> {
  const { rawToken, type, db, errorMessage } = params
  const record = await db.findToken(rawToken, type)
  if (!record) throw new InvalidTokenError(errorMessage)

  const removed = await db.deleteToken(record.id)
  if (removed === false || record.expiresAt < new Date()) throw new InvalidTokenError(errorMessage)
  return record
}
