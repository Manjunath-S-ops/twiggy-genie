import { openDatabase } from './database.js'
import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import {
  check,
  byDish,
  byRestaurant,
  guard,
  travel,
  menuFor,
  search,
  stricterDiet,
  matchesRestrictions
} from './catalogue.js'

const derive = promisify(scrypt)
const secret = () => randomBytes(32).toString('base64url')
const hash = (s) => createHash('sha256').update(s).digest('hex')
const phases = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']
const passwordKey = (password, salt) => derive(password, salt, 64, { N: 32768, maxmem: 64 * 1024 ** 2 })

export function openStore(file, { databaseUrl, ...settings } = {}) {
  const db = openDatabase(file, databaseUrl)
  // Scope every operation to one connection. Writes serialize on the owner's
  // row in PostgreSQL, including checkout and group edits.
  function operation(name, write = false, owned = write) {
    return (...args) =>
      db.use(write, owned ? args[0] : null, (session) => operations(session, settings)[name](...args))
  }
  const read = (name) => operation(name)
  const write = (name) => operation(name, true)
  const unowned = (name) => operation(name, true, false)
  return {
    kind: db.kind,
    ready: db.ready,
    close: db.close,
    create: unowned('create'),
    login: unowned('login'),
    logout: unowned('logout'),
    identify: db.sessionOwner
      ? async (token) => token && db.sessionOwner(hash(token), (settings.now ?? Date.now)())
      : read('identify'),
    profile: read('profile'),
    account: read('account'),
    saveProfile: write('saveProfile'),
    cart: read('cart'),
    history: read('history'),
    conversation: read('conversation'),
    limits: read('limits'),
    restrict: write('restrict'),
    remember: write('remember'),
    reset: write('reset'),
    group: read('group'),
    invite: write('invite'),
    endGroup: write('endGroup'),
    participate: unowned('participate'),
    events: read('events'),
    handlers: {
      search_restaurants: read('search_restaurants'),
      get_menu: read('get_menu'),
      add_to_cart: write('add_to_cart'),
      view_cart: read('cart'),
      preview_order: write('preview_order'),
      place_order: write('place'),
      track_order: (id, a) => read('order')(id, a.order_id),
      cancel_order: (id, a) => write('cancel')(id, a.order_id)
    }
  }
}

function operations({ get, all, run, lock }, { now = Date.now, step = 30000, ttl = 300000 }) {
  const profile = async (id) =>
    JSON.parse((await get('SELECT profile FROM users WHERE id=?', id)).profile)
  const conversation = async (id) =>
    JSON.parse((await get('SELECT conversation FROM users WHERE id=?', id)).conversation) ?? {}
  const remember = async (id, state) =>
    await run('UPDATE users SET conversation=? WHERE id=?', JSON.stringify(state), id)
  const endGroup = async (id) => await run('DELETE FROM invites WHERE owner=?', id)
  const identify = async (token) =>
    token &&
    (await get('SELECT owner FROM sessions WHERE digest=? AND expires>?', hash(token), now()))?.owner
  async function session(id) {
    const token = secret()
    await run('DELETE FROM sessions WHERE expires<=?', now())
    await run('INSERT INTO sessions VALUES(?,?,?)', hash(token), id, now() + 86400000 * 7)
    return { token }
  }
  async function create(p, email = null, password = null) {
    const id = randomUUID(),
      salt = password ? secret() : null
    const key = password ? await passwordKey(password, salt) : null
    check(
      !email || !(await get('SELECT 1 FROM users WHERE email=?', email)),
      'ACCOUNT_EXISTS',
      'Email already registered.',
      409
    )
    await run(
      'INSERT INTO users(id,email,salt,key,profile) VALUES(?,?,?,?,?)',
      id,
      email,
      salt,
      key,
      JSON.stringify(p)
    )
    return await session(id)
  }
  async function login(email, password) {
    const user = await get('SELECT id,salt,key FROM users WHERE email=?', email)
    const actual = await passwordKey(password, user?.salt ?? secret())
    check(user && timingSafeEqual(actual, user.key), 'INVALID_LOGIN', 'Invalid email or password.', 401)
    return await session(user.id)
  }
  async function invalidate(id) {
    await run('DELETE FROM approvals WHERE owner=?', id)
    await run('UPDATE users SET revision=revision+1,conversation=NULL WHERE id=?', id)
  }
  // Cart restrictions outlive conversation state, including resets and group edits.
  const limits = async (id) =>
    JSON.parse((await get('SELECT value FROM cart_limits WHERE owner=?', id))?.value ?? '{}')
  const forgetLimits = async (id) => await run('DELETE FROM cart_limits WHERE owner=?', id)
  async function restrict(id, { filters = {}, cap, priceMention, unverified } = {}) {
    const old = await limits(id)
    const next = {
      diet: stricterDiet(old.diet, filters.diet),
      allergens: [...new Set([...(old.allergens ?? []), ...(filters.exclude_allergens ?? [])])].sort(),
      // Only an explicitly stated new amount can revise an existing hard cap.
      cap: priceMention && old.cap != null ? Math.min(cap, old.cap) : (cap ?? old.cap),
      eta: filters.max_eta_minutes ?? old.eta,
      blocked: old.blocked || unverified || undefined
    }
    if (!next.allergens.length) delete next.allergens
    const value = JSON.stringify(next)
    if (value !== JSON.stringify(old)) {
      await run(
        'INSERT INTO cart_limits VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET value=excluded.value',
        id,
        value
      )
      await invalidate(id)
    }
    return next
  }
  async function effectiveProfile(id) {
    const p = await profile(id),
      l = await limits(id)
    return {
      ...p,
      diet: stricterDiet(p.diet, l.diet),
      allergens: [...new Set([...p.allergens, ...(l.allergens ?? [])])]
    }
  }
  async function constrainedFilters(id, filters) {
    const l = await limits(id)
    return {
      ...filters,
      max_price: Math.min(l.cap ?? Infinity, filters.max_price ?? Infinity),
      max_eta_minutes: Math.min(l.eta ?? Infinity, filters.max_eta_minutes ?? Infinity)
    }
  }
  async function saveProfile(id, p) {
    const old = await profile(id)
    const changed = ['city', 'diet', 'allergens'].some(
      (k) => JSON.stringify(old[k]) !== JSON.stringify(p[k])
    )
    if (changed) {
      await run('DELETE FROM lines WHERE owner=?', id)
      await forgetLimits(id)
    }
    await endGroup(id)
    await invalidate(id)
    await run('UPDATE users SET profile=? WHERE id=?', JSON.stringify(p), id)
    return { profile: p, cart: await cart(id) }
  }
  async function cart(id) {
    // One snapshot and one round trip, including when the basket is empty.
    const records = await all(
      'SELECT u.profile,u.revision,c.value,l.dish,l.qty FROM users u ' +
        'LEFT JOIN cart_limits c ON c.owner=u.id LEFT JOIN lines l ON l.owner=u.id ' +
        'WHERE u.id=? ORDER BY l.rowid',
      id
    )
    const { profile: raw, revision, value } = records[0]
    const p = JSON.parse(raw)
    const rows = records.filter((row) => row.dish != null)
    const r = rows.length ? byRestaurant.get(byDish.get(rows[0].dish).restaurant_id) : null
    const trip = r ? travel(r, p) : { travel_minutes: 0, distance_km: 0 }
    const items = rows.map(({ dish, qty }) => {
      const d = byDish.get(dish)
      return {
        ...d,
        quantity: qty,
        subtotal: d.price * qty,
        eta_minutes: d.prep_minutes + trip.travel_minutes
      }
    })
    const total = items.reduce((s, d) => s + d.subtotal, 0)
    const l = JSON.parse(value ?? '{}')
    const conflict = items.some(
      (d) =>
        !matchesRestrictions(d, {
          diet: l.diet,
          exclude_allergens: l.allergens,
          max_eta_minutes: l.eta
        })
    )
    return {
      items,
      total,
      revision,
      restaurant: r?.name ?? null,
      restaurant_id: r?.id ?? null,
      eta_minutes: Math.max(0, ...items.map((d) => d.eta_minutes)),
      ...trip,
      city: p.city,
      address: p.address,
      budget: p.budget,
      ...(l.cap != null ? { max_total: l.cap } : {}),
      ...(l.blocked || conflict || total > (l.cap ?? Infinity) ? { checkout_blocked: true } : {}),
      over_budget: total > p.budget,
      requires_second_confirmation: total > 2000 || total > p.budget
    }
  }
  async function edit(id, a) {
    const current = await cart(id)
    check(
      a.expected_revision == null || a.expected_revision === current.revision,
      'CART_CHANGED',
      'The cart changed. Please review it again.',
      409
    )
    const mode = a.mode ?? 'add'
    if (mode === 'clear') {
      await run('DELETE FROM lines WHERE owner=?', id)
      await forgetLimits(id)
    } else {
      const p = await effectiveProfile(id)
      for (const line of a.items ?? [a])
        await editLine(id, { restaurant_id: a.restaurant_id, ...line }, p)
      // Commit the whole batch or none of it. Allow removals from a conflicting cart.
      if (mode !== 'remove' && !(mode === 'set' && a.quantity === 0)) await validateCart(id)
    }
    await invalidate(id)
    const next = await cart(id)
    if (current.restaurant_id !== next.restaurant_id) await endGroup(id)
    return next
  }
  async function editLine(id, a, p) {
    const current = await cart(id)
    const mode = a.mode ?? 'add'
    const existing = current.items.find((d) => d.id === a.dish_id)
    if (mode === 'remove' || (mode === 'set' && a.quantity === 0)) {
      check(existing, 'MISSING_ITEM', 'This dish is not in your cart.')
      await run('DELETE FROM lines WHERE owner=? AND dish=?', id, a.dish_id)
    } else {
      const d = byDish.get(a.dish_id)
      const r = guard(d, p)
      if (a.restaurant_id)
        check(a.restaurant_id === r.id, 'WRONG_RESTAURANT', 'Dish and restaurant do not match.')
      if (mode === 'replace') {
        check(
          current.items.some((d) => d.id === a.replace_dish_id),
          'MISSING_ITEM',
          'Choose the item to replace.'
        )
        await run('DELETE FROM lines WHERE owner=? AND dish=?', id, a.replace_dish_id)
      }
      const remaining = await cart(id)
      check(
        !remaining.items.length || remaining.restaurant_id === r.id,
        'MIXED_RESTAURANTS',
        'Your cart has food from another restaurant. Clear it first or choose the same restaurant.'
      )
      const qty =
        (a.quantity ?? 1) +
        (mode === 'set' ? 0 : (remaining.items.find((x) => x.id === d.id)?.quantity ?? 0))
      check(qty >= 1 && qty <= 99, 'BAD_QUANTITY', 'Choose between 1 and 99 portions.')
      await run(
        'INSERT INTO lines(owner,dish,qty) VALUES(?,?,?) ON CONFLICT(owner,dish) DO UPDATE SET qty=excluded.qty',
        id,
        d.id,
        qty
      )
    }
  }
  async function validateCart(id) {
    const c = await cart(id),
      p = await effectiveProfile(id),
      l = await limits(id)
    check(c.items.length, 'EMPTY_CART', 'Your cart is empty.')
    check(
      !l.blocked,
      'UNVERIFIED',
      'I can’t verify that restriction. Clear this cart before starting a new request.'
    )
    for (const d of c.items) guard(d, p)
    check(c.total <= (l.cap ?? Infinity), 'BUDGET', 'This cart exceeds your stated spending limit.')
    check(c.eta_minutes <= (l.eta ?? Infinity), 'ETA', 'This cart exceeds your delivery time limit.')
    return c
  }
  async function invite(id) {
    const c = await validateCart(id)
    const code = secret(),
      expires = now() + 30 * 60000
    const { cap, filters } = (await conversation(id)).plan ?? {}
    await run(
      'INSERT INTO invites VALUES(?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET digest=excluded.digest,restaurant=excluded.restaurant,expires=excluded.expires,restrictions=excluded.restrictions',
      id,
      hash(code),
      c.restaurant_id,
      expires,
      JSON.stringify({ cap, filters })
    )
    return { code, expires }
  }
  // An invitation allows additions only. Never return the host's cart, address or approval.
  async function participate(guest, { code, dish_id, revision }) {
    const host = await get('SELECT owner FROM invites WHERE digest=?', hash(code))
    check(host, 'INVITE_EXPIRED', 'This group link has expired or been closed.', 410)
    await lock(host.owner)
    const link = await get('SELECT * FROM invites WHERE digest=? AND expires>?', hash(code), now())
    check(link, 'INVITE_EXPIRED', 'This group link has expired or been closed.', 410)
    const id = link.owner
    check(id !== guest, 'OWN_INVITE', 'Share this link with a friend to let them add food.')
    const c = await validateCart(id)
    const member = await effectiveProfile(guest)
    const l = await limits(id)
    const { restaurant, dishes } = menuFor(
      byRestaurant.get(link.restaurant),
      await effectiveProfile(id),
      {
        diet: member.diet,
        exclude_allergens: member.allergens,
        max_price: (l.cap ?? Infinity) - c.total,
        max_eta_minutes: l.eta
      }
    )
    const { plan } = await conversation(id)
    const groupLimits = [JSON.parse(link.restrictions), plan].filter(Boolean)
    const available = dishes.filter(
      (dish) =>
        groupLimits.every(
          (limit) =>
            matchesRestrictions(dish, limit.filters) && c.total + dish.price <= (limit.cap ?? Infinity)
        ) && !c.items.some((line) => line.id === dish.id && line.quantity >= 99)
    )
    if (!dish_id) {
      return {
        restaurant: restaurant.name,
        revision: c.revision,
        dishes: available.map(({ id, name, price, veg_type, allergens, spice_level }) => ({
          id,
          name,
          price,
          veg_type,
          allergens,
          spice_level
        }))
      }
    }
    check(
      available.some((d) => d.id === dish_id),
      'UNAVAILABLE',
      'That dish is unavailable for this group.',
      409
    )
    await edit(id, { dish_id, restaurant_id: link.restaurant, expected_revision: revision })
    await remember(id, { plan })
    return { added: dish_id }
  }
  async function issue(id, c, stage) {
    const confirmation_id = secret(),
      expires_at = now() + ttl
    await run(
      'INSERT INTO approvals VALUES(?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET digest=excluded.digest,revision=excluded.revision,expires=excluded.expires,stage=excluded.stage,snapshot=excluded.snapshot',
      id,
      hash(confirmation_id),
      c.revision,
      expires_at,
      stage,
      JSON.stringify(c)
    )
    return {
      cart: c,
      confirmation_id,
      expires_at,
      stage,
      message:
        stage === 2
          ? 'Ask the user again about this total before submitting the new ID.'
          : 'Show this preview and wait for explicit approval before placing.'
    }
  }
  async function place(id, a) {
    const row = await get(
      'SELECT * FROM approvals WHERE owner=? AND digest=?',
      id,
      hash(a.confirmation_id)
    )
    check(
      row && row.expires > now(),
      'INVALID_CONFIRMATION',
      'Preview expired, changed or already used. Request a new preview.',
      409
    )
    const c = await validateCart(id)
    check(
      row.revision === c.revision && row.snapshot === JSON.stringify(c),
      'CART_CHANGED',
      'Please review the changed cart again.',
      409
    )
    if (c.requires_second_confirmation && row.stage === 1) {
      return { status: 'CONFIRM_AGAIN', ...(await issue(id, c, 2)) }
    }
    const oid = randomUUID()
    await run(
      'INSERT INTO orders(id,owner,snapshot,placed,cancelled) VALUES(?,?,?,?,NULL)',
      oid,
      id,
      row.snapshot,
      now()
    )
    await run('DELETE FROM lines WHERE owner=?', id)
    await forgetLimits(id)
    await endGroup(id)
    await invalidate(id)
    return await order(id, oid)
  }
  function project(row) {
    const phase = Math.max(0, Math.min(4, Math.floor((now() - row.placed) / step)))
    return {
      order_id: row.id,
      status: row.cancelled != null ? 'CANCELLED' : phases[phase],
      placed_at: row.placed,
      cart: JSON.parse(row.snapshot)
    }
  }
  async function order(id, oid) {
    const row = oid
      ? await get('SELECT * FROM orders WHERE id=? AND owner=?', oid, id)
      : await get('SELECT * FROM orders WHERE owner=? ORDER BY placed DESC,rowid DESC LIMIT 1', id)
    check(row, 'ORDER_NOT_FOUND', 'No matching order found.', 404)
    return project(row)
  }
  async function cancel(id, oid) {
    const o = await order(id, oid)
    check(
      ['PLACED', 'ACCEPTED'].includes(o.status),
      'CANNOT_CANCEL',
      'Only placed or accepted orders can be cancelled.',
      409
    )
    await run('UPDATE orders SET cancelled=? WHERE owner=? AND id=?', now(), id, oid)
    return await order(id, oid)
  }
  async function history(id) {
    return (
      await all('SELECT * FROM orders WHERE owner=? ORDER BY placed DESC,rowid DESC LIMIT 30', id)
    ).map(project)
  }
  return {
    create,
    login,
    identify,
    profile,
    saveProfile,
    cart,
    history,
    conversation,
    restrict,
    limits,
    remember,
    invite,
    participate,
    endGroup,
    place,
    order,
    cancel,
    logout: (token) => run('DELETE FROM sessions WHERE digest=?', hash(token)),
    account: async (id) => {
      const user = await get('SELECT profile,email FROM users WHERE id=?', id)
      return { profile: JSON.parse(user.profile), email: user.email }
    },
    events: async (token, id) => {
      const user = await get(
        'SELECT u.revision FROM users u JOIN sessions s ON s.owner=u.id WHERE u.id=? AND s.digest=? AND s.expires>?',
        id,
        hash(token),
        now()
      )
      return user ? { orders: await history(id), revision: user.revision } : null
    },
    group: async (id) =>
      (await get('SELECT expires FROM invites WHERE owner=? AND expires>?', id, now())) ?? null,
    reset: async (id) => {
      if (!(await cart(id)).items.length) await forgetLimits(id)
      await invalidate(id)
    },
    add_to_cart: edit,
    search_restaurants: async (id, a) =>
      search(await effectiveProfile(id), await constrainedFilters(id, a)),
    get_menu: async (id, a) =>
      menuFor(
        byRestaurant.get(a.restaurant_id),
        await effectiveProfile(id),
        await constrainedFilters(id, a)
      ),
    preview_order: async (id, a) => {
      const c = await validateCart(id)
      check(
        a.expected_revision == null || a.expected_revision === c.revision,
        'CART_CHANGED',
        'Review your updated cart.',
        409
      )
      return issue(id, c, 1)
    }
  }
}
