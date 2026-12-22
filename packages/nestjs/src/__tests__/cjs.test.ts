import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const packagesDir = fileURLToPath(new URL('../../../', import.meta.url))

const entryPoints = readdirSync(packagesDir)
  .filter((dir) => existsSync(path.join(packagesDir, dir, 'tsconfig.cjs.json')))
  .flatMap((dir) => {
    const cwd = path.join(packagesDir, dir)
    const pkg = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'))
    return Object.keys(pkg.exports).map((subpath) => ({
      id: path.posix.join(pkg.name, subpath),
      cwd,
    }))
  })

// Plain `node` rather than vitest's loader, so the published exports map is what gets resolved.
function runCjs(cwd: string, code: string) {
  return JSON.parse(execFileSync(process.execPath, ['--input-type=commonjs', '-e', code], { cwd, encoding: 'utf8' }))
}

describe('CommonJS consumers', () => {
  it('covers every server package', () => {
    expect(entryPoints.map((e) => e.id)).toEqual(
      expect.arrayContaining([
        '@authcore/types',
        '@authcore/core',
        '@authcore/nestjs',
        '@authcore/express',
        '@authcore/fastify',
        '@authcore/prisma-adapter',
        '@authcore/drizzle-adapter',
        '@authcore/drizzle-adapter/pg',
        '@authcore/drizzle-adapter/sqlite',
        '@authcore/resend-adapter',
        '@authcore/nodemailer-adapter',
      ]),
    )
  })

  it.each(entryPoints)('$id loads the CommonJS build with the same exports as ESM', ({ id, cwd }) => {
    const result = runCjs(
      cwd,
      `const file = require.resolve('${id}')
       const cjs = Object.keys(require('${id}')).sort()
       import('${id}').then((esm) => console.log(JSON.stringify({ file, cjs, esm: Object.keys(esm).sort() })))`,
    )
    expect(result.file.split(path.sep).join('/')).toContain('/dist/cjs/')
    expect(result.cjs).toEqual(result.esm)
  })

  it('boots a NestJS app from CommonJS', () => {
    const result = runCjs(
      path.join(packagesDir, 'nestjs'),
      `require('reflect-metadata')
       const { NestFactory } = require('@nestjs/core')
       const { AuthModule, AuthGuard, AuthController } = require('@authcore/nestjs')
       const module = AuthModule.register({ db: {}, session: { strategy: 'jwt', secret: 'x'.repeat(32) } })
       NestFactory.createApplicationContext(module, { logger: false, abortOnError: false }).then(async (app) => {
         console.log(JSON.stringify({ guard: !!app.get(AuthGuard), controller: !!app.get(AuthController) }))
         await app.close()
       })`,
    )
    expect(result).toEqual({ guard: true, controller: true })
  })
})
