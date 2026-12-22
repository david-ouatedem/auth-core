import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export interface ScaffoldOptions {
  name: string
  template: string
  packageManager: string
}

export async function scaffold(options: ScaffoldOptions): Promise<void> {
  const { name, template } = options
  const targetDir = path.resolve(process.cwd(), name)
  const templateDir = path.resolve(__dirname, '..', 'templates', template)

  // Check target doesn't exist
  const exists = await fs.access(targetDir).then(() => true).catch(() => false)
  if (exists) {
    throw new Error(`Directory "${name}" already exists`)
  }

  // Recursively copy template to target
  await copyDir(templateDir, targetDir)

  const { version } = JSON.parse(
    await fs.readFile(path.resolve(__dirname, '..', 'package.json'), 'utf-8'),
  ) as { version: string }
  await finalize(targetDir, version)

  await updatePackageName(targetDir, name)
}

/** Turn copied template files into project files. */
async function finalize(dir: string, version: string): Promise<void> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await finalize(file, version)
    } else if (entry.name === '_gitignore') {
      // npm drops `.gitignore` files from published packages.
      await fs.rename(file, path.join(dir, '.gitignore'))
    } else if (entry.name === '.env.example') {
      const example = await fs.readFile(file, 'utf-8')
      const secret = randomBytes(32).toString('hex')
      await fs.writeFile(path.join(dir, '.env'), example.replace('AUTH_SECRET=""', `AUTH_SECRET="${secret}"`))
    } else if (entry.name === 'package.json') {
      // Every AuthCore package is released together with this CLI, under the same version.
      const manifest = await fs.readFile(file, 'utf-8')
      await fs.writeFile(file, manifest.replace(/("@authcore\/[\w-]+": )"latest"/g, `$1"^${version}"`))
    }
  }
}

async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true })
  const entries = await fs.readdir(src, { withFileTypes: true })
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath)
    } else {
      await fs.copyFile(srcPath, destPath)
    }
  }
}

async function updatePackageName(dir: string, name: string): Promise<void> {
  const pkgPath = path.join(dir, 'package.json')
  const exists = await fs.access(pkgPath).then(() => true).catch(() => false)
  if (exists) {
    const raw = await fs.readFile(pkgPath, 'utf-8')
    const pkg = JSON.parse(raw)
    pkg.name = name
    await fs.writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
  }
}
