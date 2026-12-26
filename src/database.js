import { readFileSync } from 'node:fs'
import pg from 'pg'
import { lookup } from 'node:dns'
import { isIPv4, Socket } from 'node:net'
import { Problem } from './catalogue.js'

const schema = (name) => readFileSync(new URL(name, import.meta.url), 'utf8')

// Opt-in for development networks that refuse Neon DNS queries. Only this
// socket uses the fallback. pg still uses the original host for TLS and SNI.
class NeonSocket extends Socket {
  connect(port, host) {
    return super.connect({ port, host, family: 4, lookup: neonLookup })
  }
}

function neonLookup(host, options, done) {
  lookup(host, options, async (error, address, family) => {
    if (!['ENOTFOUND', 'EAI_AGAIN', 'EREFUSED'].includes(error?.code))
      return done(error, address, family)
    let ip
    try {
      const response = await fetch(
        'https://dns.google/resolve?type=A&name=' + encodeURIComponent(host),
        {
          redirect: 'error',
          signal: AbortSignal.timeout(5000)
        }
      )
      if (response.ok)
        ip = (await response.json()).Answer?.find((r) => r.type === 1 && isIPv4(r.data))?.data
    } catch {
      // Preserve the original resolver error.
    }
    if (ip) done(null, ip, 4)
    else done(error)
  })
}

// Only an explicitly selected loopback server may use plaintext. Do not
// pass URL sslmode overrides to pg alongside a certificate-verifying config.
export function postgresOptions(url) {
  if (!url) throw Error('A PostgreSQL connection URL is required.')
  let u
  try {
    u = new URL(url)
  } catch {
    throw Error('Invalid PostgreSQL connection URL.')
  }
  if (
    !['postgresql:', 'postgres:'].includes(u.protocol) ||
    !u.hostname ||
    !u.username ||
    !u.pathname.slice(1)
  )
    throw Error('Incomplete PostgreSQL connection URL.')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  const insecure = u.searchParams.get('sslmode') === 'disable'
  if (insecure && !local) throw Error('Remote PostgreSQL requires TLS.')
  const options = {
    host: u.hostname.replace(/^\[|\]$/g, ''),
    port: Number(u.port || 5432),
    database: decodeURIComponent(u.pathname.slice(1)),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    ssl: insecure ? false : { rejectUnauthorized: true },
    enableChannelBinding: !insecure,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
    max: 8,
    application_name: 'twiggy-genie'
  }
  return options
}
export function postgresPool(url) {
  const options = postgresOptions(url)
  if (process.env.NEON_DNS_FALLBACK === 'true' && options.host.endsWith('.neon.tech')) {
    options.stream = () => new NeonSocket()
    options.connectionTimeoutMillis = 20000
  }
  const pool = new pg.Pool(options)
  pool.on('error', () => console.error('PostgreSQL connection lost.'))
  return pool
}
export async function migrate(pool) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT pg_advisory_xact_lock(hashtext('twiggy.schema'))")
    await client.query(schema('postgres.sql'))
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

function pgSession(client) {
  async function query(sql, ...args) {
    // All statements are static. The two drivers differ in parameter syntax.
    let n = 0
    const result = await client.query(
      sql.replace(/\?/g, () => '$' + ++n),
      args
    )
    for (const row of result.rows) {
      // pg returns BIGINT timestamps as strings. Milliseconds fit in a JS integer.
      for (const k of ['placed', 'cancelled', 'expires']) if (row[k] != null) row[k] = Number(row[k])
    }
    return result.rows
  }
  return {
    get: async (...args) => (await query(...args))[0],
    all: query,
    run: query,
    lock: async (id) => query('SELECT id FROM users WHERE id=? FOR UPDATE', id)
  }
}

function postgres(url) {
  const pool = postgresPool(url)
  async function use(write, owner, work) {
    const client = await pool.connect()
    let discard = false
    try {
      await client.query(
        (write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY') +
          "; SET LOCAL search_path TO pg_catalog, twiggy; SET LOCAL statement_timeout TO '10s'; SET LOCAL lock_timeout TO '5s'"
      )
      const session = pgSession(client)
      if (owner) await session.lock(owner)
      const result = await work(session)
      await client.query('COMMIT')
      return result
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch {
        discard = true
      }
      if (error.code === '23505' && error.constraint === 'users_email_key')
        throw new Problem('ACCOUNT_EXISTS', 'Email already registered.', 409)
      throw error
    } finally {
      client.release(discard)
    }
  }
  return {
    kind: 'postgres',
    use,
    // Bearer authentication is one statement on every HTTP and MCP request.
    // Avoid two extra network round trips for BEGIN and COMMIT on this read.
    async sessionOwner(digest, now) {
      const result = await pool.query(
        'SELECT owner FROM twiggy.sessions WHERE digest=$1 AND expires>$2',
        [digest, now]
      )
      return result.rows[0]?.owner
    },
    ready: async () => {
      const result = await pool.query("SELECT version FROM twiggy.migrations WHERE version='001'")
      if (result.rowCount !== 1) throw Error('Migration required')
    },
    close: () => pool.end()
  }
}

export function openDatabase(file, url) {
  if (url) return postgres(url)
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000')
  db.exec(schema('sqlite.sql'))
  const session = {
    get: (sql, ...args) => db.prepare(sql).get(...args),
    all: (sql, ...args) => db.prepare(sql).all(...args),
    run: (sql, ...args) => db.prepare(sql).run(...args),
    lock: () => {} // BEGIN IMMEDIATE already owns the SQLite write lock.
  }
  // A single SQLite connection must not interleave another request while a
  // shared async commerce handler is waiting between statements.
  let tail = Promise.resolve()
  function use(write, owner, work) {
    const job = tail.then(async () => {
      db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
      try {
        const result = await work(session)
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
    tail = job.catch(() => {})
    return job
  }
  return {
    kind: 'sqlite',
    use,
    ready: async () => db.prepare('SELECT 1').get(),
    close: () => tail.then(() => db.close())
  }
}
