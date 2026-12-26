import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { postgresOptions, postgresPool, migrate } from '../src/database.js'
import { importSQLite } from '../scripts/migrate.js'
import { harness } from '../scripts/harness.js'

test('SQLite to PostgreSQL migration, restart, group access and concurrent single use', async () => {
  const target = new URL(process.env.TEST_DATABASE_URL)
  assert(
    ['localhost', '127.0.0.1', '::1'].includes(postgresOptions(target.href).host),
    'Use a disposable local server'
  )
  const admin = postgresPool(target.href)
  const name = 'twiggy_test_' + randomUUID().replaceAll('-', '')
  try {
    await admin.query('CREATE DATABASE ' + name)
  } finally {
    await admin.end()
  }
  target.pathname = '/' + name
  const databaseUrl = target.href
  const pool = postgresPool(databaseUrl)
  mkdirSync('.runtime', { recursive: true })
  const file = join(mkdtempSync('.runtime/migration-'), 'source.sqlite')
  const profile = { city: 'Bengaluru', diet: 'veg', budget: 1800, allergens: [] }
  const account = { profile, email: 'migration@example.test', password: randomUUID() }
  let server = await harness({ file, databaseUrl: null })
  const post = () => harness({ databaseUrl })
  let second
  try {
    const { token } = await server.api('/api/signup', null, account)
    const guest = await server.fresh(profile)
    await server.chat(token, 'order D0001')
    const order = (await server.chat(token, 'yes')).order
    const preview = await server.chat(token, 'Add D0001 and D0005 without peanuts under 900')
    assert.equal(preview.kind, 'preview')
    const { code } = await server.api('/api/group', token, {})
    await server.close()
    server = null
    const original = readFileSync(file)
    await migrate(pool)
    await migrate(pool)
    const counts = await importSQLite(pool, file)
    assert.deepEqual(counts, {
      users: 2,
      sessions: 2,
      lines: 2,
      cart_limits: 1,
      approvals: 1,
      invites: 1,
      orders: 1
    })
    await assert.rejects(importSQLite(pool, file), /not empty/)
    assert(original.equals(readFileSync(file)))
    server = await post()
    assert.deepEqual(await server.api('/api/cart', token), preview.cart)
    assert.equal((await server.api('/api/orders', token)).orders[0].order_id, order.order_id)
    assert.equal((await server.api('/api/cart', guest)).total, 0)
    const menu = await server.api('/api/group/menu', guest, { code })
    assert(menu.dishes.every((d) => !d.allergens.includes('peanut')))
    assert.equal((await server.request('/api/cart', token, { dish_id: 'D0015' })).status, 400)
    const login = await server.api('/api/login', null, account)
    assert.equal((await server.api('/api/profile', login.token)).email, account.email)
    assert.equal((await server.chat(token, 'yes', preview.prompt_id)).kind, 'placed')
    await server.close()
    server = await post()
    second = await post()
    assert.equal((await server.api('/api/orders', login.token)).orders.length, 2)
    await server.api('/api/cart', token, { dish_id: 'D0001' })
    const { confirmation_id } = await server.api('/api/orders/preview', token, {})
    const results = await Promise.all(
      [server, second].map((h) => h.request('/api/orders', token, { confirmation_id }))
    )
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
    assert.equal((await second.api('/api/orders', token)).orders.length, 3)
    assert.equal((await second.api('/api/cart', token)).total, 0)
  } finally {
    await second?.close()
    await server?.close()
    await pool.end()
  }
})
