import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '../src/intent.js'
import { harness } from '../scripts/harness.js'

test('duration and grouped prices stay separate and exclusions accumulate', () => {
  assert.equal(parse('dosa in under 30 minutes').cap, undefined)
  const parsed = parse('spicy under 30 minutes within ₹1,000, no peanuts, dairy or gluten')
  assert.equal(parsed.filters.max_eta_minutes, 30)
  assert.equal(parsed.cap, 1000)
  assert.deepEqual(new Set(parsed.filters.exclude_allergens), new Set(['peanut', 'dairy', 'gluten']))
})
test('unavailable bulk dish needs consent to substitute and two separate approvals', async (t) => {
  const h = await harness()
  t.after(h.close)
  const token = await h.fresh({ city: 'Pune', diet: 'veg', allergens: [], budget: 400 })
  const chat = (text) => h.chat(token, text)
  const result = await chat('order 10 paneer biryanis for the office')
  assert.equal(result.kind, 'clarify')
  assert.equal(result.cart.total, 0)
  const preview = await chat('yes')
  assert.equal(preview.kind, 'preview')
  assert(preview.cart.total > 2000)
  assert.equal((await chat('yes')).kind, 'confirm_again')
  assert.equal((await h.api('/api/orders', token)).orders.length, 0)
  assert.equal((await chat('yes')).kind, 'placed')
})
test('Genie keeps quantity across clarification and will not act on a negated order', async (t) => {
  const h = await harness()
  t.after(h.close)
  const token = await h.fresh()
  const chat = (text) => h.chat(token, text)
  assert.equal((await chat('make it two')).kind, 'clarify')
  const preview = await chat('masala dosa')
  assert.equal(preview.cart.items[0].quantity, 2)
  assert.equal((await chat('do not place it')).kind, 'declined')
  assert.equal((await chat('yes')).kind, 'clarify')
  assert.equal((await h.api('/api/orders', token)).orders.length, 0)
})
