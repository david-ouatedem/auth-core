// Compile-time check, run by `pnpm lint`: a real generated client must be accepted without a cast.
import { PrismaClient } from '@prisma/client'
import { prismaAdapter } from '../index.js'

prismaAdapter(new PrismaClient())
