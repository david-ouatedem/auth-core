// Installs the packed tarballs in an empty project, the way users get them from npm, and checks
// that every entry point loads and type-checks from both ESM and CommonJS.
// Usage: pnpm build && node scripts/smoke.mjs
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '..')
const dir = mkdtempSync(path.join(tmpdir(), 'authcore-smoke-'))

// Mistakes that only show up when publishing.
// A hard-coded version stops matching the lockfile as soon as a release bumps it, which breaks publishing.
for (const name of readdirSync(path.join(root, 'packages'))) {
  const { dependencies, devDependencies, repository } = JSON.parse(readFileSync(path.join(root, 'packages', name, 'package.json'), 'utf8'))
  // npm refuses packages with provenance whose repository does not match the one that built them.
  if (repository?.url !== 'https://github.com/david-ouatedem/auth-core') {
    throw new Error(`packages/${name}: missing or wrong "repository.url"`)
  }
  for (const [dependency, range] of Object.entries({ ...dependencies, ...devDependencies })) {
    if (dependency.startsWith('@authcore/') && !range.startsWith('workspace:')) {
      throw new Error(`packages/${name}: ${dependency} must use the workspace: protocol, not ${range}`)
    }
  }
}

const run = (command, args, cwd = dir) => execFileSync(command, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] })

try {
  run('pnpm', ['-r', '--filter', './packages/*', 'pack', '--pack-destination', dir], root)
  const tarballs = readdirSync(dir).filter((file) => file.endsWith('.tgz'))

  for (const tarball of tarballs) {
    const files = run('tar', ['-tzf', tarball]).toString().split('\n')
    const stray = files.filter((file) => /__tests?__|\.env$|\/src\/.*\.test\./.test(file))
    if (stray.length > 0) throw new Error(`${tarball} contains files that must not be published:\n${stray.join('\n')}`)
    if (!files.some((file) => /LICENSE/i.test(file))) throw new Error(`${tarball} has no LICENSE`)
  }

  const server = ['core', 'types', 'prisma-adapter', 'drizzle-adapter/pg', 'drizzle-adapter/sqlite', 'resend-adapter', 'nodemailer-adapter', 'express', 'fastify', 'nestjs']
  const esmOnly = ['core-web', 'react', 'nextjs', 'nextjs/client', 'nextjs/middleware']
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'smoke', private: true }))
  const own = (name) => JSON.parse(readFileSync(path.join(root, 'packages', name, 'package.json'), 'utf8'))
  const ranges = Object.assign({}, ...readdirSync(path.join(root, 'packages')).map((name) => own(name).peerDependencies ?? {}))
  // Recent majors no longer run on Node 18: use the oldest supported ones there, which tests both ends.
  const oldest = Number(process.versions.node.split('.')[0]) < 20
  const pick = (range) => (range.includes('||') ? range.split(' || ').at(oldest ? 0 : -1) : range)
  const peers = Object.entries(ranges).map(([name, range]) => `${name}@${pick(range)}`)
  const nest = pick(ranges['@nestjs/core'])
  run('npm', [
    'install', '--no-audit', '--no-fund', '--ignore-scripts',
    ...tarballs.map((file) => `./${file}`),
    ...peers,
    'typescript@5', '@types/node@20', `@types/express@${oldest ? 4 : 5}`, `@types/react@${oldest ? 18 : 19}`, `@nestjs/platform-express@${nest}`, `react-dom@${pick(ranges.react)}`, '@types/nodemailer',
  ])

  const names = (list) => list.map((entry) => `@authcore/${entry}`)
  const load = (list, how) => list.map((name) => `if (Object.keys(${how(name)}).length === 0) throw new Error('${name} exports nothing')`).join('\n')
  const values = names(server).filter((name) => name !== '@authcore/types')
  writeFileSync(path.join(dir, 'load.cjs'), `require('reflect-metadata')\n${load(values, (n) => `require('${n}')`)}`)
  // Next.js entry points can only be resolved by Next's own bundler.
  writeFileSync(path.join(dir, 'load.mjs'), `import 'reflect-metadata'\n${load([...values, '@authcore/core-web', '@authcore/react'], (n) => `(await import('${n}'))`)}`)
  run('node', ['load.cjs'])
  run('node', ['load.mjs'])

  const imports = (list) => list.map((name, i) => `import * as m${i} from '${name}'\nvoid m${i}`).join('\n')
  writeFileSync(path.join(dir, 'types.cts'), imports(names(server)))
  writeFileSync(path.join(dir, 'types.mts'), imports(names([...server, ...esmOnly])))
  const tsc = ['node_modules/typescript/bin/tsc', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022', '--jsx', 'react-jsx']
  run('node', [...tsc, '--module', 'nodenext', 'types.cts', 'types.mts'])
  run('node', [...tsc, '--module', 'commonjs', '--moduleResolution', 'node10', 'types.cts'])
  run('node', [...tsc, '--module', 'esnext', '--moduleResolution', 'bundler', 'types.mts'])
  console.log(`Smoke test passed for ${tarballs.length} packages`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
