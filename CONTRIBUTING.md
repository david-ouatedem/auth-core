# Contributing to AuthCore

Thanks for your interest in contributing to AuthCore! This guide will help you get started.

## Getting Started

### Prerequisites

- Node.js >= 18
- pnpm >= 10
- Docker (for integration tests)

### Fork the repository

1. Go to [github.com/david-ouatedem/auth-core](https://github.com/david-ouatedem/auth-core)
2. Click the **Fork** button in the top right
3. Clone your fork and set up the upstream remote:

```bash
git clone https://github.com/<your-username>/auth-core.git
cd auth-core
git remote add upstream https://github.com/david-ouatedem/auth-core.git

# Install dependencies
pnpm install

# Copy environment file
cp .env.example .env

# Start Postgres for integration tests
docker compose up -d

# Push the Prisma schema to the test database
DATABASE_URL="postgresql://authcore:authcore_secret@localhost:5433/authcore_test" \
  pnpm --filter @authcore/prisma-adapter exec prisma db push

# Build all packages (types → core-web → everything else)
pnpm build

# Run all tests
pnpm test
```

## Project Structure

This is a pnpm monorepo. Packages are in `packages/` and build in dependency order:

```
@authcore/types             (standalone — shared type definitions)
@authcore/core              (depends on types)
@authcore/core-web          (depends on types — framework-agnostic web auth service)
@authcore/prisma-adapter    (depends on core)
@authcore/drizzle-adapter   (depends on core)
@authcore/resend-adapter    (standalone)
@authcore/nodemailer-adapter(standalone)
@authcore/express           (depends on core)
@authcore/fastify           (depends on core)
@authcore/nestjs            (depends on core)
@authcore/nextjs            (depends on core)
@authcore/react             (depends on core-web, types)
create-authcore-app         (standalone)
```

## Development Workflow

### Branching

- `main` is the release branch. Do not push directly.
- `develop` is the integration branch. Feature branches merge here first.
- Name feature branches descriptively: `feat/add-drizzle-adapter`, `fix/token-expiry-check`.

### Running Tests

```bash
# All tests (unit + integration)
pnpm test

# Single package
pnpm --filter @authcore/core test

# Watch mode
pnpm test:watch
```

Integration tests require a running Postgres instance on port 5433. Start it with `docker compose up -d`.

### Building

```bash
# Build all packages in dependency order
pnpm build

# Build a single package
pnpm --filter @authcore/express build

# Type check without emitting
pnpm lint
```

## Making Changes

### 1. Pick an issue

Check the [issues](https://github.com/david-ouatedem/auth-core/issues) page. Look for issues labeled `good first issue` if you're new to the project.

### 2. Create a branch

```bash
# 1. Fork the repo on GitHub (https://github.com/david-ouatedem/auth-core)

# 2. Clone your fork
git clone https://github.com/your-username/auth-core.git
cd auth-core

# 3. Add the original repo as upstream
git remote add upstream https://github.com/david-ouatedem/auth-core.git

# 4. Create a branch for your feature
git checkout -b feat/your-feature
```

### 3. Write code

Follow the patterns already in the codebase:

- **TypeScript strict mode** everywhere
- **Zod** for input validation at system boundaries
- **No `any` types** unless absolutely necessary
- Keep `@authcore/core` free of framework dependencies
- Export types from `index.ts` in each package

### 4. Write tests

- Unit tests go next to the source: `src/__tests__/thing.test.ts`
- Integration tests that need a database use the `describeIf(DATABASE_URL)` pattern to skip gracefully
- Aim for meaningful coverage of new functionality

### 5. Add a changeset

If your PR changes anything users will notice — a feature, a fix, an API change, a docs link in a package README — record it as a changeset:

```bash
pnpm changeset
```

Pick the affected packages, the bump type (`patch` / `minor` / `major`), and write a short user-facing description. A `.changeset/<slug>.md` file is written. **Commit it with the rest of your PR.**

Skip the changeset only for changes invisible to users (CI tweaks, internal refactors with no API impact, formatting). The release workflow won't ship anything without a changeset, so don't be shy.

### 6. Submit a pull request

- Target the `develop` branch of the original repo
- Fill in the PR template
- Keep PRs focused. One feature or fix per PR.
- Make sure `pnpm build` and `pnpm test` pass locally before pushing
- Push to your fork: `git push -u origin feat/your-feature`
- Open a Pull Request from your branch on GitHub

### How releases work

Maintainers don't publish manually. The pipeline is:

1. PRs merge into `main` carrying their changesets.
2. The `Release` workflow notices pending changesets and opens a **"chore: version packages"** PR that bumps versions and writes CHANGELOG entries.
3. Merging that PR triggers `pnpm changeset publish`, which pushes the new versions to npm and creates a GitHub Release.

That's it. No tags by hand, no `npm publish` invocations.

#### One-time maintainer setup

To make the release workflow publish to npm:

1. Generate an npm **Automation** token at <https://www.npmjs.com/settings/~/tokens> (the Automation type, not the default — Automation tokens bypass 2FA which is what CI needs).
2. Add it as a repository secret named `NPM_TOKEN` (Repo → Settings → Secrets and variables → Actions → New repository secret).
3. Make sure each publishable package's `package.json` has `"publishConfig": { "access": "public" }` (already set for AuthCore packages).

The workflow uses GitHub OIDC for [npm provenance](https://docs.npmjs.com/generating-provenance-statements), which gives every published artifact a verifiable link back to the exact source commit and workflow run. No extra setup required — `id-token: write` is already granted in `release.yml`.

## Adding a New Database Adapter

Create a new package in `packages/` and implement the `DatabaseAdapter` interface from `@authcore/types`:

```ts
import type { DatabaseAdapter } from '@authcore/types'

export function myAdapter(client: MyClient): DatabaseAdapter {
  return {
    findUserByEmail: async (email) => { ... },
    findUserById: async (id) => { ... },
    createUser: async (data) => { ... },
    updateUser: async (id, data) => { ... },
    createToken: async (data) => { ... },
    findToken: async (token, type) => { ... },
    deleteToken: async (id) => { ... }, // atomic; true only if this call removed the row
    deleteExpiredTokens: async () => { ... },
    deleteTokensByUserAndType: async (userId, type) => { ... },
    findOAuthAccount: async (provider, providerAccountId) => { ... },
    createOAuthAccount: async (data) => { ... },
    updateOAuthAccount: async (id, data) => { ... },
    deleteOAuthAccountsByUser: async (userId) => { ... },
  }
}
```

See `packages/prisma-adapter` for a reference implementation.

## Adding a New Email Adapter

Implement the `EmailAdapter` interface from `@authcore/types`:

```ts
import type { EmailAdapter } from '@authcore/types'

export function myEmailAdapter(config: MyConfig): EmailAdapter {
  return {
    send: async ({ from, to, subject, html, text }) => { ... },
  }
}
```

See `packages/resend-adapter` or `packages/nodemailer-adapter` for reference.

## Adding a New Framework Adapter

All HTTP behaviour (routes, cookies, CSRF, redirects, error codes) lives in `createHttpHandler` from `@authcore/core`, so an adapter only translates requests and responses:

1. Accept an `AuthCoreConfig` and create a core instance with `createAuth(config)`.
2. Create one handler with `createHttpHandler(core, options)`, where `options` is `AuthHttpOptions`.
3. For each entry of `AUTH_ROUTES`, mount `handler.paths[name]` with its `method` and call `handler.handle(name, { method, headers, body, query, provider, mountPath })`. Also mount `POST` on the `oauthCallback` path, with a form body parser (Apple).
4. Write the answer back: `status`, `headers`, one `Set-Cookie` per entry of `cookies`, and the JSON `body` if there is one.
5. Expose an auth middleware/guard built on `extractAccessToken(headers, cookieName)` and `core.verifyToken()` (401), and a role check (403). Use the same cookie name as the handler: `options.cookieName ?? config.session.cookieName ?? DEFAULT_COOKIE_NAME`.

`packages/express/src/router.ts` is the shortest reference.

## Security

If you discover a security vulnerability, **do not open a public issue**. Instead, see [SECURITY.md](SECURITY.md) for responsible disclosure instructions.

When contributing code, keep these rules in mind:

- Passwords are hashed with bcrypt (12+ rounds), never stored or logged in plain text
- Tokens are random, SHA-256 hashed before storage, compared with `crypto.timingSafeEqual`
- Password reset always returns 200 (prevents email enumeration)
- All user input is validated with Zod before processing

## Code Style

- No semicolons (the project uses a no-semicolons style)
- Single quotes for strings
- 2-space indentation
- Prefer `const` over `let`, avoid `var`
- Use descriptive variable names

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
