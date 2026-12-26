import { cpSync, mkdirSync, mkdtempSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { verifyBuild } from './verify-build.js'

// Build the same application tree as the Docker runtime stage, including
// production-only dependencies. Never copy user databases or raw merchant data.
const root = resolve(import.meta.dirname, '..')
const node = process.execPath
const opts = { cwd: root, windowsHide: true, stdio: 'inherit' }
execFileSync(node, ['scripts/seed.js'], opts)
mkdirSync(join(root, '.runtime'), { recursive: true })
const dest = mkdtempSync(join(root, '.runtime', 'production-'))
for (const name of [
  'package.json',
  'package-lock.json',
  'src',
  'public',
  'scripts/migrate.js',
  '.seed/catalogue.json'
])
  cpSync(join(root, name), join(dest, name), { recursive: true })
execFileSync(
  node,
  [
    process.env.npm_execpath,
    'ci',
    '--omit=dev',
    '--ignore-scripts',
    '--prefer-offline',
    '--no-audit',
    '--no-fund'
  ],
  { ...opts, cwd: dest }
)
console.log('Production application built in', dest)

if (process.argv.includes('--verify')) await verifyBuild(dest)
