# @authcore/drizzle-adapter

## 1.0.0

### Major Changes

- 8172d6e: AuthCore 1.0.

  **Security.** This release fixes weaknesses in two-factor authentication, magic links, OAuth account linking, invitations and password reset that affect every 0.x version. Upgrade, then follow the checklist of the [migration guide](https://david-ouatedem.github.io/auth-core/migration/0.x-to-1.0), which lists every breaking change.

  **Same behaviour everywhere.** Express, Fastify, NestJS and Next.js now share one HTTP implementation (`createHttpHandler` in `@authcore/core`), with the same routes, cookies, redirects and error codes. `cookie-parser` and `@fastify/cookie` are no longer needed.

  **New**

  - `emailVerification` sends the verification email on registration, and `POST /resend-verification` sends another one
  - `pages` option to choose where email links go
  - `callbacks.onEmailVerified`, `callbacks.onInvite` and `rbac.canInvite`
  - The browser SDK renews expired sessions by itself, once for all concurrent requests and tabs
  - Support for Express 5, NestJS 12, Next.js 16, Drizzle up to 0.45, Nodemailer up to 11 and Resend 6
  - `prismaAdapter` accepts a Prisma 5 or 6 client without a cast
  - `create-authcore-app` generates a random secret and installs matching package versions

### Minor Changes

- 3c4e17a: Server packages now ship a CommonJS build alongside ESM, so they can be used from CommonJS projects such as a default NestJS app. Previously `require()` failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`.

### Patch Changes

- 6852615: Docs and discoverability: sharper npm descriptions, keywords, homepage and bugs links on every package; new package READMEs/landing text for `@authcore/core`; ship an `AGENTS.md` with canonical usage and guardrails in core, express, fastify, nestjs, nextjs and react, and in every `create-authcore-app` template. No runtime changes.
- Updated dependencies [6852615]
- Updated dependencies [3c4e17a]
- Updated dependencies [8172d6e]
  - @authcore/core@1.0.0
  - @authcore/types@1.0.0

## 0.12.0

### Minor Changes

- 6b7cc5f: Add **`@authcore/drizzle-adapter`** — Drizzle ORM database adapter. Postgres + SQLite, with the same `DatabaseAdapter` contract as `@authcore/prisma-adapter`.

  ```ts
  // Postgres
  import { drizzle } from "drizzle-orm/node-postgres";
  import { drizzleAdapter } from "@authcore/drizzle-adapter/pg";

  const auth = createAuth({
    db: drizzleAdapter(drizzle(pool)),
    // …
  });
  ```

  ```ts
  // SQLite
  import { drizzle } from "drizzle-orm/better-sqlite3";
  import { drizzleAdapter } from "@authcore/drizzle-adapter/sqlite";

  const auth = createAuth({
    db: drizzleAdapter(drizzle(sqlite)),
    // …
  });
  ```

  Two subpath entries (`/pg`, `/sqlite`) export pre-built table definitions you re-export from your own `db/schema.ts` so `drizzle-kit generate` picks them up. Users can also redefine the tables locally to add extra columns and pass the bundle to `drizzleAdapter(db, schema)`.

  Peer dep: `drizzle-orm` `>=0.30.0 <0.40.0`. The dialect driver (`pg` or `better-sqlite3`) is your own dep — install whichever one you need.

  A side-by-side adapter comparison and schema-extension guide live at `docs/adapters/drizzle.md`.

### Patch Changes

- Updated dependencies [4e9f453]
- Updated dependencies [7dc6db9]
- Updated dependencies [6b7cc5f]
- Updated dependencies [b860a7d]
- Updated dependencies [e6e1197]
- Updated dependencies [227b32b]
- Updated dependencies [347461a]
- Updated dependencies [1b5dec2]
  - @authcore/types@0.12.0
  - @authcore/core@0.12.0
