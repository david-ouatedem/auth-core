import type { FastifyRequest, FastifyReply } from 'fastify'
import type { AuthCore } from '@authcore/core'
import { DEFAULT_COOKIE_NAME, extractAccessToken } from '@authcore/core'
import type { PublicUser } from '@authcore/types'

declare module 'fastify' {
  interface FastifyRequest {
    user?: PublicUser
  }
}

/**
 * Create a preHandler hook that requires authentication.
 * Attaches `request.user` if the token is valid.
 * Returns 401 if no token is provided or the token is invalid.
 */
export function createAuthRequired(auth: AuthCore, cookieName = DEFAULT_COOKIE_NAME) {
  return async function authRequired(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const token = extractAccessToken(request.headers, cookieName)

    if (!token) {
      return reply.code(401).send({ error: 'Authentication required', code: 'UNAUTHORIZED' })
    }

    const user = await auth.verifyToken(token)

    if (!user) {
      return reply.code(401).send({ error: 'Invalid or expired token', code: 'UNAUTHORIZED' })
    }

    request.user = user
  }
}

/**
 * Create a preHandler hook that optionally attaches `request.user`
 * if a valid token is present, but does NOT reject unauthenticated requests.
 */
export function createAuthOptional(auth: AuthCore, cookieName = DEFAULT_COOKIE_NAME) {
  return async function authOptional(
    request: FastifyRequest,
  ): Promise<void> {
    const token = extractAccessToken(request.headers, cookieName)

    if (token) {
      const user = await auth.verifyToken(token)
      if (user) {
        request.user = user
      }
    }
  }
}
