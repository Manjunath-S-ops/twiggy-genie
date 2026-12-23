import { DatabaseSync } from 'node:sqlite'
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
  matchesRestrictions
} from './catalogue.js'

const derive = promisify(scrypt)
const secret = () => randomBytes(32).toString('base64url')
const hash = (s) => createHash('sha256').update(s).digest('hex')
const phases = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']
const passwordKey = (password, salt) => derive(password, salt, 64, { N: 32768, maxmem: 64 * 1024 ** 2 })

export function openStore(file, { now = Date.now, step = 30000, ttl = 300000 } = {}) {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000')
  db.exec(
    [
      'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE, salt TEXT, key BLOB, profile TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, conversation TEXT)',
      'CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, owner TEXT REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS lines (owner TEXT REFERENCES users(id) ON DELETE CASCADE, dish TEXT, qty INTEGER CHECK(qty BETWEEN 1 AND 99), PRIMARY KEY(owner,dish))',
      'CREATE TABLE IF NOT EXISTS approvals (owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, digest TEXT NOT NULL, revision INTEGER NOT NULL, expires INTEGER NOT NULL, stage INTEGER NOT NULL, snapshot TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS invites (owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, digest TEXT UNIQUE NOT NULL, restaurant TEXT NOT NULL, expires INTEGER NOT NULL, restrictions TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, owner TEXT REFERENCES users(id), snapshot TEXT NOT NULL, placed INTEGER NOT NULL, cancelled INTEGER)',
      'CREATE INDEX IF NOT EXISTS order_history ON orders(owner,placed DESC)'
    ].join(';')
  )
  const get = (sql, ...args) => db.prepare(sql).get(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const profile = (id) => JSON.parse(get('SELECT profile FROM users WHERE id=?', id).profile)
  const conversation = (id) =>
    JSON.parse(get('SELECT conversation FROM users WHERE id=?', id).conversation) ?? {}
  const remember = (id, state) =>
    run('UPDATE users SET conversation=? WHERE id=?', JSON.stringify(state), id)
  const endGroup = (id) => run('DELETE FROM invites WHERE owner=?', id)
  const identify = (token) =>
    token && get('SELECT owner FROM sessions WHERE digest=? AND expires>?', hash(token), now())?.owner
  function session(id) {
    const token = secret()
    run('DELETE FROM sessions WHERE expires<=?', now())
    run('INSERT INTO sessions VALUES(?,?,?)', hash(token), id, now() + 86400000 * 7)
    return { token }
  }
  async function create(p, email = null, password = null) {
    const id = randomUUID(),
      salt = password ? secret() : null
    const key = password ? await passwordKey(password, salt) : null
    return atomic(() => {
      check(
        !email || !get('SELECT 1 FROM users WHERE email=?', email),
        'ACCOUNT_EXISTS',
        'Email already registered.',
        409
      )
      run(
        'INSERT INTO users(id,email,salt,key,profile) VALUES(?,?,?,?,?)',
        id,
        email,
        salt,
        key,
        JSON.stringify(p)
      )
      return session(id)
    })
  }
  async function login(email, password) {
    const user = get('SELECT id,salt,key FROM users WHERE email=?', email)
    const actual = await passwordKey(password, user?.salt ?? secret())
    check(user && timingSafeEqual(actual, user.key), 'INVALID_LOGIN', 'Invalid email or password.', 401)
    return session(user.id)
  }
  function invalidate(id) {
    run('DELETE FROM approvals WHERE owner=?', id)
    run('UPDATE users SET revision=revision+1,conversation=NULL WHERE id=?', id)
  }
  function saveProfile(id, p) {
    return atomic(() => {
      const old = profile(id)
      const changed = ['city', 'diet', 'allergens'].some(
        (k) => JSON.stringify(old[k]) !== JSON.stringify(p[k])
      )
      if (changed) run('DELETE FROM lines WHERE owner=?', id)
      endGroup(id)
      invalidate(id)
      run('UPDATE users SET profile=? WHERE id=?', JSON.stringify(p), id)
      return { profile: p, cart: cart(id) }
    })
  }
  function cart(id) {
    const { profile: raw, revision } = get('SELECT profile,revision FROM users WHERE id=?', id)
    const p = JSON.parse(raw)
    const rows = all('SELECT dish,qty FROM lines WHERE owner=? ORDER BY rowid', id)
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
      over_budget: total > p.budget,
      requires_second_confirmation: total > 2000 || total > p.budget
    }
  }
  function edit(id, a) {
    const p = profile(id)
    const current = cart(id)
    check(
      a.expected_revision == null || a.expected_revision === current.revision,
      'CART_CHANGED',
      'The cart changed. Please review it again.',
      409
    )
    const mode = a.mode ?? 'add'
    const existing = current.items.find((d) => d.id === a.dish_id)
    if (mode === 'clear') run('DELETE FROM lines WHERE owner=?', id)
    else if (mode === 'remove' || (mode === 'set' && a.quantity === 0)) {
      check(existing, 'MISSING_ITEM', 'This dish is not in your cart.')
      run('DELETE FROM lines WHERE owner=? AND dish=?', id, a.dish_id)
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
        run('DELETE FROM lines WHERE owner=? AND dish=?', id, a.replace_dish_id)
      }
      const remaining = cart(id)
      check(
        !remaining.items.length || remaining.restaurant_id === r.id,
        'MIXED_RESTAURANTS',
        'Your cart has food from another restaurant. Clear it first or choose the same restaurant.'
      )
      const qty =
        (a.quantity ?? 1) +
        (mode === 'set' ? 0 : (remaining.items.find((x) => x.id === d.id)?.quantity ?? 0))
      check(qty >= 1 && qty <= 99, 'BAD_QUANTITY', 'Choose between 1 and 99 portions.')
      run('INSERT OR REPLACE INTO lines VALUES(?,?,?)', id, d.id, qty)
    }
    invalidate(id)
    const next = cart(id)
    if (current.restaurant_id !== next.restaurant_id) endGroup(id)
    return next
  }
  function validateCart(id) {
    const c = cart(id),
      p = profile(id)
    check(c.items.length, 'EMPTY_CART', 'Your cart is empty.')
    for (const d of c.items) guard(d, p)
    return c
  }
  function invite(id) {
    return atomic(() => {
      const c = validateCart(id)
      const code = secret(),
        expires = now() + 30 * 60000
      const { cap, filters } = conversation(id).plan ?? {}
      run(
        'INSERT OR REPLACE INTO invites VALUES(?,?,?,?,?)',
        id,
        hash(code),
        c.restaurant_id,
        expires,
        JSON.stringify({ cap, filters })
      )
      return { code, expires }
    })
  }
  // An invitation allows additions only. Never return the host's cart, address or approval.
  function participate(guest, { code, dish_id, revision }) {
    return atomic(() => {
      const link = get('SELECT * FROM invites WHERE digest=? AND expires>?', hash(code), now())
      check(link, 'INVITE_EXPIRED', 'This group link has expired or been closed.', 410)
      const id = link.owner
      check(id !== guest, 'OWN_INVITE', 'Share this link with a friend to let them add food.')
      const c = validateCart(id)
      const member = profile(guest)
      const { restaurant, dishes } = menuFor(byRestaurant.get(link.restaurant), profile(id), {
        diet: member.diet,
        exclude_allergens: member.allergens
      })
      const { plan } = conversation(id)
      const limits = [JSON.parse(link.restrictions), plan].filter(Boolean)
      const available = dishes.filter(
        (dish) =>
          limits.every(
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
      edit(id, { dish_id, restaurant_id: link.restaurant, expected_revision: revision })
      remember(id, { plan })
      return { added: dish_id }
    })
  }
  function issue(id, c, stage) {
    const confirmation_id = secret(),
      expires_at = now() + ttl
    run(
      'INSERT OR REPLACE INTO approvals VALUES(?,?,?,?,?,?)',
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
  function place(id, a) {
    const row = get('SELECT * FROM approvals WHERE owner=? AND digest=?', id, hash(a.confirmation_id))
    check(
      row && row.expires > now(),
      'INVALID_CONFIRMATION',
      'Preview expired, changed or already used. Request a new preview.',
      409
    )
    const c = validateCart(id)
    check(
      row.revision === c.revision && row.snapshot === JSON.stringify(c),
      'CART_CHANGED',
      'Please review the changed cart again.',
      409
    )
    if (c.requires_second_confirmation && row.stage === 1) {
      return { status: 'CONFIRM_AGAIN', ...issue(id, c, 2) }
    }
    const oid = randomUUID()
    run('INSERT INTO orders VALUES(?,?,?,?,NULL)', oid, id, row.snapshot, now())
    run('DELETE FROM lines WHERE owner=?', id)
    endGroup(id)
    invalidate(id)
    return order(id, oid)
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
  function order(id, oid) {
    const row = oid
      ? get('SELECT * FROM orders WHERE id=? AND owner=?', oid, id)
      : get('SELECT * FROM orders WHERE owner=? ORDER BY placed DESC,rowid DESC LIMIT 1', id)
    check(row, 'ORDER_NOT_FOUND', 'No matching order found.', 404)
    return project(row)
  }
  function cancel(id, oid) {
    const o = order(id, oid)
    check(
      ['PLACED', 'ACCEPTED'].includes(o.status),
      'CANNOT_CANCEL',
      'Only placed or accepted orders can be cancelled.',
      409
    )
    run('UPDATE orders SET cancelled=? WHERE owner=? AND id=?', now(), id, oid)
    return order(id, oid)
  }
  const handlers = {
    search_restaurants: (id, a) => search(profile(id), a),
    get_menu: (id, a) => menuFor(byRestaurant.get(a.restaurant_id), profile(id), a),
    add_to_cart: (id, a) => atomic(() => edit(id, a)),
    view_cart: cart,
    preview_order: (id, a) =>
      atomic(() => {
        const c = validateCart(id)
        check(
          a.expected_revision == null || a.expected_revision === c.revision,
          'CART_CHANGED',
          'Review your updated cart.',
          409
        )
        return issue(id, c, 1)
      }),
    place_order: (id, a) => atomic(() => place(id, a)),
    track_order: (id, a) => order(id, a.order_id),
    cancel_order: (id, a) => atomic(() => cancel(id, a.order_id))
  }
  return {
    create,
    login,
    identify,
    profile,
    saveProfile,
    handlers,
    cart,
    logout: (token) => run('DELETE FROM sessions WHERE digest=?', hash(token)),
    account: (id) => ({
      profile: profile(id),
      email: get('SELECT email FROM users WHERE id=?', id).email
    }),
    history: (id) =>
      all('SELECT * FROM orders WHERE owner=? ORDER BY placed DESC,rowid DESC LIMIT 30', id).map(
        project
      ),
    conversation,
    remember,
    invite,
    participate,
    endGroup,
    group: (id) => get('SELECT expires FROM invites WHERE owner=? AND expires>?', id, now()) ?? null,
    reset: (id) => atomic(() => invalidate(id)),
    close: () => db.close()
  }
}
