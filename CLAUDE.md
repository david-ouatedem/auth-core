# CLAUDE.md — AuthCore Project Memory

## What This Project Is

AuthCore is a Devise-inspired, framework-agnostic authentication library for the JS ecosystem.
It is a **pnpm monorepo** (pnpm 11) containing 13 packages under `packages/` (all released together under one version via Changesets), three scaffold templates, a VitePress docs site, and four example apps.

## Package Dependency Graph

```
@authcore/types                (standalone — shared type definitions, no runtime deps)
    ↑
    ├── @authcore/core         (server core — bcryptjs, jsonwebtoken, zod)
    │       ↑
    │       ├── @authcore/prisma-adapter      (peerDep: @prisma/client)
    │       ├── @authcore/drizzle-adapter     (peerDep: drizzle-orm >=0.30 <0.46; Postgres + SQLite)
    │       ├── @authcore/resend-adapter      (dep: resend)
    │       ├── @authcore/nodemailer-adapter  (dep: nodemailer)
    │       ├── @authcore/express             (peerDep: express)
    │       ├── @authcore/fastify             (peerDep: fastify)
    │       ├── @authcore/nestjs              (peerDeps: @nestjs/common, @nestjs/core, reflect-metadata)
    │       └── @authcore/nextjs              (peerDeps: next ^13.4 to ^16, react; App Router handler + middleware)
    │
    └── @authcore/core-web     (framework-agnostic web auth service, native fetch only)
            ↑
            └── @authcore/react                (peerDep: react ^18 || ^19)

create-authcore-app           (CLI scaffolder; standalone)
```

## Project Structure

```
auth-core/
├── packages/
│   ├── types/              @authcore/types — User, Token, adapter interfaces, AuthCoreConfig, SessionConfig
│   ├── core/               @authcore/core — createAuth factory, http.ts (HTTP behaviour shared by every framework adapter), features (emailVerification, passwordReset, invitation, magicLink, twoFactor, oauth, refresh, templates)
│   ├── core-web/           @authcore/core-web — AuthWebService class for browser auth (api/cookie modes)
│   ├── prisma-adapter/     @authcore/prisma-adapter — Prisma DatabaseAdapter (supports Prisma 5 and 6)
│   ├── drizzle-adapter/    @authcore/drizzle-adapter — Drizzle DatabaseAdapter (pg/ and sqlite/ variants)
│   ├── resend-adapter/     @authcore/resend-adapter — Resend EmailAdapter
│   ├── nodemailer-adapter/ @authcore/nodemailer-adapter — SMTP EmailAdapter via nodemailer
│   ├── express/            @authcore/express — Express Router + middleware (Bearer or cookie)
│   ├── fastify/            @authcore/fastify — Fastify plugin + preHandler hooks
│   ├── nestjs/             @authcore/nestjs — Dynamic module, AuthGuard, RolesGuard, decorators
│   ├── nextjs/             @authcore/nextjs — App Router route handler, createAuthMiddleware (cookie-presence check), server/client helpers
│   ├── react/              @authcore/react — AuthProvider, useAuth, ProtectedRoute, useRole/useHasRole
│   └── create-authcore-app/ CLI: scaffolds api-only, monorepo, or frontend-only templates
├── docs/                   VitePress site (deployed to GitHub Pages)
├── examples/               api-only, monorepo, frontend-only, nextjs working apps (only examples/nextjs is a workspace member)
├── memory/                 Project-local Claude memory (MEMORY.md + topic files)
├── pnpm-workspace.yaml     Workspace globs + `allowBuilds` (pnpm 11 build-script allowlist)
├── .changeset/             Changesets config (versioning/release)
├── tsconfig.base.json      Shared strict TS config (ES2022, NodeNext)
├── vitest.config.ts        Workspace vitest, fileParallelism: false + singleFork (shared Postgres)
├── docker-compose.yml      Postgres 16 on port 5433 for integration tests
├── .env.example            DATABASE_URL + AUTH_SECRET
├── CLAUDE.md               This file
└── BUILD_LOG.md            Step-by-step build journal (historical)
```

## Key Architectural Decisions

- **Zero framework deps in @authcore/core and @authcore/core-web** — they stay portable and testable in isolation.
- **`@authcore/types` is the single source of truth** for User/Token/Adapter/Config shapes. Both server and browser packages depend on it; the browser side never pulls bcryptjs/jsonwebtoken/zod.
- **Cookie name lives under `SessionConfig.cookieName`** (single source of truth). Framework routers and middleware/guards all read it via `auth.config.session.cookieName`. Per-router overrides exist for backward compatibility.
- **Passwords**: bcryptjs with ≥12 rounds (silently clamped from below), never logged.
- **Tokens**: 32 random bytes → SHA-256 hashed before DB storage; raw token returned to user once.
- **Timing-safe comparison**: `crypto.timingSafeEqual` for the explicit token-compare helper.
- **Forgot password always returns 200** — prevents email enumeration. **Reset URL is now passed by framework adapters**; core throws `MISSING_URL` (500) if a direct caller forgets it (security regression fix in 0.7).
- **HTTP behaviour lives once**, in `packages/core/src/http.ts`. Fix routes, cookies, CSRF and redirects there, not in an adapter.
- **Single-use tokens** go through `features/consumeToken.ts` (atomic delete first).
- **Every sign-in method must honour 2FA**: return the challenge, never a session.
- **JWT HS256 only**, payload carries `{ sub, email, role, pwv }` (`pwv` = password fingerprint, so a password change invalidates it) so RBAC checks need no DB hit.
- **Zod** for all input validation.
- **Integration tests** use real Postgres via Docker — port 5433. They skip gracefully when `DATABASE_URL` is unset.

## Features

| Feature | Enabled via | TTL | Effect |
|---------|-------------|-----|--------|
| `emailVerification` | `features: ['emailVerification']` | 24h | Sends the email on registration; login blocks unverified users; adds `/verify-email`, `/resend-verification` |
| `passwordReset`     | `features: ['passwordReset']`     | 1h  | Adds `/forgot-password`, `/reset-password` |
| `invitation`        | `features: ['invitation']`        | 48h | Authenticated users can invite others; `rbac.canInvite` decides which roles |
| RBAC                | `rbac.defaultRole: 'user'` (default) | n/a | `role` field on User, included in JWT |
| Refresh tokens      | Always on (0.10+)                 | 30d | `/refresh`, `/revoke` routes; rotated on every use; `auth.revokeAll(userId)` for log-out-everywhere |
| CSRF (cookie mode)  | `session.csrf: true` (opt-in)     | n/a | Synchronizer token cookie + `X-CSRF-Token` header on state-changing requests |
| Email templates     | `email.templates: { ... }`        | n/a | Per-feature render functions; defaults preserved when unset |
| Magic link, 2FA, OAuth | see `packages/core/src/features/{magicLink,twoFactor,oauth}.ts` | n/a | OAuth providers in `packages/core/src/oauth/` (google, github, discord, microsoft, apple). Check the docs/source for exact config before relying on details |

## Commands to Resume Work

```bash
# Install all deps
pnpm install

# Build all packages (types → core/core-web → adapters → frameworks → react → nextjs → cli)
# Required before tests: packages import each other via dist/
pnpm -w run build

# Typecheck every package
pnpm -w run lint

# Install the packed tarballs in an empty project and load them (after a build)
node scripts/smoke.mjs

# Run all tests (unit + integration; integration skips if no DB)
pnpm -w run test

# Run tests for a specific package
pnpm --filter @authcore/core test
pnpm --filter @authcore/prisma-adapter test
pnpm --filter @authcore/express test
pnpm --filter @authcore/fastify test
pnpm --filter @authcore/nestjs test
pnpm --filter @authcore/react test
pnpm --filter @authcore/nextjs test
pnpm --filter @authcore/drizzle-adapter test

# Start Postgres for integration tests
docker compose up -d
pnpm --filter @authcore/prisma-adapter db:generate   # generate Prisma client (needed for prisma-adapter tests/build)
pnpm --filter @authcore/prisma-adapter db:push

# Stop Postgres
docker compose down

# Docs site
pnpm docs:dev    # local preview
pnpm docs:build  # production build for Pages
```

## Environment Setup

```bash
cp .env.example .env
# Edit .env with real DATABASE_URL and AUTH_SECRET (≥32 chars)
```

## pnpm 11 Notes

- Dependency build scripts must be allowlisted in `pnpm-workspace.yaml` under `allowBuilds` (currently `@nestjs/core`, `@prisma/client`, `@prisma/engines`, `better-sqlite3`, `esbuild`, `prisma`, `sharp` → `true`). After a fresh `pnpm install`, run `pnpm approve-builds --all` if pnpm reports ignored builds.
- The `pnpm.onlyBuiltDependencies` field in root `package.json` is no longer read by pnpm 11 (it triggers a warning on every command); `allowBuilds` replaces it.
- Without `DATABASE_URL`, the integration test files are skipped.

## Testing Rules (Always Follow These)

- **Every code change must be accompanied by tests.** New features get new tests; bug fixes get a regression test; refactors must keep existing tests green.
- Add tests to the existing test file for the package being changed. Do not create standalone test files unless a test file doesn't exist yet.
- For tests that send emails, **use the inlined `createCaptureEmail()` helper** at the top of each framework integration test file (Express/Fastify/NestJS). It captures the outgoing email so you can assert URL content. A canonical version lives at `packages/core/src/__tests__/helpers/captureEmailAdapter.ts` for core unit tests. **Don't try to import test helpers across packages** — the `@authcore/core` package's `exports` field doesn't allow deep-imports into `__tests__/`. Just copy the ~10-line capture function inline.
- Run the affected package's tests after writing them (`pnpm --filter <package> test --run`) and confirm all pass before considering the task done.

## Security Rules (Never Break These)

1. Passwords hashed with bcryptjs ≥12 rounds (silent clamp from below), never stored or logged plain.
2. Tokens: random, hashed before storage, raw value returned to user only once.
3. Token comparison: always `crypto.timingSafeEqual`.
4. Forgot password: always return 200.
5. **Never embed `session.secret` or any other secret in URLs, email bodies, logs, or error messages.** Reset/verify/invite URLs come from `baseUrl + paths.*` in the framework router; core throws if a caller forgets to supply one.
6. All inputs validated with Zod before any processing.
7. Token TTLs: password reset 1h, email verification 24h, invitation 48h.

## Adding a New Database Adapter

Implement `DatabaseAdapter` from `@authcore/types`:

```ts
import type { DatabaseAdapter } from '@authcore/types'

export function myDbAdapter(client: MyDbClient): DatabaseAdapter {
  return {
    findUserByEmail: async (email) => { ... },
    findUserById: async (id) => { ... },
    createUser: async (data) => { ... },
    updateUser: async (id, data) => { ... },
    createToken: async (data) => { ... },
    findToken: async (token, type) => { ... },
    deleteToken: async (id) => { ... }, // atomic; true only if this call removed the row
    deleteExpiredTokens: async () => { ... },
    // …plus deleteTokensByUserAndType and the four OAuth account methods
  }
}
```

`findToken` MUST hash the raw token (SHA-256) before querying the DB — see `packages/prisma-adapter/src/index.ts:65-69`.

## Adding a New Email Adapter

```ts
import type { EmailAdapter } from '@authcore/types'

export function myEmailAdapter(config: MyConfig): EmailAdapter {
  return {
    send: async ({ from, to, subject, html, text }) => { ... },
  }
}
```

## Adding a New Framework Adapter

All HTTP behaviour (routes, cookies, CSRF, redirects, error codes) lives in `createHttpHandler` from `@authcore/core`, so an adapter only translates requests and responses:

1. Accept an `AuthCoreConfig` and create a core instance with `createAuth(config)`.
2. Create one handler with `createHttpHandler(core, options)`, where `options` is `AuthHttpOptions`.
3. For each entry of `AUTH_ROUTES`, mount `handler.paths[name]` with its `method` and call `handler.handle(name, { method, headers, body, query, provider, mountPath })`. Also mount `POST` on the `oauthCallback` path, with a form body parser (Apple).
4. Write the answer back: `status`, `headers`, one `Set-Cookie` per entry of `cookies`, and the JSON `body` if there is one.
5. Expose an auth middleware/guard built on `extractAccessToken(headers, cookieName)` and `core.verifyToken()` (401), and a role check (403). Use the same cookie name as the handler: `options.cookieName ?? config.session.cookieName ?? DEFAULT_COOKIE_NAME`.

`packages/express/src/router.ts` is the shortest reference.

In cookie mode the handler sets `${cookieName}` (httpOnly JWT), `${cookieName}_refresh` (httpOnly refresh) and, when `session.csrf: true`, `${cookieName}_csrf` (readable by JS).
