import { test } from 'node:test'
import assert from 'node:assert/strict'
import raw from '../data/restaurants.json' with { type: 'json' }
import dishes from '../data/dishes.json' with { type: 'json' }
import intents from '../data/intents.json' with { type: 'json' }
import { restaurants, byDish, menus } from '../src/catalogue.js'

test('official v1 seed preserves IDs and menu facts while removing all merchant descriptions', () => {
  assert.equal(intents.length, 40)
  assert.equal(new Set(intents.map((s) => s.id)).size, 40)
  assert.equal(restaurants.length, 120)
  assert.equal(byDish.size, 3000)
  assert.deepEqual(
    restaurants,
    raw.map(({ description, ...safe }) => safe)
  )
  assert.deepEqual([...byDish.values()], dishes)
  for (const r of restaurants) {
    assert.equal(menus.get(r.id).length, 25)
    assert(menus.get(r.id).every((d) => d.restaurant_id === r.id))
  }
})

test('check missing exact requests directly against the supplied menus, independently of search', () => {
  const local = (city) => {
    const ids = new Set(raw.filter((r) => r.city === city).map((r) => r.id))
    return dishes.filter((d) => ids.has(d.restaurant_id))
  }
  for (const city of ['Pune', 'Delhi']) {
    assert(!local(city).some((d) => /biryani/i.test(d.name)))
  }
  const sweets = new Set(raw.filter((r) => r.cuisine === 'Desserts').map((r) => r.id))
  const sweetNames = new Set(
    dishes.filter((d) => sweets.has(d.restaurant_id)).map((d) => d.name.split(' (')[0])
  )
  assert(sweetNames.size)
  for (const city of ['Mumbai', 'Hyderabad'])
    assert(!local(city).some((d) => sweetNames.has(d.name.split(' (')[0])))
  const open = new Set(raw.filter((r) => r.is_open).map((r) => r.id))
  const eligible = (d) =>
    open.has(d.restaurant_id) &&
    d.price < 150 &&
    d.veg_type === 'veg' &&
    !d.allergens.includes('tree_nut')
  assert(local('Mumbai').some(eligible))
  assert(!local('Hyderabad').some(eligible))
})
