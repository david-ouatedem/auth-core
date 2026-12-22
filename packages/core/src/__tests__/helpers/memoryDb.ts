import { randomUUID } from 'node:crypto'
import type { DatabaseAdapter, OAuthAccount, Token, User } from '@authcore/types'
import { hashToken } from '../../utils/token.js'

/** Behavioural in-memory adapter, for flows where mocking each call would hide the bug. */
export function createMemoryDb() {
  const users = new Map<string, User>()
  const tokens = new Map<string, Token>()
  const oauthAccounts = new Map<string, OAuthAccount>()

  const db: DatabaseAdapter = {
    findUserByEmail: async (email) => [...users.values()].find((u) => u.email === email) ?? null,
    findUserById: async (id) => users.get(id) ?? null,
    createUser: async (data) => {
      if ([...users.values()].some((u) => u.email === data.email)) throw new Error('unique constraint: email')
      const user: User = {
        id: randomUUID(),
        emailVerified: false,
        twoFactorEnabled: false,
        twoFactorSecret: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
        role: data.role ?? 'user',
      }
      users.set(user.id, user)
      return user
    },
    updateUser: async (id, data) => {
      const user = { ...users.get(id)!, ...data }
      users.set(id, user)
      return user
    },
    createToken: async (data) => {
      const token = { id: randomUUID(), createdAt: new Date(), ...data }
      tokens.set(token.id, token)
      return token
    },
    findToken: async (raw, type) =>
      [...tokens.values()].find((t) => t.token === hashToken(raw) && t.type === type) ?? null,
    deleteToken: async (id) => tokens.delete(id),
    deleteExpiredTokens: async () => {
      for (const [id, token] of tokens) if (token.expiresAt < new Date()) tokens.delete(id)
    },
    deleteTokensByUserAndType: async (userId, type) => {
      for (const [id, token] of tokens) if (token.userId === userId && token.type === type) tokens.delete(id)
    },
    findOAuthAccount: async (provider, providerAccountId) =>
      [...oauthAccounts.values()].find(
        (a) => a.provider === provider && a.providerAccountId === providerAccountId,
      ) ?? null,
    createOAuthAccount: async (data) => {
      const account: OAuthAccount = {
        id: randomUUID(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
        refreshToken: data.refreshToken ?? null,
        expiresAt: data.expiresAt ?? null,
      }
      oauthAccounts.set(account.id, account)
      return account
    },
    deleteOAuthAccountsByUser: async (userId) => {
      for (const [id, account] of oauthAccounts) if (account.userId === userId) oauthAccounts.delete(id)
    },
    updateOAuthAccount: async (id, data) => {
      const account = { ...oauthAccounts.get(id)!, ...data }
      oauthAccounts.set(id, account)
      return account
    },
  }
  return { db, users, tokens, oauthAccounts }
}
