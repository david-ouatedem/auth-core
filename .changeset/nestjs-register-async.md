---
"@authcore/nestjs": minor
---

Add `AuthModule.registerAsync({ imports, inject, useFactory })`, so NestJS providers such as a `PrismaService` or `ConfigService` can be injected into the auth config.
