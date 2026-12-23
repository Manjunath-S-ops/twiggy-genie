import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness } from '../scripts/harness.js'

test('group additions respect both profiles, host request, revision and checkout ownership', async (t) => {
  const h = await harness()
  t.after(h.close)
  const host = await h.fresh({ city: 'Bengaluru', diet: 'veg', address: 'Private apartment 9' })
  const guest = await h.fresh({ city: 'Delhi', diet: 'nonveg', allergens: ['gluten'] })
  const initial = await h.chat(host, 'D0001 without peanuts under ₹650')
  assert.equal(initial.kind, 'preview')
  const { code } = await h.api('/api/group', host, {})
  assert.equal((await h.request('/api/group/menu', null, { code })).status, 401)
  const menu = await h.api('/api/group/menu', guest, { code })
  assert.doesNotMatch(
    JSON.stringify(menu),
    /address|apartment|budget|confirmation_id|owner|distance|travel_minutes/i
  )
  assert(menu.dishes.some((x) => x.id === 'D0005'))
  const add = (dish_id, fields = {}) =>
    h.request('/api/group/add', guest, { code, dish_id, revision: menu.revision, ...fields })
  for (const dish of ['D0002', 'D0004', 'D0010', 'D0001', 'D0026']) {
    assert(!menu.dishes.some((x) => x.id === dish))
    assert.equal((await add(dish)).status, 409)
  }
  assert.equal((await add('D0005', { mode: 'clear' })).status, 400)
  const preview = await h.api('/api/orders/preview', host, {})
  const result = await add('D0005')
  assert.deepEqual(await result.json(), { added: 'D0005' })
  assert.equal((await add('D0005')).status, 409)
  assert.equal((await h.api('/api/cart', guest)).total, 0)
  assert.equal((await h.api('/api/cart', host)).total, 629)
  assert.equal(
    (await h.request('/api/orders', host, { confirmation_id: preview.confirmation_id })).status,
    409
  )
  assert.equal((await h.chat(host, 'yes')).kind, 'clarify')
  assert.equal((await h.chat(host, 'review cart')).kind, 'preview')
  assert.equal((await h.chat(host, 'yes')).kind, 'confirm_again')
  assert.equal((await h.chat(host, 'yes')).kind, 'placed')
  assert.equal((await h.api('/api/orders', guest)).orders.length, 0)
  assert.equal((await h.request('/api/group/menu', guest, { code })).status, 410)
})

test('links expire, rotate, can be closed and end when a host clears their cart', async (t) => {
  let now = Date.now()
  const h = await harness({ now: () => now })
  t.after(h.close)
  const host = await h.fresh(),
    guest = await h.fresh()
  const invite = async () => (await h.api('/api/group', host, {})).code
  const status = async (code) => (await h.request('/api/group/menu', guest, { code })).status
  await h.api('/api/cart', host, { dish_id: 'D0001' })
  const first = await invite()
  assert.equal(await status(first), 200)
  const second = await invite()
  assert.equal(await status(first), 410)
  now += 30 * 60000
  assert.equal(await status(second), 410)
  const third = await invite()
  await h.api('/api/group', host, null, 'DELETE')
  assert.equal(await status(third), 410)
  const last = await invite()
  await h.api('/api/cart', host, null, 'DELETE')
  assert.equal(await status(last), 410)
})
