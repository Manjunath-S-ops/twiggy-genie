import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { city, allergen, diet, Problem, check } from './catalogue.js'

const str = z.string(),
  num = z.number(),
  bool = z.boolean(),
  integer = num.int()
const rid = str.regex(/^R\d{3}$/),
  did = str.regex(/^D\d{4}$/)
const restaurant = z.object({
  id: rid,
  name: str,
  city: str,
  cuisine: str,
  lat: num,
  lng: num,
  rating: num,
  is_open: bool,
  open_hours: str,
  price_band: integer,
  distance_km: num,
  travel_minutes: integer
})
const dish = z.object({
  id: did,
  restaurant_id: rid,
  name: str,
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: bool,
  spice_level: integer.min(0).max(5),
  allergens: str.array(),
  price: integer,
  prep_minutes: integer,
  rating: num,
  eta_minutes: integer
})
const cart = z.object({
  items: dish.extend({ quantity: integer, subtotal: integer }).array(),
  total: integer,
  revision: integer,
  restaurant: str.nullable(),
  restaurant_id: rid.nullable(),
  city: str,
  address: str,
  eta_minutes: integer,
  travel_minutes: integer,
  distance_km: num,
  budget: integer,
  max_total: integer.optional(),
  checkout_blocked: bool.optional(),
  over_budget: bool,
  requires_second_confirmation: bool
})
const preview = z.object({
  cart,
  confirmation_id: str,
  expires_at: integer,
  stage: integer,
  message: str
})
const order = z.object({
  order_id: str,
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
  placed_at: integer,
  cart
})
const filters = {
  query: str.trim().max(120).optional(),
  diet: diet.optional(),
  veg_only: bool.optional(),
  exclude_allergens: z.array(allergen).max(20).optional(),
  min_price: integer.nonnegative().optional(),
  max_price: integer.nonnegative().optional(),
  min_dish_rating: num.min(0).max(5).optional(),
  max_eta_minutes: integer.nonnegative().optional(),
  min_spice: integer.min(0).max(5).optional(),
  max_spice: integer.min(0).max(5).optional()
}
const expected_revision = integer.nonnegative().optional()
const addLine = z.strictObject({ dish_id: did, quantity: integer.min(1).max(99).optional() })
const mutation = z
  .strictObject({
    dish_id: did.optional(),
    restaurant_id: rid.optional(),
    quantity: integer.min(0).max(99).optional(),
    mode: z.enum(['add', 'set', 'remove', 'replace', 'clear']).optional(),
    replace_dish_id: did.optional(),
    items: z.array(addLine).min(1).max(25).optional(),
    expected_revision
  })
  .refine((a) => {
    if (a.items)
      return (!a.mode || a.mode === 'add') && !a.dish_id && !a.replace_dish_id && a.quantity == null
    if (a.mode === 'clear') return !a.dish_id && !a.replace_dish_id && a.quantity == null
    if (!a.dish_id || (a.mode === 'replace') !== Boolean(a.replace_dish_id)) return false
    return a.mode === 'set' ? a.quantity != null : a.quantity !== 0
  }, 'Supply one dish, a batch of items, or clear. Set needs a quantity. Replace needs both dish IDs.')
  .meta({
    anyOf: [
      { required: ['dish_id'] },
      { required: ['items'] },
      { required: ['mode'], properties: { mode: { const: 'clear' } } }
    ],
    allOf: [
      {
        if: { required: ['mode'], properties: { mode: { const: 'replace' } } },
        then: { required: ['replace_dish_id', 'dish_id'] }
      },
      {
        if: { required: ['mode'], properties: { mode: { const: 'set' } } },
        then: { required: ['quantity', 'dish_id'] },
        else: { properties: { quantity: { minimum: 1 } } }
      }
    ]
  })
// The SDK requires object roots. Publish the conditional fields as JSON Schema
// and check the corresponding concrete object at the server boundary too.
const checkout = z
  .object({
    ...order.partial().shape,
    ...preview.partial().shape,
    cart,
    status: z.enum([...order.shape.status.options, 'CONFIRM_AGAIN'])
  })
  .refine((v) =>
    v.status === 'CONFIRM_AGAIN' ? preview.safeParse(v).success : order.safeParse(v).success
  )
  .meta({
    if: { properties: { status: { const: 'CONFIRM_AGAIN' } } },
    then: { required: ['confirmation_id', 'expires_at', 'stage', 'message'] },
    else: { required: ['order_id', 'placed_at'] }
  })
const tool = (description, shape, output, readOnlyHint = false) => ({
  description,
  input: shape instanceof z.ZodObject ? shape : z.object(shape).strict(),
  output,
  readOnlyHint
})
export const tools = {
  search_restaurants: tool(
    'Search open local restaurants and matching dishes. Profile restrictions always apply. Prices in INR per serving, ETA includes travel. Query accepts a dish, cuisine or restaurant name.',
    {
      ...filters,
      city: city.optional(),
      cuisine: str.trim().max(60).optional(),
      min_rating: num.min(0).max(5).optional(),
      include_closed: bool.optional(),
      limit: integer.min(1).max(20).optional(),
      dishes_per_restaurant: integer.min(1).max(25).optional()
    },
    z.object({
      restaurants: restaurant
        .extend({ min_price: integer, eta_minutes: integer, matching_dishes: dish.array() })
        .array()
    }),
    true
  ),
  get_menu: tool(
    'Get all matching dishes from a local restaurant, respecting the user profile.',
    {
      ...filters,
      restaurant_id: rid
    },
    z.object({ restaurant, dishes: dish.array() }),
    true
  ),
  add_to_cart: tool(
    'Supply dish_id to add (quantity defaults to one), set quantity, remove, or replace replace_dish_id. Alternatively add items [{dish_id, quantity}] atomically from one restaurant. Clear empties the cart and ends its request-specific restrictions. Changes invalidate all previews.',
    mutation,
    cart
  ),
  view_cart: tool(
    'Read the current cart and budget flags. max_total is the hard basket limit if supplied. Resolve checkout_blocked before requesting a preview.',
    {},
    cart,
    true
  ),
  preview_order: tool(
    'Create a single-use preview valid for 5 minutes. Show items, amount, address and ETA and ask for a clear yes before placing.',
    { expected_revision },
    preview
  ),
  place_order: tool(
    'Only after explicit user approval of this exact preview. CONFIRM_AGAIN means no order yet. Ask again and only after a second yes submit the new confirmation_id.',
    {
      confirmation_id: str.min(1).max(160)
    },
    checkout
  ),
  track_order: tool(
    'Read an order owned by this user. Omit order_id to check the latest.',
    { order_id: str.max(80).optional() },
    order,
    true
  ),
  cancel_order: tool('Cancel a placed or accepted order by id.', { order_id: str.min(1).max(80) }, order)
}

export async function execute(store, id, name, params) {
  const spec = tools[name]
  check(Object.hasOwn(tools, name), 'NO_TOOL', 'Unknown tool.', 404)
  const args = spec.input.parse(params)
  return spec.output.parse(await store.handlers[name](id, args))
}

export async function serveMcp(req, res, store, id) {
  const server = new McpServer({ name: 'twiggy', version: '1.0.0' })
  for (const [name, spec] of Object.entries(tools)) {
    server.registerTool(
      name,
      {
        description: spec.description,
        inputSchema: spec.input,
        outputSchema: spec.output,
        annotations: { readOnlyHint: spec.readOnlyHint }
      },
      async (args) => {
        try {
          const value = await execute(store, id, name, args)
          return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value }
        } catch (e) {
          if (!(e instanceof Problem)) throw e
          return {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify({ code: e.code, message: e.message }) }]
          }
        }
      }
    )
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  })
  res.on('close', () => {
    void server.close()
  })
  await server.connect(transport)
  await transport.handleRequest(req, res, req.body)
}

// Always target our own listener, never a host supplied by an incoming request.
export async function connect(port, token) {
  const client = new Client({ name: 'twiggy-genie', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + port + '/mcp'), {
    requestInit: { headers: { authorization: 'Bearer ' + token }, redirect: 'error' }
  })
  await client.connect(transport)
  return client
}
