import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

// Exercise the public interfaces without access to the implementation or database.
const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000')
assert(base.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(base.hostname))
const request = (path, options = {}) =>
  fetch(new URL(path, base), { redirect: 'error', signal: AbortSignal.timeout(60000), ...options })
// Free hosts can show a loading page on wake. Only retry the read-only probe.
const deadline = Date.now() + 120000
for (;;) {
  const health = await request('/health', {
    signal: AbortSignal.timeout(Math.max(1, deadline - Date.now()))
  })
  if (health.ok && (await health.json().catch(() => null))?.ok) break
  if (![200, 502, 503, 504].includes(health.status) || Date.now() + 5000 >= deadline)
    throw Error('Health check did not become ready. HTTP ' + health.status)
  await sleep(5000)
}
assert.equal((await request('/mcp', { method: 'POST' })).status, 401)
const session = await request('/api/eval/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500 })
})
assert.equal(session.status, 200)
const { token } = await session.json()
assert(token)
const headers = { Authorization: 'Bearer ' + token }
const client = new Client({ name: 'twiggy-smoke', version: '1.0.0' })
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', base), {
      requestInit: { headers, redirect: 'error' }
    })
  )
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'add_to_cart',
    'cancel_order',
    'get_menu',
    'place_order',
    'preview_order',
    'search_restaurants',
    'track_order',
    'view_cart'
  ])
  assert(tools.every((t) => t.inputSchema && t.outputSchema))
  const call = (name, args = {}) => client.callTool({ name, arguments: args })
  const menu = (await call('get_menu', { restaurant_id: 'R001' })).structuredContent
  assert(menu.dishes.some((d) => d.id === 'D0001'))
  assert(menu.dishes.every((d) => d.veg_type === 'veg' && !d.allergens.includes('peanut')))
  for (const dish_id of ['D0002', 'D0010'])
    assert.equal((await call('add_to_cart', { dish_id })).isError, true)
  assert.equal((await call('view_cart')).structuredContent.total, 0)
  const response = await request('/api/chat', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian."
    })
  })
  assert.equal(response.status, 200)
  const events = (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const result = events.at(-1)
  assert.equal(result.kind, 'preview')
  assert(events.some((e) => e.event === 'tool' && e.name === 'preview_order'))
  assert(events.some((e) => e.event === 'delta'))
  const cart = (await call('view_cart')).structuredContent
  assert.deepEqual(result.cart, cart)
  assert(cart.total > 0 && cart.total < 300 && cart.eta_minutes <= 30)
  assert(
    cart.items.every(
      (d) => d.spice_level >= 4 && d.veg_type === 'veg' && !d.allergens.includes('peanut')
    )
  )
  assert.deepEqual((await (await request('/api/orders', { headers })).json()).orders, [])
  assert.equal((await call('add_to_cart', { mode: 'clear' })).structuredContent.total, 0)
  // Only a loopback server can opt in to a synthetic order and cancellation.
  if (process.argv.includes('--checkout')) {
    assert.equal(base.hostname, '127.0.0.1')
    const fresh = await request('/api/eval/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500 })
    })
    const otherToken = (await fresh.json()).token
    assert(otherToken && token !== otherToken)
    const other = { Authorization: 'Bearer ' + otherToken, 'Content-Type': 'application/json' }
    const found = (await call('search_restaurants', { query: 'R001', max_spice: 0 })).structuredContent
    assert(found.restaurants[0].matching_dishes.every((d) => d.spice_level === 0))
    const item = menu.dishes.find((d) => d.spice_level === 0)
    assert(item)
    const quantity = Math.floor(2000 / item.price) + 1
    const quote = async () => (await call('preview_order')).structuredContent
    const submit = ({ confirmation_id }) => call('place_order', { confirmation_id })
    await call('add_to_cart', { dish_id: item.id })
    const stale = await quote()
    const finalCart = (await call('add_to_cart', { dish_id: item.id, quantity, mode: 'set' }))
      .structuredContent
    assert(finalCart.total > 2000)
    assert((await submit(stale)).isError)
    assert((await call('place_order')).isError)
    const first = await quote()
    assert.equal((await (await request('/api/cart', { headers: other })).json()).total, 0)
    assert.equal(
      (
        await request('/api/orders', {
          headers: other,
          method: 'POST',
          body: JSON.stringify({ confirmation_id: first.confirmation_id })
        })
      ).status,
      409
    )
    const second = (await submit(first)).structuredContent
    assert.equal(second.status, 'CONFIRM_AGAIN')
    assert.deepEqual((await (await request('/api/orders', { headers })).json()).orders, [])
    assert((await submit(first)).isError)
    const order = (await submit(second)).structuredContent
    assert.deepEqual(order.cart, finalCart)
    assert((await submit(second)).isError)
    const id = { order_id: order.order_id }
    assert.equal((await call('track_order', id)).structuredContent.status, 'PLACED')
    assert.equal((await request('/api/orders/' + order.order_id, { headers: other })).status, 404)
    assert.equal((await call('cancel_order', id)).structuredContent.status, 'CANCELLED')
    assert.equal((await call('view_cart')).structuredContent.total, 0)
    await request('/api/logout', { method: 'POST', headers: other })
    console.log(
      'Verified all eight production tools, isolated users, stale IDs, replay and double approval.'
    )
  }
  console.log(
    'Passed health, bearer auth, eight MCP tools, diet, allergens and a streamed preview at',
    base.origin
  )
} finally {
  await client.close()
  await request('/api/logout', { method: 'POST', headers })
}
