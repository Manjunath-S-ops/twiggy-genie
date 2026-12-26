import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// The default build check stays isolated even if a developer has a production URL.
export async function verifyBuild(cwd, databaseUrl = '') {
  let server, base, token
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: '0',
    HOST: '127.0.0.1',
    DB_PATH: ':memory:',
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: '',
    REQUIRE_POSTGRES: String(Boolean(databaseUrl)),
    AI_PROVIDER: 'local',
    GROQ_API_KEY: '',
    GENIE_KEY: '',
    GENIE_MODEL: ''
  }
  async function start() {
    server = spawn(process.execPath, ['src/main.js'], {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'inherit']
    })
    const signal = AbortSignal.timeout(30000)
    const [message] = await Promise.race([
      once(server.stdout, 'data', { signal }),
      once(server, 'exit', { signal }).then(() => {
        throw Error('Server failed to start. Check database connectivity and schema 001.')
      })
    ])
    const port = String(message).match(/localhost:(\d+)/)?.[1]
    if (!port) throw Error('Production server did not report a port.')
    base = 'http://127.0.0.1:' + port
  }
  async function stop() {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit', { signal: AbortSignal.timeout(10000) })
      server.kill()
      await exited
    }
  }
  async function api(path, method = 'GET', body) {
    const response = await fetch(base + '/api/' + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: 'Bearer ' + token })
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30000)
    })
    assert(response.ok, path + ' returned HTTP ' + response.status)
    return response.json()
  }
  try {
    await start()
    execFileSync(process.execPath, ['scripts/smoke.js', base, '--checkout'], {
      windowsHide: true,
      stdio: 'inherit',
      timeout: databaseUrl ? 420000 : 90000,
      env: { ...env, DATABASE_URL: '' }
    })
    if (!databaseUrl) return
    const { postgresPool } = await import('../src/database.js')
    const profile = { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 1800 }
    token = (await api('eval/token', 'POST', profile)).token
    assert(token)
    const cart = await api('cart', 'POST', { dish_id: 'D0001', quantity: 2 })
    assert(cart.total > 0)
    await stop()
    const pool = postgresPool(databaseUrl)
    try {
      const result = await pool.query(
        'SELECT l.qty FROM twiggy.sessions s JOIN twiggy.lines l ON l.owner=s.owner WHERE s.digest=$1 AND l.dish=$2',
        [createHash('sha256').update(token).digest('hex'), 'D0001']
      )
      assert.deepEqual(result.rows, [{ qty: 2 }])
      console.log('PostgreSQL confirmed the session and two cart items with the server stopped.')
    } finally {
      await pool.end()
    }
    await start()
    assert.deepEqual(await api('cart'), cart)
    await api('cart', 'DELETE')
    await api('logout', 'POST')
    console.log('Restart passed. The same bearer token restored the exact cart from PostgreSQL.')
  } finally {
    await stop()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL?.trim()
  if (!url || !process.argv[2])
    throw Error('Set DATABASE_URL and pass the directory printed by npm run build.')
  const { postgresOptions } = await import('../src/database.js')
  const { host } = postgresOptions(url)
  const neon = host.endsWith('.neon.tech') || host.endsWith('.neon.build')
  if (!neon && !['127.0.0.1', 'localhost', '::1'].includes(host))
    throw Error('Use a Neon or local PostgreSQL endpoint for verification.')
  console.log(
    'Checking',
    neon ? 'Neon PostgreSQL' : 'local PostgreSQL',
    'with SQLite fallback disabled.'
  )
  try {
    await verifyBuild(resolve(process.argv[2]), url)
  } catch (error) {
    console.error('PostgreSQL verification failed.', error.code || error.name)
    process.exitCode = 1
  }
}
