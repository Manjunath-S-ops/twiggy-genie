import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { migrate, postgresPool } from '../src/database.js'

// Explicit columns prevent accidental transfer of unknown fields. Preserve
// line order and order tie-breaks by inserting in original SQLite rowid order.
const tables = {
  users: 'id email salt key profile revision conversation',
  sessions: 'digest owner expires',
  lines: 'owner dish qty',
  cart_limits: 'owner value',
  approvals: 'owner digest revision expires stage snapshot',
  invites: 'owner digest restaurant expires restrictions',
  orders: 'id owner snapshot placed cancelled'
}

export async function importSQLite(pool, file) {
  if (!file || file === ':memory:') throw Error('Specify an existing SQLite file.')
  const db = new DatabaseSync(resolve(file), { readOnly: true })
  let client
  try {
    db.exec('BEGIN')
    if (
      db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      throw Error('SQLite consistency check failed')
    const found = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name)
    )
    client = await pool.connect()
    await client.query('BEGIN')
    await client.query('SET LOCAL search_path TO twiggy, pg_catalog')
    await client.query("SET LOCAL lock_timeout TO '5s'")
    await client.query('LOCK TABLE ' + Object.keys(tables).join(',') + ' IN ACCESS EXCLUSIVE MODE')
    if ((await client.query('SELECT 1 FROM users LIMIT 1')).rowCount)
      throw Error('Destination is not empty')
    const counts = {}
    for (const [table, names] of Object.entries(tables)) {
      if (!found.has(table) && table === 'cart_limits') continue // pre-limits v1 files
      const columns = names.split(' ')
      const sql =
        'INSERT INTO ' +
        table +
        ' (' +
        columns.join(',') +
        ') VALUES (' +
        columns.map((_, i) => '$' + (i + 1)).join(',') +
        ')'
      counts[table] = 0
      for (const row of db
        .prepare('SELECT ' + columns.join(',') + ' FROM ' + table + ' ORDER BY rowid')
        .iterate()) {
        const values = columns.map((k) => (row[k] instanceof Uint8Array ? Buffer.from(row[k]) : row[k]))
        await client.query(sql, values)
        counts[table]++
      }
      const count = await client.query('SELECT count(*) FROM ' + table)
      if (Number(count.rows[0].count) !== counts[table]) throw Error('Row count mismatch')
    }
    await client.query('COMMIT')
    return counts
  } catch (e) {
    if (client) await client.query('ROLLBACK')
    throw e
  } finally {
    client?.release()
    db.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let pool
  try {
    const args = process.argv.slice(2)
    if (args.length && (args.length !== 2 || args[0] !== '--from-sqlite'))
      throw Error('Invalid import arguments')
    // Neon supplies a direct connection for DDL and a pooled URL for requests.
    pool = postgresPool(process.env.DATABASE_URL_UNPOOLED?.trim() || process.env.DATABASE_URL)
    await migrate(pool)
    console.log('Twiggy PostgreSQL schema 001 ready.')
    if (args.length) console.log('Imported rows', await importSQLite(pool, args[1]))
  } catch {
    console.error(
      'Migration failed. Verify DATABASE_URL_UNPOOLED or DATABASE_URL, schema permissions and, for import, the source path and empty destination. No credentials or row data are logged.'
    )
    process.exitCode = 1
  } finally {
    await pool?.end()
  }
}
