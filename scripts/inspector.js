import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { harness } from './harness.js'

const run = promisify(execFile)
const launcher =
  '.tools/inspector/node_modules/@modelcontextprotocol/inspector/clients/launcher/build/index.js'
// Keep the simulated order cancellable even when CLI startup is slow.
const time = Date.now()
const h = await harness({ now: () => time })
try {
  const token = await h.fresh()
  async function inspect(...args) {
    try {
      const { stdout } = await run(
        process.execPath,
        [
          launcher,
          '--cli',
          h.url + '/mcp',
          '--transport',
          'http',
          '--header',
          'Authorization: Bearer ' + token,
          '--format',
          'json',
          ...args
        ],
        { timeout: 30000, windowsHide: true }
      )
      const data = JSON.parse(stdout)
      const result = data.result ?? data.data ?? data
      // Inspector wraps successful JSON responses in a result envelope.
      return Array.isArray(result) ? { tools: result } : result
    } catch {
      // CLI diagnostics can include the Authorization header or checkout arguments.
      throw Error('Inspector command failed. Check the installation instructions in README.md.')
    }
  }
  const result = await inspect('--method', 'tools/list')
  const expected = [
    'search_restaurants',
    'get_menu',
    'add_to_cart',
    'view_cart',
    'preview_order',
    'place_order',
    'track_order',
    'cancel_order'
  ]
  assert.deepEqual(result.tools.map((t) => t.name).sort(), [...expected].sort())
  assert(result.tools.every((t) => t.inputSchema && t.outputSchema))
  const called = new Set()
  async function call(name, ...args) {
    const output = await inspect(
      '--method',
      'tools/call',
      '--tool-name',
      name,
      ...args.flatMap((arg) => ['--tool-arg', arg])
    )
    assert(!output.isError && output.structuredContent, name + ' failed')
    called.add(name)
    return output.structuredContent
  }
  const found = await call('search_restaurants', 'query=R001')
  assert.equal(found.restaurants[0].id, 'R001')
  const menu = await call('get_menu', 'restaurant_id=R001')
  const dish = menu.dishes.find((d) => d.id === 'D0001')
  assert(dish && dish.veg_type === 'veg')
  const added = await call('add_to_cart', 'dish_id=D0001')
  assert.equal(added.items[0].id, 'D0001')
  assert.equal(added.total, dish.price)
  assert.deepEqual(await call('view_cart'), added)
  const preview = await call('preview_order')
  assert(preview.confirmation_id)
  assert.deepEqual(preview.cart, added)
  assert.equal((await h.api('/api/orders', token)).orders.length, 0)
  const order = await call('place_order', 'confirmation_id=' + preview.confirmation_id)
  assert.equal(order.status, 'PLACED')
  assert.deepEqual(order.cart, added)
  const id = 'order_id=' + order.order_id
  assert.equal((await call('track_order', id)).status, 'PLACED')
  assert.equal((await call('cancel_order', id)).status, 'CANCELLED')
  assert.equal((await call('track_order', id)).status, 'CANCELLED')
  assert.equal((await call('view_cart')).total, 0)
  assert.deepEqual([...called], expected)
  console.log(
    'Inspector verified all eight tools against a disposable database:',
    [...called].join(', ')
  )
} finally {
  h.close()
}
