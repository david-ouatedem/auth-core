import { Router, urlencoded } from 'express'
import type { Request, RequestHandler } from 'express'
import type { AuthCore, AuthHttpOptions, AuthRouteName } from '@authcore/core'
import { AUTH_ROUTES, createHttpHandler } from '@authcore/core'

export type RouterConfig = AuthHttpOptions

/**
 * Create and return an Express Router with all auth routes mounted.
 */
export function createAuthRouter(auth: AuthCore, config: RouterConfig = {}): Router {
  const router = Router()
  const handler = createHttpHandler(auth, config)

  const run = (route: AuthRouteName): RequestHandler => (req: Request, res, next) => {
    handler
      .handle(route, {
        method: req.method,
        headers: req.headers,
        body: req.body as unknown,
        query: req.query,
        mountPath: req.baseUrl,
        ...(req.params['provider'] !== undefined ? { provider: String(req.params['provider']) } : {}),
      })
      .then(({ status, headers, cookies, body }) => {
        res.status(status).set(headers)
        for (const cookie of cookies) res.append('Set-Cookie', cookie)
        if (body === undefined) res.end()
        else res.json(body)
      })
      .catch(next)
  }

  for (const [name, { method }] of Object.entries(AUTH_ROUTES)) {
    const route = name as AuthRouteName
    router[method === 'GET' ? 'get' : 'post'](handler.paths[route], run(route))
  }
  // Apple posts the OAuth response as a form.
  router.post(handler.paths.oauthCallback, urlencoded({ extended: false }), run('oauthCallback'))

  return router
}
