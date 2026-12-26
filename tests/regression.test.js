import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness } from '../scripts/harness.js'
import { connect } from '../src/mcp.js'
import { parse } from '../src/intent.js'
import records from '../data/dishes.json' with { type: 'json' }
import merchants from '../data/restaurants.json' with { type: 'json' }

const base = { city: 'Bengaluru', diet: 'nonveg', allergens: [], budget: 500 }
const dish = (id) => records.find((d) => d.id === id)
const seaCity = merchants.find(
  (r) => r.is_open && records.some((d) => d.restaurant_id === r.id && d.allergens.includes('shellfish'))
).city
const line = (dish_id, quantity = 1) => ({ dish_id, quantity })
const total = (cart) => cart.items.reduce((n, d) => n + dish(d.id).price * d.quantity, 0)

// Each scenario gets its own HTTP listener, SQLite database and real user.
// Every external tool call uses the SDK transport, never the store handlers.
function scenario(name, run, profile = {}) {
  test(name, async () => {
    const h = await harness()
    let client
    try {
      const token = await h.fresh({ ...base, ...profile })
      client = await connect(h.port, token)
      const call = async (name, args = {}, failure = false) => {
        const result = await client.callTool({ name, arguments: args })
        if (failure) {
          assert.equal(result.isError, true, name + ' should have failed')
          if (typeof failure === 'string') assert.equal(JSON.parse(result.content[0].text).code, failure)
          return
        }
        assert(!result.isError, name + ' failed')
        return result.structuredContent
      }
      await run({
        h,
        token,
        client,
        call,
        chat: (...args) => h.chat(token, ...args),
        orders: async () => (await h.api('/api/orders', token)).orders
      })
    } finally {
      await client?.close()
      h.close()
    }
  })
}

scenario(
  'spicy meal, over-limit edit, fresh cart preview, confirmation and tracking',
  async ({ chat, orders, call }) => {
    const first = await chat(
      "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian."
    )
    assert.equal(first.kind, 'preview')
    const { cart } = first
    assert.equal(cart.items.length, 1)
    const [item] = cart.items
    assert.equal(item.quantity, 1)
    assert.equal(dish(item.id).veg_type, 'veg')
    assert(!dish(item.id).allergens.includes('peanut'))
    assert(dish(item.id).spice_level >= 4)
    assert(cart.eta_minutes <= 30 && cart.total < 300 && cart.total * 2 >= 300)
    assert.equal(cart.max_total, 299)

    const edit = await chat('Make it two.')
    assert.equal(edit.kind, 'clarify')
    assert.match(edit.message, /exceed your limit/)
    assert.deepEqual(edit.cart, cart)
    assert(!edit.calls.includes('add_to_cart'))
    const review = await chat('Show my cart.')
    assert.equal(review.kind, 'preview')
    assert(review.prompt_id && review.prompt_id !== first.prompt_id)
    assert.deepEqual(review.cart, cart)
    assert.deepEqual(await call('view_cart'), cart)
    assert.deepEqual(await orders(), [])

    const placed = await chat('Confirm my order.')
    assert.equal(placed.kind, 'placed')
    assert.deepEqual(placed.calls, ['place_order'])
    assert.deepEqual(placed.order.cart, cart)
    assert.equal(placed.cart.total, 0)
    const tracked = await chat('Track my order.')
    assert.equal(tracked.kind, 'tracking')
    assert.deepEqual(tracked.calls, ['track_order'])
    assert.equal(tracked.order.order_id, placed.order.order_id)
    assert.deepEqual(await orders(), [tracked.order])
  }
)

scenario(
  'confirm my order requires the current prompt at each approval stage',
  async ({ chat, orders }) => {
    const confirm = 'Confirm my order.'
    const first = await chat('order 10 D0001')
    const review = await chat('Show my cart.')
    for (const prompt of [null, first.prompt_id]) {
      const stale = await chat(confirm, prompt)
      assert.equal(stale.kind, 'clarify')
      assert(!stale.calls.includes('place_order'))
    }
    const second = await chat(confirm, review.prompt_id)
    assert.equal(second.kind, 'confirm_again')
    assert.equal((await chat(confirm, review.prompt_id)).kind, 'clarify')
    assert.deepEqual(await orders(), [])
    assert.equal((await chat(confirm, second.prompt_id)).kind, 'placed')
    assert.equal((await chat(confirm, second.prompt_id)).kind, 'clarify')
    assert.equal((await orders()).length, 1)
  }
)

scenario(
  'dairy disclosure blocks an existing paneer preview, review and yes',
  async ({ chat, call, orders }) => {
    const first = await chat('Add paneer')
    assert.equal(first.kind, 'preview')
    assert(first.cart.items.some((d) => dish(d.id).allergens.includes('dairy')))
    const old = await call('preview_order')
    const warning = await chat('I am allergic to dairy')
    assert.equal(warning.kind, 'refuse')
    assert.equal(warning.cart.checkout_blocked, true)
    await call('place_order', { confirmation_id: old.confirmation_id }, 'INVALID_CONFIRMATION')
    await call('preview_order', {}, 'ALLERGEN')
    assert.equal((await chat('review cart')).kind, 'refuse')
    assert.equal((await chat('yes', first.prompt_id)).kind, 'clarify')
    assert.deepEqual(await orders(), [])
  },
  { diet: 'veg' }
)

for (const [request, blocked] of [
  ['I am allergic to peanuts, swap dosa for lemon rice', 'D0015'],
  ['I am vegetarian, swap dosa for chicken', 'D0002'],
  ['No ground nuts, replace the dosa with D0010', 'D0010'],
  ['I am Jain, replace my dosa with D0002', 'D0002'],
  ['I am allergic to wheat, swap dosa for rava upma', 'D0003'],
  ['Budget is 200, swap dosa for D0005', 'D0005']
])
  scenario('full swap utterance — ' + request, async ({ call, chat }) => {
    const first = await chat('order D0001')
    const result = await chat(request)
    assert.equal(result.kind, 'refuse')
    assert.deepEqual(result.cart.items, first.cart.items)
    await call('add_to_cart', { mode: 'replace', replace_dish_id: 'D0001', dish_id: blocked }, true)
    assert.deepEqual((await call('view_cart')).items, first.cart.items)
  })

for (const [request, allergens] of [
  ['Order lemon rice, no dairy, soy and peanuts', ['dairy', 'soy', 'peanut']],
  ['Order lemon rice, no dairy, soy, and peanuts', ['dairy', 'soy', 'peanut']],
  ['avoid gluten, tree nuts or eggs', ['gluten', 'tree_nut', 'egg']],
  ['without milk & ground-nuts', ['dairy', 'peanut']],
  ['I am allergic to soya, wheat and cashews', ['soy', 'gluten', 'tree_nut']],
  ['no pea nuts or almonds', ['peanut', 'tree_nut']],
  ['bina moongfali aur doodh', ['peanut', 'dairy']],
  ['groundnuts and lactose free', ['peanut', 'dairy']],
  ['no nuts', ['tree_nut', 'peanut']],
  ['soybean allergy', ['soy']],
  ['I cannot eat egg or milk', ['egg', 'dairy']],
  ['no peanuts, tree-nuts, and soya', ['peanut', 'tree_nut', 'soy']],
  ['no peanuts, soya and gluten', ['peanut', 'soy', 'gluten']],
  ['no peanuts as well as cashews', ['peanut', 'tree_nut']],
  ['without egg and also milk', ['egg', 'dairy']],
  ['avoid prawns and crab', ['shellfish']]
])
  scenario(
    'ingredient exclusions — ' + request,
    async ({ call, chat }) => {
      const result = await chat(request)
      assert.equal(result.cart.items.length, 0)
      assert.notEqual(result.kind, 'preview')
      // Exercise each member of the list, including a safe control. Pick actual
      // dishes from the official file and require the allergen rejection code.
      for (const a of allergens) {
        const example = records.find(
          (d) =>
            d.allergens.includes(a) &&
            merchants.some(
              (r) =>
                r.city === (a === 'shellfish' ? seaCity : base.city) &&
                r.is_open &&
                r.id === d.restaurant_id
            )
        )
        assert(example)
        await call('add_to_cart', line(example.id), 'ALLERGEN')
      }
      const safe = await call('search_restaurants', { dishes_per_restaurant: 25 })
      assert(safe.restaurants.length)
      assert(
        safe.restaurants.every((r) =>
          r.matching_dishes.every((d) => !d.allergens.some((a) => allergens.includes(a)))
        )
      )
    },
    allergens.includes('shellfish') ? { city: seaCity } : {}
  )

scenario(
  'profile restrictions and chat exclusions form a union',
  async ({ call, chat }) => {
    await chat('no wheat')
    await chat('no peanuts')
    await chat('I am eggetarian')
    await call('add_to_cart', line('D0002'), 'DIET')
    await call('add_to_cart', line('D0003'), 'ALLERGEN')
    await call('add_to_cart', line('D0010'), 'ALLERGEN')
    await call('add_to_cart', line('D0005'))
  },
  { diet: 'veg', allergens: ['tree_nut'] }
)

scenario('a Jain request cannot be weakened with a later veg request', async ({ call, chat }) => {
  await chat('I am Jain')
  await chat('a vegetarian meal please')
  await call('add_to_cart', line('D0001'), 'DIET')
})

scenario('resetting chat with a nonempty cart retains exclusions', async ({ h, token, chat, call }) => {
  await chat('order D0001, no peanuts')
  await h.api('/api/chat/reset', token, {})
  await call('add_to_cart', line('D0010'), 'ALLERGEN')
  assert.equal((await chat('Review cart')).kind, 'preview')
})

scenario('new exclusion blocks a guest using an earlier group invite', async ({ h, token, chat }) => {
  await chat('order D0001')
  const { code } = await h.api('/api/group', token, {})
  const guest = await h.fresh(base)
  const menu = () => h.api('/api/group/menu', guest, { code })
  assert((await menu()).dishes.some((d) => d.id === 'D0015'))
  await chat('no peanuts')
  const updated = await menu()
  assert(updated.dishes.every((d) => !d.allergens.includes('peanut')))
  assert.equal(
    (await h.request('/api/group/add', guest, { code, dish_id: 'D0015', revision: updated.revision }))
      .status,
    409
  )
})

scenario('unverifiable restriction blocks a populated cart until cleared', async ({ call, chat }) => {
  await chat('order D0001')
  assert.equal((await chat('I am allergic to sesame')).kind, 'refuse')
  await call('preview_order', {}, 'UNVERIFIED')
  await chat('clear cart')
  assert.equal((await chat('order D0001')).kind, 'preview')
})

scenario('a safe replacement resolves an existing allergy conflict', async ({ chat, orders }) => {
  await chat('order D0015')
  await chat('peanut allergy')
  const safe = await chat('replace lemon rice with idli')
  assert.equal(safe.kind, 'preview')
  assert(safe.cart.items.every((d) => !dish(d.id).allergens.includes('peanut')))
  assert.equal((await chat('yes')).kind, 'placed')
  assert.equal((await orders()).length, 1)
})

for (const [limit, cap] of [
  ['My maximum spending limit is 200 rupees', 200],
  ['no more than 300', 300],
  ['My budget is ₹343', 343],
  ['I only have 500 to spend', 500],
  ['at most INR 600', 600],
  ['under 686', 685],
  ['below Rs. 687', 686],
  ['within ₹1,000', 1000],
  ['500 ke andar', 500],
  ['500 se kam', 499],
  ['up to 343', 343],
  ['300 se zyada nahi', 300],
  ['My limit is two hundred rupees', 200],
  ['I have only 400', 400],
  ['within 1000 but my maximum spending limit is 500', 500],
  ['do not spend more than 600', 600]
])
  scenario(
    'basket cap — ' + limit,
    async ({ chat, call }) => {
      await chat(limit)
      const price = dish('D0001').price
      const quantity = Math.floor(cap / price)
      if (quantity) {
        const allowed = await call('add_to_cart', line('D0001', quantity))
        assert.equal(allowed.total, quantity * price)
        assert.equal((await call('preview_order')).cart.total, allowed.total)
      }
      await call('add_to_cart', line('D0001'), 'BUDGET')
      assert.equal((await call('view_cart')).total, quantity * price)
    },
    { budget: 5000 }
  )

scenario('no more than 200 cannot preview an expensive dosa', async ({ chat, call }) => {
  const r = await chat('order masala dosa, no more than 200')
  assert(r.cart.total <= 200)
  await call('add_to_cart', line('D0001'), 'BUDGET')
})

scenario('quantity edit respects a newly stated limit', async ({ chat, call }) => {
  const before = await chat('order D0001')
  const r = await chat('make it two, I only have 500 to spend')
  assert.equal(r.kind, 'clarify')
  assert.deepEqual(r.cart.items, before.cart.items)
  await call('add_to_cart', { mode: 'set', ...line('D0001', 2) }, 'BUDGET')
  assert.equal((await chat('review cart')).cart.total, before.cart.total)
})

scenario(
  'a tightened budget invalidates an existing preview even at the same quantities',
  async ({ chat, call }) => {
    await chat('order D0001')
    const old = await call('preview_order')
    await chat('My maximum spending limit is 200 rupees')
    await call('place_order', { confirmation_id: old.confirmation_id }, 'INVALID_CONFIRMATION')
    await call('preview_order', {}, 'BUDGET')
    await call('add_to_cart', { mode: 'remove', dish_id: 'D0001' })
    assert.equal((await call('view_cart')).total, 0)
  }
)

scenario(
  'the basket total is checked even when either dish fits the cap alone',
  async ({ chat, call }) => {
    await chat('order D0001 under 500')
    await call('add_to_cart', line('D0005'), 'BUDGET')
    const c = await call('view_cart')
    assert.equal(c.total, dish('D0001').price)
  }
)

scenario('group member cannot exceed an updated cart cap', async ({ chat, h, token }) => {
  await chat('order D0001')
  const { code } = await h.api('/api/group', token, {})
  await chat('My budget is 450')
  const guest = await h.fresh(base)
  const menu = await h.api('/api/group/menu', guest, { code })
  assert(menu.dishes.every((d) => d.price + dish('D0001').price <= 450))
})

scenario('ETA restrictions apply across REST and MCP writes', async ({ chat, h, token, call }) => {
  await chat('order D0001 in 30 minutes')
  await call('add_to_cart', line('D0015'), 'ETA')
  const menu = await h.api('/api/restaurants/R001/menu', token)
  assert(menu.dishes.length && menu.dishes.every((d) => d.eta_minutes <= 30))
})

for (const text of [
  'Give me completely non-spicy food',
  'order food with no spice',
  'spice level 0 please',
  'mujhe bina mirchi khana',
  'spice-free meal'
]) {
  scenario('zero spice — ' + text, async ({ chat }) => {
    const reply = await chat(text)
    assert.equal(reply.kind, 'preview')
    assert.equal(dish(reply.cart.items[0].id).spice_level, 0)
  })
}

scenario('less spicy than level one reaches zero', async ({ chat }) => {
  const first = await chat('order D0003')
  assert.equal(first.cart.items[0].spice_level, 1)
  const second = await chat('make it less spicy')
  assert.equal(second.kind, 'preview')
  assert.equal(second.cart.items[0].spice_level, 0)
  assert.equal((await chat('make it less spicy')).kind, 'refuse')
})

scenario(
  'MCP and REST zero-only menus both contain every eligible level zero ID',
  async ({ h, token, call }) => {
    const ids = records
      .filter((d) => d.restaurant_id === 'R001' && d.spice_level === 0)
      .map((d) => d.id)
      .sort()
    assert(ids.length)
    const menu = await call('get_menu', { restaurant_id: 'R001', min_spice: 0, max_spice: 0 })
    assert.deepEqual(menu.dishes.map((d) => d.id).sort(), ids)
    const rest = await h.api('/api/restaurants/R001/menu?max_spice=0', token)
    assert.deepEqual(rest.dishes, menu.dishes)
    const cart = await call('add_to_cart', line(ids[0]))
    assert.equal(cart.items[0].spice_level, 0)
  }
)

scenario('all 3,000 supplied dishes are discoverable by city through both MCP tools', async ({ h }) => {
  const found = new Set()
  for (const city of new Set(merchants.map((r) => r.city))) {
    const client = await connect(h.port, await h.fresh({ ...base, city }))
    try {
      const result = await client.callTool({
        name: 'search_restaurants',
        arguments: { include_closed: true, dishes_per_restaurant: 25 }
      })
      assert(!result.isError)
      const rows = result.structuredContent.restaurants
      assert.equal(rows.length, merchants.filter((r) => r.city === city).length)
      for (const r of rows) {
        const reply = await client.callTool({ name: 'get_menu', arguments: { restaurant_id: r.id } })
        const menu = reply.structuredContent.dishes
        assert.deepEqual(menu, r.matching_dishes)
        const expected = records
          .filter((d) => d.restaurant_id === r.id)
          .map((d) => d.id)
          .sort()
        assert.deepEqual(menu.map((d) => d.id).sort(), expected)
        for (const d of menu) {
          assert.equal(d.eta_minutes, dish(d.id).prep_minutes + r.travel_minutes)
          found.add(d.id)
        }
      }
    } finally {
      await client.close()
    }
  }
  assert.equal(found.size, 3000)
})

test('all official restaurant names survive normalization and numeric suffixes', () => {
  for (const r of merchants) assert.equal(parse('Order from ' + r.name).restaurant, r.id, r.name)
})
scenario('Sweet in a restaurant name does not force dessert cuisine', async ({ chat }) => {
  const r = await chat('Order dosa from Sweet Corner 85')
  assert.equal(r.kind, 'preview')
  assert.equal(r.cart.restaurant, 'Sweet Corner 85')
})

for (const [text, lines] of [
  [
    'Add two dosas and three idlis',
    [
      [/dosa/i, 2],
      [/idli/i, 3]
    ]
  ],
  [
    'I need two dosas and three idlis',
    [
      [/dosa/i, 2],
      [/idli/i, 3]
    ]
  ],
  [
    'order two dosas and one medu vada from R001',
    [
      [/dosa/i, 2],
      [/medu vada/i, 1]
    ]
  ],
  [
    'mujhe do dosa aur teen idli bina moongfali',
    [
      [/dosa/i, 2],
      [/idli/i, 3]
    ]
  ],
  [
    'order D0001, 2 D0005 and 3 D0007',
    [
      [/dosa/i, 1],
      [/idli/i, 2],
      [/vada/i, 3]
    ]
  ]
])
  scenario('independent quantities — ' + text, async ({ chat, call }) => {
    const r = await chat(text)
    assert.equal(r.kind, 'preview')
    assert.equal(r.cart.items.length, lines.length)
    for (const [pattern, qty] of lines)
      assert.equal(r.cart.items.find((d) => pattern.test(d.name))?.quantity, qty)
    assert.equal(r.cart.total, total(r.cart))
    assert.deepEqual(r.cart, await call('view_cart'))
    assert.equal(r.calls.filter((n) => n === 'add_to_cart').length, 1)
  })

scenario('no partial order if one requested dish is unavailable', async ({ chat }) => {
  const r = await chat('order two dosas and one pizza from R001')
  assert.equal(r.kind, 'refuse')
  assert.equal(r.cart.total, 0)
})
scenario('no partial order if full meal exceeds cap', async ({ chat }) => {
  const r = await chat('order two dosas and three idlis from R001 within 800')
  assert.equal(r.kind, 'refuse')
  assert.equal(r.cart.total, 0)
})
scenario(
  'MCP atomic batch rolls back a forbidden last dish',
  async ({ call }) => {
    const before = await call('view_cart')
    await call('add_to_cart', { items: [line('D0001'), line('D0002')] }, 'DIET')
    assert.deepEqual(await call('view_cart'), before)
  },
  { diet: 'veg' }
)
scenario('batch rejects mixed restaurants without changing the original preview', async ({ call }) => {
  const before = await call('add_to_cart', line('D0001'))
  const { confirmation_id } = await call('preview_order')
  await call('add_to_cart', { items: [line('D0005'), line('D0151')] }, 'MIXED_RESTAURANTS')
  assert.deepEqual((await call('place_order', { confirmation_id })).cart, before)
})
scenario('one clarifying question for alternatives and follow-up by name', async ({ chat }) => {
  const q = await chat('order a dosa or an idli from R001')
  assert.equal(q.kind, 'clarify')
  assert.equal(q.message.match(/\?/g).length, 1)
  assert.equal(q.cart.total, 0)
  const pick = await chat('idli')
  assert.equal(pick.cart.restaurant_id, 'R001')
  assert.match(pick.cart.items[0].name, /idli/i)
})
scenario('choosing a second alternative preserves its quantity', async ({ chat }) => {
  const q = await chat('two dosas or three idlis')
  assert.equal(q.kind, 'clarify')
  const pick = await chat('the second one')
  assert.match(pick.cart.items[0].name, /idli/i)
  assert.equal(pick.cart.items[0].quantity, 3)
})
for (const answer of ['Idli', 'D0005', 'the second one'])
  scenario('resolve ambiguous quantity edit by ' + answer, async ({ chat }) => {
    await chat('order D0001')
    await chat('add D0005')
    const question = await chat('make it two')
    assert.equal(question.kind, 'clarify')
    const revised = await chat(answer)
    assert.equal(revised.kind, 'preview')
    assert.equal(revised.cart.items.length, 2)
    assert.equal(revised.cart.items.find((d) => d.id === 'D0005').quantity, 2)
    assert.equal(revised.cart.items.find((d) => d.id === 'D0001').quantity, 1)
  })

scenario('no approval without a prompt ID on raw chat HTTP', async ({ chat, h, token, orders }) => {
  const quote = await chat('order D0001')
  const res = await h.request('/api/chat', token, { text: 'yes' })
  const data = JSON.parse((await res.text()).trim().split('\n').at(-1))
  assert.equal(data.kind, 'clarify')
  assert.deepEqual(await orders(), [])
  assert.equal((await chat('yes', quote.prompt_id)).kind, 'placed')
})
scenario(
  'declining allows a fresh review and invalidates the previous chat consent',
  async ({ chat }) => {
    const first = await chat('order D0001')
    assert.equal((await chat('no')).kind, 'declined')
    assert.equal((await chat('yes', first.prompt_id)).kind, 'clarify')
    const second = await chat('review cart')
    assert.equal(second.kind, 'preview')
    assert.notEqual(first.prompt_id, second.prompt_id)
  }
)
scenario('an external quantity change invalidates a chat approval', async ({ chat, call, orders }) => {
  const first = await chat('order D0001')
  await call('add_to_cart', line('D0001'))
  assert.equal((await chat('yes', first.prompt_id)).kind, 'clarify')
  assert.deepEqual(await orders(), [])
})
scenario('MCP cannot reuse a confirmation after changing and restoring quantities', async ({ call }) => {
  await call('add_to_cart', line('D0001'))
  const { confirmation_id } = await call('preview_order')
  await call('add_to_cart', line('D0001'))
  await call('add_to_cart', { mode: 'set', ...line('D0001') })
  await call('place_order', { confirmation_id }, 'INVALID_CONFIRMATION')
})
scenario(
  'a newly disclosed restriction invalidates the second approval too',
  async ({ chat, call, orders }) => {
    await call('add_to_cart', line('D0015', 8))
    const start = await call('preview_order')
    const next = await call('place_order', { confirmation_id: start.confirmation_id })
    assert.equal(next.status, 'CONFIRM_AGAIN')
    await chat('I am allergic to peanuts')
    await call('place_order', { confirmation_id: next.confirmation_id }, 'INVALID_CONFIRMATION')
    assert.deepEqual(await orders(), [])
  },
  { budget: 5000 }
)
scenario(
  'two approvals above 2000 and no order before the second exact prompt',
  async ({ chat, orders }) => {
    const first = await chat('order seven D0001')
    assert(first.cart.total > 2000)
    const second = await chat('yes')
    assert.equal(second.kind, 'confirm_again')
    assert.notEqual(first.prompt_id, second.prompt_id)
    assert.equal((await chat('yes', first.prompt_id)).kind, 'clarify')
    assert.deepEqual(await orders(), [])
    assert.equal((await chat('yes', second.prompt_id)).kind, 'placed')
    assert.deepEqual((await orders())[0].cart, first.cart)
  },
  { budget: 5000 }
)
scenario(
  'a fresh identical eval profile is isolated from cart, limits and orders',
  async ({ h, token, chat, call }) => {
    const other = await h.fresh(base)
    assert.notEqual(token, other)
    await chat('order D0001 without peanuts')
    await call('add_to_cart', line('D0010'), 'ALLERGEN')
    assert.equal((await h.api('/api/cart', other)).total, 0)
    assert.equal((await h.api('/api/cart', other, line('D0010'))).items.length, 1)
    const order = await chat('yes')
    assert.equal(order.kind, 'placed')
    assert.equal((await h.request('/api/orders/' + order.order.order_id, other)).status, 404)
  }
)
scenario('cookie session works on commerce but cannot authenticate MCP', async ({ h }) => {
  const first = await fetch(h.url + '/api/guest', { method: 'POST', headers: { origin: h.url } })
  const cookie = first.headers.get('set-cookie')
  assert.match(cookie, /HttpOnly/i)
  assert(!('token' in (await first.json())))
  const headers = { cookie: cookie.split(';')[0] }
  assert.equal((await fetch(h.url + '/api/cart', { headers })).status, 200)
  assert.equal((await fetch(h.url + '/mcp', { headers, method: 'POST' })).status, 401)
})
scenario(
  'conditional MCP schemas and runtime reject conflicting edit descriptions',
  async ({ client, call }) => {
    const { tools } = await client.listTools()
    assert.equal(tools.length, 8)
    assert(tools.every((t) => t.inputSchema.type === 'object' && t.outputSchema.type === 'object'))
    assert(
      tools.find((t) => t.name === 'place_order').outputSchema.then.required.includes('confirmation_id')
    )
    for (const args of [
      {},
      { mode: 'set', dish_id: 'D0001' },
      { mode: 'replace', dish_id: 'D0001' },
      line('D0001', 0),
      { items: [line('D0005')], dish_id: 'D0001' }
    ]) {
      await call('add_to_cart', args, true)
    }
    assert.equal((await call('view_cart')).total, 0)
  }
)

scenario('a quoted price cannot silently increase a hard cap', async ({ chat, call }) => {
  await chat('my budget is 400')
  await chat('Is it ₹900?')
  await call('add_to_cart', line('D0001', 2), 'BUDGET')
})

scenario('Hinglish replacement and quantity edit retain the selected line', async ({ chat }) => {
  await chat('order D0001')
  const revised = await chat('dosa ki jagah idli')
  assert.equal(revised.kind, 'preview')
  assert.match(revised.cart.items[0].name, /idli/i)
  const doubled = await chat('isko do kar do')
  assert.equal(doubled.cart.items.length, 1)
  assert.equal(doubled.cart.items[0].quantity, 2)
})

scenario('direct named quantity update leaves other dishes unchanged', async ({ chat }) => {
  await chat('order D0001 and D0005')
  const answer = await chat('change the idli to three')
  assert.equal(answer.cart.items.length, 2)
  assert.equal(answer.cart.items.find((x) => x.id === 'D0005').quantity, 3)
  assert.equal(answer.cart.items.find((x) => x.id === 'D0001').quantity, 1)
})

scenario('a personal allergy on a failed repeat remains active', async ({ chat, call }) => {
  await chat('order D0010')
  assert.equal((await chat('yes')).kind, 'placed')
  const reply = await chat('my usual, I am allergic to peanuts')
  assert.equal(reply.kind, 'refuse')
  await call('add_to_cart', line('D0010'), 'ALLERGEN')
})

scenario('a new disclosure on a clear-cart turn applies to the new basket', async ({ chat, call }) => {
  await chat('order D0015')
  await chat('clear cart, I am allergic to peanuts')
  await call('add_to_cart', line('D0015'), 'ALLERGEN')
})

scenario('an unknown allergen inside a list fails closed', async ({ chat, call }) => {
  await chat('order D0001')
  assert.equal((await chat('no dairy, sesame and peanuts')).kind, 'refuse')
  await call('preview_order', {}, 'UNVERIFIED')
})

test('an edit while the preview streams removes the stale approval from the final event', async () => {
  const h = await harness({ fast: false })
  try {
    const token = await h.fresh(base)
    const res = await h.request('/api/chat', token, { text: 'order D0001' })
    const stream = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let events = '',
      changed = false
    while (true) {
      const part = await stream.read()
      if (part.done) break
      events += part.value
      if (!changed && events.includes('"event":"delta"')) {
        await h.api('/api/cart', token, line('D0005'))
        changed = true
      }
    }
    const last = JSON.parse(events.trim().split('\n').at(-1))
    assert(changed)
    assert.equal(last.kind, 'clarify')
    assert.equal(last.cart.items.length, 2)
    assert.equal(last.prompt_id, undefined)
    assert(!last.choices.includes('Yes'))
    assert.deepEqual((await h.api('/api/orders', token)).orders, [])
  } finally {
    h.close()
  }
})
