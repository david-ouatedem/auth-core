import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scaffold } from '../scaffold.js'

const root = path.resolve(__dirname, '../../../..')
const read = (...parts: string[]) => fs.readFile(path.join(...parts), 'utf-8')

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'authcore-cli-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})

const create = (template: string, name = 'my-app') => scaffold({ name, template, packageManager: 'pnpm' })

async function listFiles(target: string): Promise<string[]> {
  return (await fs.readdir(target, { recursive: true })).map(String)
}

describe.each(['api-only', 'monorepo', 'frontend-only'])('%s template', (template) => {
  it('depends on the released version of every AuthCore package', async () => {
    await create(template)
    const { version } = JSON.parse(await read(root, 'packages/create-authcore-app/package.json')) as { version: string }
    const manifests = (await listFiles(path.join(dir, 'my-app'))).filter((f) => f.endsWith('package.json'))
    const authcore = (await Promise.all(manifests.map((f) => read(dir, 'my-app', f)))).join().match(/"@authcore[^,\n]+/g)!
    expect(authcore.length).toBeGreaterThan(0)
    for (const dependency of authcore) expect(dependency).toContain(`"^${version}"`)
  })

  it('leaves no template placeholders and ignores .env', async () => {
    await create(template)
    const files = await listFiles(path.join(dir, 'my-app'))
    expect(files.filter((f) => f.includes('_gitignore'))).toEqual([])
    expect(await read(dir, 'my-app/.gitignore')).toMatch(/^\.env$/m)
  })
})

describe('backends', () => {
  const backends = [['api-only', 'backend'], ['monorepo', 'server']] as const

  it.each(backends)('%s gets its own random secret, only in .env', async (template, folder) => {
    await create(template, 'one')
    await create(template, 'two')
    const secretOf = async (name: string, file: string) =>
      /AUTH_SECRET="(.*)"/.exec(await read(dir, name, folder, file))![1]!
    expect(await secretOf('one', '.env')).toMatch(/^[0-9a-f]{64}$/)
    expect(await secretOf('one', '.env')).not.toBe(await secretOf('two', '.env'))
    expect(await secretOf('one', '.env.example')).toBe('')
  })

  it.each(backends)('%s ships the current Prisma schema', async (template, folder) => {
    const canonical = await read(root, 'packages/prisma-adapter/prisma/schema.prisma')
    await create(template)
    expect(await read(dir, 'my-app', folder, 'prisma/schema.prisma')).toBe(
      canonical.slice(canonical.indexOf('generator client')),
    )
  })
})

it('refuses to overwrite an existing directory', async () => {
  await fs.mkdir(path.join(dir, 'my-app'))
  await expect(create('api-only')).rejects.toThrow('already exists')
})
