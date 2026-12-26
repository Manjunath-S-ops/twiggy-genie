import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness } from '../scripts/harness.js'
import { connect } from '../src/mcp.js'
import { functionsFor, providerFromEnv, sensitive, validatedCall } from '../src/ai.js'
import { postgresOptions } from '../src/database.js'

test('Groq discovery uses actual read-only MCP schemas with a restaurant bound by the planner', async () => {
  const h = await harness()
  const client = await connect(h.port, await h.fresh())
  try {
    const { tools } = await client.listTools()
    assert.deepEqual(
      functionsFor(tools).map((t) => t.function.name),
      ['search_restaurants']
    )
    const allowed = functionsFor(tools, 'R001').map((t) => t.function)
    assert.deepEqual(allowed.map((t) => t.name).sort(), ['get_menu', 'search_restaurants'])
    assert.deepEqual(
      allowed.find((t) => t.name === 'get_menu').parameters.properties.restaurant_id.enum,
      ['R001']
    )
    for (const tool of allowed) {
      assert.equal(tool.parameters.additionalProperties, false)
      assert(!tool.parameters.properties.confirmation_id)
      assert(!tool.parameters.properties.diet)
    }
  } finally {
    await client.close()
    await h.close()
  }
})

test('untrusted tool arguments cannot select writes, another restaurant, owner or approval', () => {
  const entry = (name, args) => ({
    type: 'function',
    function: { name, arguments: JSON.stringify(args) }
  })
  const parse = (name, args, r) => validatedCall({ tool_calls: [entry(name, args)] }, r)
  for (const name of ['place_order', 'add_to_cart', 'cancel_order', 'preview_order', 'other'])
    assert.equal(parse(name, {}), null)
  assert.equal(parse('get_menu', { restaurant_id: 'R007' }, 'R001'), null)
  for (const args of [
    { owner: 'other' },
    { confirmation_id: 'value' },
    { diet: 'nonveg' },
    { min_spice: 5, max_spice: 1 },
    { max_price: -1 }
  ]) {
    assert.equal(parse('search_restaurants', args), null)
  }
  assert.equal(
    validatedCall({ tool_calls: [entry('search_restaurants', {}), entry('place_order', {})] }),
    null
  )
  assert.equal(parse('get_menu', { restaurant_id: 'R001', max_spice: 0 }, 'R001').filters.max_spice, 0)
})

test('disabled or missing provider keys fall back with an accurate trace and real MCP preview', async () => {
  for (const config of [{}, { AI_PROVIDER: 'groq' }]) {
    const h = await harness({ ai: providerFromEnv(config) })
    try {
      const token = await h.fresh()
      const r = await h.chat(token, 'order dosa under 400, no peanuts')
      assert.equal(r.agent.mode, config.AI_PROVIDER ? 'fallback' : 'local')
      if (config.AI_PROVIDER) assert.equal(r.agent.reason, 'missing_key')
      assert.equal(r.kind, 'preview')
      assert(r.calls.includes('search_restaurants') && r.calls.includes('preview_order'))
      assert(r.cart.total < 400)
      assert.equal((await h.chat(token, 'yes')).agent.mode, 'local')
    } finally {
      await h.close()
    }
  }
})

test('legacy extractor without credentials never claims an LLM result', async () => {
  const h = await harness({ ai: providerFromEnv({ AI_PROVIDER: 'extractor' }) })
  try {
    const reply = await h.chat(await h.fresh(), 'something nice')
    assert.equal(reply.agent.mode, 'fallback')
    assert.equal(reply.kind, 'clarify')
    assert.equal(reply.cart.total, 0)
  } finally {
    await h.close()
  }
})

test('provider and database configuration reject unsafe destinations', () => {
  assert.throws(() => providerFromEnv({ AI_PROVIDER: 'extractor', GENIE_URL: 'http://example.org' }))
  assert.throws(() => providerFromEnv({ AI_PROVIDER: 'unknown' }))
  assert(sensitive('Bearer confidential', {}))
  assert(sensitive('token=value', {}))
  assert.throws(() => postgresOptions('postgres://user@host.example/db?sslmode=disable'))
  assert.equal(
    postgresOptions('postgres://user@host.example/db?sslmode=require').ssl.rejectUnauthorized,
    true
  )
  assert.equal(postgresOptions('postgres://user@127.0.0.1/db?sslmode=disable').ssl, false)
})
