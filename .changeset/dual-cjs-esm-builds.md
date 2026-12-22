---
"@authcore/types": minor
"@authcore/core": minor
"@authcore/prisma-adapter": minor
"@authcore/drizzle-adapter": minor
"@authcore/resend-adapter": minor
"@authcore/nodemailer-adapter": minor
"@authcore/express": minor
"@authcore/fastify": minor
"@authcore/nestjs": minor
---

Server packages now ship a CommonJS build alongside ESM, so they can be used from CommonJS projects such as a default NestJS app. Previously `require()` failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
