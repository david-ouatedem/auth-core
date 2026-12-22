// Rewrites the dev dependencies to the newest major that each peer range allows, so the test
// suite can run against it. CI only: do not commit the result.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'

const LATEST = {
  express: '^5.0.0',
  '@types/express': '^5.0.0',
  'drizzle-orm': '^0.45.0',
  prisma: '^6.0.0',
  '@prisma/client': '^6.0.0',
  nodemailer: '^11.0.0',
  resend: '^6.0.0',
  next: '^16.0.0',
  '@nestjs/common': '^12.0.0',
  '@nestjs/core': '^12.0.0',
  '@nestjs/testing': '^12.0.0',
  '@nestjs/platform-express': '^12.0.0',
}

for (const name of readdirSync('packages')) {
  const file = `packages/${name}/package.json`
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  for (const [dependency, version] of Object.entries(LATEST)) {
    if (manifest.devDependencies?.[dependency]) manifest.devDependencies[dependency] = version
  }
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`)
}
