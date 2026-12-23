import express from 'express'
import { rateLimit } from 'express-rate-limit'
import helmet from 'helmet'
import { z } from 'zod'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { check, Problem, profileSchema } from './catalogue.js'
import { openStore } from './store.js'
import { execute, serveMcp } from './mcp.js'
import { turn } from './genie.js'

const email = z.string().trim().email().max(254).toLowerCase()
const password = z.string().min(8).max(128)
const credentials = z.object({ email, password })
const cookie = 'twiggy_session'
const sessionOptions = {
  httpOnly: true,
  sameSite: 'strict',
  secure: process.env.COOKIE_SECURE === 'true',
  maxAge: 7 * 86400000
}
const authLimit = () =>
  rateLimit({ windowMs: 60000, limit: 30, standardHeaders: true, legacyHeaders: false })
const parseQuery = (q) =>
  Object.fromEntries(
    Object.entries(q).map(([k, v]) => [
      k,
      k === 'exclude_allergens'
        ? String(v).split(',')
        : /^\d+(\.\d+)?$/.test(v)
          ? Number(v)
          : v === 'true'
            ? true
            : v === 'false'
              ? false
              : v
    ])
  )

export function createApp({ file = ':memory:', fast = false, ...settings } = {}) {
  const store = openStore(file, settings)
  const app = express()
  if (process.env.RENDER === 'true') app.set('trust proxy', 1)
  const active = new Set()
  app.disable('x-powered-by')
  app.use(helmet({ contentSecurityPolicy: { directives: { 'upgrade-insecure-requests': null } } }))
  app.get('/health', (_req, res) => res.json({ ok: true }))
  app.use(express.static('public'))
  app.get('/icons.js', (_req, res) =>
    res.sendFile(resolve('node_modules/lucide/dist/umd/lucide.min.js'))
  )
  for (const family of ['dm-sans', 'manrope']) {
    app.get('/' + family + '.woff2', (_req, res) =>
      res.sendFile(
        resolve(
          'node_modules/@fontsource-variable/' + family + '/files/' + family + '-latin-wght-normal.woff2'
        )
      )
    )
  }
  app.use(express.json({ limit: '32kb' }))
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    const origin = req.get('origin')
    if (
      origin &&
      origin !== process.env.PUBLIC_ORIGIN &&
      !['https://' + req.get('host'), 'http://' + req.get('host')].includes(origin)
    )
      return res.status(403).json({ error: 'Origin not allowed.' })
    next()
  })
  function browserSession(req) {
    return req
      .get('cookie')
      ?.split(/;\s*/)
      .find((c) => c.startsWith(cookie + '='))
      ?.slice(cookie.length + 1)
  }
  app.get('/api/session', (req, res) => {
    const id = store.identify(browserSession(req))
    res.json(id ? store.account(id) : null)
  })
  function authenticate(req, res, next) {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.get('authorization'))?.[1]
    const token =
      bearer ??
      (req.route?.path === '/mcp' || req.get('authorization') ? undefined : browserSession(req))
    const id = store.identify(token)
    if (!id)
      return res
        .set('WWW-Authenticate', 'Bearer realm="twiggy"')
        .status(401)
        .json({ error: 'Valid bearer token required.' })
    req.user = id
    req.token = token
    next()
  }
  app.all('/mcp', authenticate, async (req, res) => {
    if (req.method !== 'POST') return res.set('Allow', 'POST').sendStatus(405)
    await serveMcp(req, res, store, req.user)
  })
  const issue = (res, { token }) => res.cookie(cookie, token, sessionOptions).json({ token })
  app.post('/api/eval/token', rateLimit({ windowMs: 60000, limit: 200 }), async (req, res) => {
    res.json(await store.create(profileSchema.parse(req.body)))
  })
  app.post('/api/guest', authLimit(), async (_req, res) => {
    const p = profileSchema.parse({ city: 'Bengaluru', diet: 'veg' })
    issue(res, await store.create(p))
  })
  app.post('/api/signup', authLimit(), async (req, res) => {
    const { email, password } = credentials.parse(req.body)
    const p = profileSchema.parse(req.body.profile ?? req.body)
    issue(res, await store.create(p, email, password))
  })
  app.post('/api/login', authLimit(), async (req, res) => {
    const { email, password } = credentials.parse(req.body)
    issue(res, await store.login(email, password))
  })
  app.use('/api', authenticate)
  app.post('/api/logout', (req, res) => {
    store.logout(req.token)
    res
      .clearCookie(cookie, { httpOnly: true, sameSite: 'strict', secure: sessionOptions.secure })
      .json({ ok: true })
  })
  app.get('/api/profile', (req, res) => res.json(store.account(req.user)))
  app.put('/api/profile', (req, res) =>
    res.json(store.saveProfile(req.user, profileSchema.parse(req.body)))
  )
  app.get('/api/orders', (req, res) => res.json({ orders: store.history(req.user) }))
  const inviteCode = z.string().regex(/^[\w-]{43}$/)
  const groupLimit = rateLimit({ windowMs: 60000, limit: 60, keyGenerator: (req) => req.user })
  app.get('/api/group', (req, res) => res.json(store.group(req.user)))
  app.post('/api/group', groupLimit, (req, res) => res.json(store.invite(req.user)))
  app.delete('/api/group', (req, res) => {
    store.endGroup(req.user)
    res.json({ ok: true })
  })
  app.post('/api/group/menu', groupLimit, (req, res) => {
    const input = z.strictObject({ code: inviteCode }).parse(req.body)
    res.json(store.participate(req.user, input))
  })
  app.post('/api/group/add', groupLimit, (req, res) => {
    const input = z
      .strictObject({
        code: inviteCode,
        dish_id: z.string().regex(/^D\d{4}$/),
        revision: z.number().int().nonnegative()
      })
      .parse(req.body)
    res.json(store.participate(req.user, input))
  })
  const route =
    (name, params = (req) => req.body ?? {}) =>
    (req, res) =>
      res.json(execute(store, req.user, name, params(req)))
  app.get(
    '/api/restaurants',
    route('search_restaurants', (req) => parseQuery(req.query))
  )
  app.get(
    '/api/restaurants/:restaurant_id/menu',
    route('get_menu', (req) => ({ ...parseQuery(req.query), ...req.params }))
  )
  app.get('/api/cart', route('view_cart'))
  app.post('/api/cart', route('add_to_cart'))
  app.delete(
    '/api/cart',
    route('add_to_cart', () => ({ mode: 'clear' }))
  )
  app.post('/api/orders/preview', route('preview_order'))
  app.post('/api/orders', route('place_order'))
  app.get(
    '/api/orders/:order_id',
    route('track_order', (req) => req.params)
  )
  app.post(
    '/api/orders/:order_id/cancel',
    route('cancel_order', (req) => req.params)
  )
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' })
    res.flushHeaders()
    let previous = '',
      counter = 0
    function publish() {
      if (!store.identify(req.token)) return res.end()
      const orders = store.history(req.user)
      const revision = store.cart(req.user).revision
      const fingerprint = JSON.stringify([revision, orders.map((o) => [o.order_id, o.status])])
      if (previous !== fingerprint) {
        previous = fingerprint
        res.write('data: ' + JSON.stringify({ orders, revision }) + '\n\n')
      } else if (++counter % 15 === 0) res.write(': keepalive\n\n')
    }
    const timer = setInterval(publish, fast ? 50 : 1000)
    res.on('close', () => clearInterval(timer))
    publish()
  })
  app.post('/api/chat/reset', (req, res) => {
    check(!active.has(req.user), 'BUSY', 'Wait for the current reply.', 409)
    store.reset(req.user)
    res.json({ ok: true })
  })
  app.post('/api/chat', rateLimit({ windowMs: 60000, limit: 120 }), async (req, res) => {
    const text = z.string().trim().min(1).max(800).parse(req.body?.text)
    const promptId = z.uuid().nullish().parse(req.body?.prompt_id)
    const id = req.user
    check(!active.has(id), 'BUSY', 'Wait for the current reply.', 409)
    active.add(id)
    res.set({ 'Content-Type': 'application/x-ndjson', 'X-Accel-Buffering': 'no' })
    res.flushHeaders()
    const emit = (value) => res.write(JSON.stringify(value) + '\n')
    try {
      const result = await turn({
        store,
        id,
        token: req.token,
        port: req.socket.localPort,
        text,
        promptId,
        emit
      })
      for (const chunk of result.message.match(/\S+\s*/g) ?? []) {
        emit({ event: 'delta', text: chunk })
        if (!fast) await sleep(20)
      }
      emit({ event: 'done', ...result, cart: store.cart(id) })
    } catch (error) {
      console.error('Chat error:', error.message)
      emit({
        event: 'error',
        message: 'Connection interrupted. Review your cart and orders before retrying.'
      })
    } finally {
      active.delete(id)
      res.end()
    }
  })
  app.use((_req, res) => res.status(404).json({ error: 'Route not found.' }))
  app.use((error, req, res, _next) => {
    if (res.headersSent) return res.end()
    if (error instanceof Problem)
      return res.status(error.status).json({ code: error.code, error: error.message })
    if (error instanceof z.ZodError)
      return res.status(400).json({
        code: 'INVALID_INPUT',
        error: error.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', ')
      })
    if (error.type === 'entity.parse.failed' || error.status === 413)
      return res.status(error.status).json({ error: 'Invalid request body.' })
    console.error(error.message)
    res.status(500).json({ error: 'Something went wrong.' })
  })
  return { app, store }
}
