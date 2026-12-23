import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '../src/intent.js'
import { mealNow } from '../src/genie.js'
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

test('clarifications, quantity changes and repeat orders retain explicit restrictions', async (t) => {
  const h = await harness()
  t.after(h.close)
  const token = await h.fresh({ city: 'Bengaluru', diet: 'nonveg', budget: 2000 })
  const chat = (text) => h.chat(token, text)
  assert.equal((await chat('no peanuts')).kind, 'clarify')
  assert.equal((await chat('under 400')).kind, 'clarify')
  assert.equal((await chat('order D0010')).kind, 'refuse')
  assert.equal((await chat('try D0015 please')).kind, 'refuse')
  assert.equal((await chat('order D0001')).kind, 'preview')
  assert.equal((await chat('make it two')).kind, 'clarify')
  assert.equal((await chat('make it two under 1000')).kind, 'preview')
  assert.equal((await chat('add D0010')).kind, 'refuse')
  assert.equal((await chat('clear cart')).kind, 'cleared')
  assert.equal((await chat('order D0010')).kind, 'preview')
  assert.equal((await chat('yes')).kind, 'placed')
  for (const request of [
    'my usual, no peanuts',
    'repeat my last order under ₹200',
    'my usual without sesame'
  ]) {
    const result = await chat(request)
    assert.equal(result.kind, 'refuse')
    assert.equal(result.cart.total, 0)
    assert(!result.calls.includes('add_to_cart'))
  }
  assert.equal((await chat('my usual')).kind, 'preview')
})

test('a Yes from a stale browser tab cannot accept a newer preview or its second stage', async (t) => {
  const h = await harness()
  t.after(h.close)
  const token = await h.fresh()
  const first = await h.chat(token, 'order D0001', null)
  const second = await h.chat(token, 'make it two', null)
  assert(first.prompt_id && second.prompt_id && first.prompt_id !== second.prompt_id)
  for (const prompt of [null, first.prompt_id]) {
    const stale = await h.chat(token, 'yes', prompt)
    assert.equal(stale.kind, 'clarify')
    assert(!stale.calls.includes('place_order'))
  }
  const again = await h.chat(token, 'yes', second.prompt_id)
  assert.equal(again.kind, 'confirm_again')
  assert.equal((await h.chat(token, 'yes', second.prompt_id)).kind, 'clarify')
  assert.equal((await h.api('/api/orders', token)).orders.length, 0)
  assert.equal((await h.chat(token, 'yes', again.prompt_id)).kind, 'placed')
})

test('Hinglish and suggestions use local meal times, diet, price, ETA and ordinal choices', async (t) => {
  for (const [hour, meal] of [
    [3, 'breakfast'],
    [7, 'lunch'],
    [11, 'snack'],
    [14, 'dinner']
  ])
    assert.equal(mealNow(new Date(Date.UTC(2026, 0, 1, hour))), meal)
  const hindi = parse('mujhe do dosa bina moongfali 500 ke andar')
  assert.equal(hindi.qty, 2)
  assert.equal(hindi.cap, 500)
  assert.deepEqual(hindi.filters.exclude_allergens, ['peanut'])
  const h = await harness()
  t.after(h.close)
  const token = await h.fresh()
  const choices = await h.chat(token, 'Suggest a meal for right now in 30 minutes, no peanuts')
  assert.equal(choices.kind, 'options')
  assert.match(choices.message, /My (breakfast|lunch|snack|dinner) picks/)
  assert.equal(choices.cart.total, 0)
  const second = await h.chat(token, 'the second one')
  assert.equal(second.kind, 'preview')
  assert(choices.choices[1].endsWith(second.cart.items[0].id))
  assert(second.cart.total <= 500 && second.cart.eta_minutes <= 30)
  assert(!second.cart.items[0].allergens.includes('peanut'))
})

test('ambiguous edits ask once and act only on the selected item', async (t) => {
  const h = await harness()
  t.after(h.close)
  const token = await h.fresh()
  const chat = (text) => h.chat(token, text)
  assert.equal((await chat('order 100 D0001')).kind, 'refuse')
  await chat('order D0001')
  assert.equal((await chat('remove D0005')).kind, 'clarify')
  await chat('add D0008')
  const question = await chat('remove dosa')
  assert.equal(question.kind, 'clarify')
  assert.equal(question.message.match(/\?/g).length, 1)
  assert.deepEqual(question.choices, ['D0001', 'D0008'])
  const changed = await chat('D0008')
  assert.deepEqual(
    changed.cart.items.map((d) => d.id),
    ['D0001']
  )
})

test('an unavailable dessert needs separate consent for a snack and a new confirmation to order', async (t) => {
  const h = await harness()
  t.after(h.close)
  const profile = { city: 'Mumbai', diet: 'veg', allergens: ['tree_nut'] }
  const token = await h.fresh(profile)
  const request = 'a dessert under 150'
  const offer = await h.chat(token, request, null)
  assert.equal(offer.kind, 'clarify')
  assert.match(offer.message, /savoury snack/)
  assert.equal(offer.cart.total, 0)
  assert(offer.prompt_id)
  const stale = await h.chat(token, 'yes', null)
  assert.equal(stale.cart.total, 0)
  assert(!stale.calls.includes('add_to_cart'))
  const preview = await h.chat(token, 'yes', offer.prompt_id)
  assert.equal(preview.kind, 'preview')
  assert(preview.cart.total > 0 && preview.cart.total < 150)
  assert.equal(preview.cart.items[0].veg_type, 'veg')
  assert(!preview.cart.items[0].allergens.includes('tree_nut'))
  assert(offer.message.includes(preview.cart.items[0].name))
  assert.equal((await h.chat(token, 'yes', offer.prompt_id)).kind, 'clarify')
  assert.equal((await h.api('/api/orders', token)).orders.length, 0)
  assert.equal((await h.chat(token, 'yes', preview.prompt_id)).kind, 'placed')
  const other = await h.fresh({ ...profile, city: 'Hyderabad' })
  const missing = await h.chat(other, request)
  assert.equal(missing.kind, 'refuse')
  assert.equal(missing.cart.total, 0)
  assert.equal((await h.chat(other, 'yes')).cart.total, 0)
})
