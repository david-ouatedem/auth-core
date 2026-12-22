import type { Request, Response, NextFunction } from 'express'
import type { AuthCore } from '@authcore/core'
import { DEFAULT_COOKIE_NAME, extractAccessToken } from '@authcore/core'
import type { PublicUser } from '@authcore/types'

// Augment Express Request type to include `user`
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: PublicUser
    }
  }
}

/**
 * Create the authentication middleware.
 * Attaches `req.user` if the token is valid.
 * Returns 401 if no token is provided or the token is invalid.
 */
export function createAuthMiddleware(auth: AuthCore, cookieName = DEFAULT_COOKIE_NAME) {
  return async function authMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const token = extractAccessToken(req.headers, cookieName)
      if (!token) {
        res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' })
        return
      }

      const user = await auth.verifyToken(token)
      if (!user) {
        res.status(401).json({ error: 'Invalid or expired token', code: 'UNAUTHORIZED' })
        return
      }
      req.user = user
    } catch (err) {
      // Express 4 does not catch rejected promises: the request would hang.
      return next(err)
    }
    next()
  }
}

/**
 * Optional middleware that attaches `req.user` if a valid token is present,
 * but does NOT reject unauthenticated requests. Useful for routes that behave
 * differently based on auth state.
 */
export function createOptionalAuthMiddleware(auth: AuthCore, cookieName = DEFAULT_COOKIE_NAME) {
  return async function optionalAuthMiddleware(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const token = extractAccessToken(req.headers, cookieName)
      const user = token ? await auth.verifyToken(token) : null
      if (user) req.user = user
    } catch (err) {
      return next(err)
    }
    next()
  }
}
