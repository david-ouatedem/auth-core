import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { AuthCore, AuthHttpOptions, AuthRouteName } from '@authcore/core'
import { AUTH_ROUTES, createHttpHandler } from '@authcore/core'

export type PluginConfig = AuthHttpOptions

const FORM = 'application/x-www-form-urlencoded'

/**
 * Create a Fastify plugin that registers all auth routes.
 */
export function createAuthPlugin(auth: AuthCore, config: PluginConfig = {}) {
  return async function authPlugin(fastify: FastifyInstance) {
    const handler = createHttpHandler(auth, config)

    const run = (route: AuthRouteName) => async (request: FastifyRequest, reply: FastifyReply) => {
      const { provider } = request.params as { provider?: string }
      const { status, headers, cookies, body } = await handler.handle(route, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        query: request.query as Record<string, unknown>,
        mountPath: fastify.prefix,
        ...(provider !== undefined ? { provider } : {}),
      })
      reply.code(status).headers(headers)
      for (const cookie of cookies) reply.header('set-cookie', cookie)
      return reply.send(body)
    }

    // Apple posts the OAuth response as a form. Scoped to this plugin.
    if (!fastify.hasContentTypeParser(FORM)) {
      fastify.addContentTypeParser(FORM, { parseAs: 'string' }, (_request, body, done) => {
        done(null, Object.fromEntries(new URLSearchParams(body as string)))
      })
    }

    for (const [name, { method }] of Object.entries(AUTH_ROUTES)) {
      const route = name as AuthRouteName
      fastify.route({ method, url: handler.paths[route], handler: run(route) })
    }
    fastify.post(handler.paths.oauthCallback, run('oauthCallback'))
  }
}
