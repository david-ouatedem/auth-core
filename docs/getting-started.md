# Getting Started

## Prerequisites

- Node.js 18+
- PostgreSQL (or Docker)
- pnpm (recommended)

## Install

```bash
# Core + database adapter
pnpm add @authcore/core @authcore/prisma-adapter

# Pick your framework integration
pnpm add @authcore/express   # or @authcore/fastify or @authcore/nestjs

# Optional: email adapter for verification & password reset
pnpm add @authcore/resend-adapter   # or @authcore/nodemailer-adapter

# Optional: React SDK
pnpm add @authcore/react
```

## Quick Start (Express)

```ts
import express from 'express'
import { PrismaClient } from '@prisma/client'
import { prismaAdapter } from '@authcore/prisma-adapter'
import { createAuth } from '@authcore/express'

const prisma = new PrismaClient()
const app = express()
app.use(express.json())

const auth = createAuth({
  db: prismaAdapter(prisma),
  session: {
    strategy: 'jwt',
    secret: process.env.AUTH_SECRET!,
  },
})

// Mount all auth routes: /register, /login, /logout, /me, etc.
app.use('/auth', auth.router())

// Protect your own routes
app.get('/dashboard', auth.middleware(), (req, res) => {
  res.json({ user: req.user })
})

app.listen(3000)
```

## Quick Start (Fastify)

```ts
import Fastify from 'fastify'
import { PrismaClient } from '@prisma/client'
import { prismaAdapter } from '@authcore/prisma-adapter'
import { createAuth } from '@authcore/fastify'

const prisma = new PrismaClient()
const app = Fastify()

const auth = createAuth({
  db: prismaAdapter(prisma),
  session: {
    strategy: 'jwt',
    secret: process.env.AUTH_SECRET!,
  },
})

await app.register(auth.plugin(), { prefix: '/auth' })

app.get('/dashboard', {
  preHandler: [auth.authRequired()],
}, async (request) => {
  return { user: request.user }
})

await app.listen({ port: 3000 })
```

## Database Setup

AuthCore uses Prisma by default. Set up your schema:

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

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

Then push to your database:

```bash
npx prisma db push
```

## Environment Variables

```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/authcore"
AUTH_SECRET="your-secret-at-least-32-characters-long"
```

## Next Steps

- [Configuration Reference](/configuration) — all options
- [Adapters](/adapters/prisma) — database and email adapters
- [Integrations](/integrations/express) — Express, Fastify, NestJS, React
- [Examples](/examples/api-only) — full working apps
