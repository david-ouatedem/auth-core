# @authcore/prisma-adapter

> Prisma database adapter for AuthCore.

## Install

```bash
# Prisma 5
npm install @authcore/prisma-adapter @prisma/client
npm install --save-dev prisma

# Prisma 6 (also requires a driver adapter for your database)
npm install @authcore/prisma-adapter @prisma/client @prisma/adapter-pg pg
npm install --save-dev prisma @types/pg
```

## Usage

```ts
import { prismaAdapter } from '@authcore/prisma-adapter'
import { PrismaClient } from '@prisma/client'

// Prisma 5 (default prisma-client-js generator):
const prisma = new PrismaClient()

// Prisma 6 (new prisma-client generator — requires an explicit driver adapter):
import { PrismaPg } from '@prisma/adapter-pg'
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! })
const prisma = new PrismaClient({ adapter })

const db = prismaAdapter(prisma)
```

Pass `db` to your framework adapter:

```ts
import { createAuth } from '@authcore/express'

const auth = createAuth({
  db: prismaAdapter(prisma),
  session: { strategy: 'jwt', secret: process.env.AUTH_SECRET! },
})
```

> **Custom generator output:** If your `schema.prisma` uses a custom `output` path in the `generator`
> block (common in Prisma 6 monorepo setups), the import path changes. For example:
> ```ts
> // schema.prisma: generator client { output = "../generated/prisma" }
> import { PrismaClient } from '../generated/prisma/client'
> ```
> Adjust the import accordingly — the adapter itself is not affected by the output path.

## Prisma Schema

Add these models to your `schema.prisma`:

```prisma
model User {
  id               String         @id @default(uuid())
  email            String         @unique
  passwordHash     String
  emailVerified    Boolean        @default(false)
  role             String         @default("user")
  twoFactorEnabled Boolean        @default(false)
  /// Base32-encoded TOTP secret. NULL means 2FA is not enrolled.
  twoFactorSecret  String?
  createdAt        DateTime       @default(now())
  updatedAt        DateTime       @updatedAt
  tokens           Token[]
  oauthAccounts    OAuthAccount[]
}

model OAuthAccount {
  id                String    @id @default(uuid())
  userId            String
  /// Stable provider id, e.g. "google", "github".
  provider          String
  /// The user's identifier at the provider (Google's `sub`, GitHub's numeric id, etc.).
  providerAccountId String
  accessToken       String
  refreshToken      String?
  expiresAt         DateTime?
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt
  user              User      @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([provider, providerAccountId])
  @@index([userId])
}

model Token {
  id        String    @id @default(uuid())
  userId    String
  type      TokenType
  /// SHA-256 hash of the raw token. Never store the raw token.
  token     String    @unique
  expiresAt DateTime
  createdAt DateTime  @default(now())
  user      User      @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([type, expiresAt])
  @@index([userId, type])
}

enum TokenType {
  EMAIL_VERIFICATION
  PASSWORD_RESET
  SESSION
  INVITATION
  REFRESH
  MAGIC_LINK
  RECOVERY_CODE
}
```


Then run:

```bash
npx prisma db push   # or prisma migrate dev
```

## License

[MIT](https://github.com/david-ouatedem/auth-core/blob/main/LICENSE)
