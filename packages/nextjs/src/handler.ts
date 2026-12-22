import type { AuthCore, AuthHttpOptions, AuthRouteName } from '@authcore/core'
import { AUTH_ROUTES, createHttpHandler } from '@authcore/core'

export interface NextAuthHandlerOptions extends Omit<AuthHttpOptions, 'routes' | 'cookieName'> {
  /** Public URL of the app, used to build email links and OAuth redirect URIs. */
  baseUrl: string
  /** Default `true` (the standard Next.js auth pattern). Set false for Bearer-token mode. */
  useCookies?: boolean
  /**
   * Catch-all base path. Default `/api/auth`. Matches the directory you mount the
   * handler at, e.g. `app/api/auth/[...authcore]/route.ts`.
   */
  basePath?: string
}

interface NextAuthRouteHandler {
  GET(request: Request): Promise<Response>
  POST(request: Request): Promise<Response>
}

/**
 * Create a Next.js App Router catch-all auth handler.
 *
 * Mount it at `app/api/auth/[...authcore]/route.ts`:
 *
 * ```ts
 * import { auth } from '@/lib/auth'
 * import { createNextAuthHandler } from '@authcore/nextjs'
 *
 * const handler = createNextAuthHandler(auth, { baseUrl: 'https://myapp.com' })
 * export const { GET, POST } = handler
 * export const runtime = 'nodejs'   // bcryptjs + jsonwebtoken need Node, not Edge
 * ```
 */
export function createNextAuthHandler(
  auth: AuthCore,
  options: NextAuthHandlerOptions,
): NextAuthRouteHandler {
  const { basePath = '/api/auth', ...httpOptions } = options
  const handler = createHttpHandler(auth, { useCookies: true, ...httpOptions })

  async function dispatch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const match = url.pathname.startsWith(`${basePath}/`)
      ? matchRoute(request.method, url.pathname.slice(basePath.length))
      : null
    if (!match) return Response.json({ error: 'Not found', code: 'NOT_FOUND' }, { status: 404 })

    const requestHeaders: Record<string, string> = {}
    request.headers.forEach((value, name) => {
      requestHeaders[name] = value
    })
    const { status, headers, cookies, body } = await handler.handle(match.route, {
      method: request.method,
      headers: requestHeaders,
      body: await readBody(request),
      query: Object.fromEntries(url.searchParams),
      mountPath: basePath,
      ...(match.provider !== undefined ? { provider: match.provider } : {}),
    })

    const responseHeaders = new Headers(headers)
    for (const cookie of cookies) responseHeaders.append('set-cookie', cookie)
    return body === undefined
      ? new Response(null, { status, headers: responseHeaders })
      : Response.json(body, { status, headers: responseHeaders })
  }

  return { GET: dispatch, POST: dispatch }
}

function matchRoute(method: string, pathname: string): { route: AuthRouteName; provider?: string } | null {
  const segments = pathname.split('/').filter(Boolean)
  for (const [name, route] of Object.entries(AUTH_ROUTES)) {
    const acceptsMethod = route.method === method || (name === 'oauthCallback' && method === 'POST')
    const pattern = route.path.split('/').filter(Boolean)
    if (!acceptsMethod || pattern.length !== segments.length) continue
    if (!pattern.every((part, i) => part === ':provider' || part === segments[i])) continue
    const providerIndex = pattern.indexOf(':provider')
    return {
      route: name as AuthRouteName,
      ...(providerIndex >= 0 ? { provider: segments[providerIndex]! } : {}),
    }
  }
  return null
}

async function readBody(request: Request): Promise<unknown> {
  if (request.method === 'GET') return undefined
  try {
    if (request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
      return Object.fromEntries(new URLSearchParams(await request.text()))
    }
    return await request.json()
  } catch {
    return undefined
  }
}
