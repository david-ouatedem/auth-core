---
"@authcore/core-web": major
"@authcore/core": major
"create-authcore-app": major
"@authcore/drizzle-adapter": major
"@authcore/express": major
"@authcore/fastify": major
"@authcore/nestjs": major
"@authcore/nextjs": major
"@authcore/nodemailer-adapter": major
"@authcore/prisma-adapter": major
"@authcore/react": major
"@authcore/resend-adapter": major
"@authcore/types": major
---

AuthCore 1.0.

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
