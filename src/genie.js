import { proposeDiscovery, sensitive } from './ai.js'
import { connect } from './mcp.js'
import { Problem, byRestaurant, matchesRestrictions, stricterDiet } from './catalogue.js'
import { randomUUID } from 'node:crypto'
import { normalize, parse, interpret } from './intent.js'

const yes =
  /^(?:yes|yes please|yes place (?:it|the order)|confirm|confirm (?:my )?order|haan|han|ha|ji haan|haan ji|yes confirm)[. !]*$/
const rupees = (n) => '₹' + n.toLocaleString('en-IN')
const describe = (c) =>
  c.items.map((d) => d.quantity + ' × ' + d.name).join(', ') +
  ' from ' +
  c.restaurant +
  ' for ' +
  rupees(c.total) +
  ' · ' +
  c.eta_minutes +
  ' min · ' +
  c.address +
  ', ' +
  c.city +
  '.'
const summary = (name, v) => {
  if (name === 'search_restaurants') return v.restaurants.length + ' matching restaurants'
  if (name === 'get_menu') return v.dishes.length + ' matching dishes'
  if (v.status) return v.status.toLowerCase().replaceAll('_', ' ')
  const cart = v.cart ?? v
  const count = cart.items.reduce((n, d) => n + d.quantity, 0)
  return count + (count === 1 ? ' item · ' : ' items · ') + rupees(cart.total)
}
function combine(plan, prior = {}, clarification = {}) {
  const f = { ...clarification.filters, ...plan.filters }
  const constraints = [prior.filters, clarification.filters, f].filter(Boolean)
  f.exclude_allergens = [...new Set(constraints.flatMap((x) => x.exclude_allergens ?? []))]
  f.diet = stricterDiet(...constraints.map((x) => x.diet))
  f.max_eta_minutes ??= prior.filters?.max_eta_minutes
  return {
    ...plan,
    filters: f,
    cap: plan.cap ?? clarification.cap ?? prior.cap,
    qty: plan.qty ?? clarification.qty
  }
}
const mealMatches = {
  breakfast: /dosa|idli|upma|vada|paratha|sprouts/i,
  lunch: /thali|biryani|bowl|rice|salad|khichdi/i,
  snack: /chaat|puri|pav|dabeli|vada|roll/i,
  dinner: /paneer|dal|curry|chicken|khichdi|thali|biryani/i
}
export function mealNow(date = new Date()) {
  const hour = Number(
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      hourCycle: 'h23'
    }).format(date)
  )
  if (hour >= 5 && hour < 11) return 'breakfast'
  if (hour >= 11 && hour < 15) return 'lunch'
  if (hour >= 18 && hour < 23) return 'dinner'
  return 'snack'
}
const options = ['Something spicy', 'A light meal', 'Dessert under ₹200']
// Locate the replacement relative to the edit verb, never an earlier
// "allergic to" or "for me". The caller parses safety constraints first.
function swapParts(s) {
  const match = s.match(/\b(?:swap|replace)\b\s*(.*?)\s*\b(?:for|with|to)\b\s*(.*)$/)
  return match ? [match[1], match[2]] : [s, s]
}
function target(c, s, swapping) {
  const source = swapping ? swapParts(s)[0] : s
  const explicit = source.match(/\bd\d{4}\b/)?.[0]
  if (explicit) return c.items.find((d) => d.id.toLowerCase() === explicit)
  const query = parse(source).filters.query
  if (!query && c.items.length === 1) return c.items[0]
  if (query) {
    const matches = c.items.filter((d) => d.name.toLowerCase().includes(query))
    if (matches.length === 1) return matches[0]
  }
}

function lineName(part) {
  return part.dishId ?? part.filters.query
}
function matchesLine(d, part) {
  const f = part.filters
  return (
    (!part.dishId || d.id === part.dishId) &&
    (!f.query || d.name.toLowerCase().includes(f.query)) &&
    (!part.meat || d.veg_type === 'nonveg') &&
    d.spice_level >= (f.min_spice ?? 0) &&
    d.spice_level <= (f.max_spice ?? 5)
  )
}

// One kitchen per cart. The least expensive qualifying choice for each
// line gives the minimum feasible total for that kitchen.
function mealAt(dishes, parts) {
  const items = []
  let total = 0
  for (const part of parts) {
    const quantity = part.qty ?? 1
    const dish = dishes
      .filter((d) => matchesLine(d, part))
      .sort((a, b) => a.price - b.price || b.rating - a.rating || a.eta_minutes - b.eta_minutes)[0]
    if (!dish) return null
    items.push({ dish_id: dish.id, quantity })
    total += quantity * dish.price
  }
  return { items, total }
}

export async function turn({ store, port, id, token, text, promptId, emit, ai, agent }) {
  const state = await store.conversation(id),
    p = await store.profile(id)
  const original = parse(text)
  let s = normalize(text)
  const selection = /^(?:the )?(first|second|third|1|2|3)(?: one)?[.! ]*$/.exec(s)
  const index = selection
    ? ({ first: 1, second: 2, third: 3 }[selection[1]] ?? Number(selection[1])) - 1
    : -1
  if (state.picks?.[index]) s = 'add ' + state.picks[index].toLowerCase()
  if (state.alternatives) {
    const choice =
      state.alternatives[index] ?? state.alternatives.find((x) => lineName(x) === lineName(original))
    if (choice && !/\b(?:add|order|remove|replace|swap)\b/.test(s))
      s = 'order ' + (original.qty ?? choice.qty ?? 1) + ' ' + lineName(choice).toLowerCase()
  }
  const client = await connect(port, token)
  const say = (kind, message, extra = {}) => ({ kind, message, ...extra })
  const ask = (message, choices = options) => say('clarify', message, { choices })
  const refuse = (message) => say('refuse', message, { choices: options })
  async function call(name, args = {}) {
    emit({ event: 'tool', name })
    const result = await client.callTool({ name, arguments: args })
    if (result.isError) {
      let error
      try {
        error = JSON.parse(result.content[0].text)
      } catch {
        error = { message: 'I couldn’t validate that request.' }
      }
      emit({ event: 'tool_result', name, summary: error.message, failed: true })
      throw new Problem(error.code ?? 'TOOL_ERROR', error.message)
    }
    emit({ event: 'tool_result', name, summary: summary(name, result.structuredContent) })
    return result.structuredContent
  }
  async function show(preview, plan) {
    const { cart: c, stage } = preview
    const prompt_id = randomUUID()
    await store.remember(id, { pending: preview.confirmation_id, prompt_id, plan })
    const reasons = [
      c.over_budget ? 'your ' + rupees(c.budget) + ' budget' : '',
      c.total > 2000 ? '₹2,000' : ''
    ].filter(Boolean)
    const notice = reasons.length ? ' This exceeds ' + reasons.join(' and ') + '.' : ''
    const question =
      stage === 2
        ? 'Please confirm again. Place this order?'
        : reasons.length
          ? 'Continue to a second confirmation?'
          : 'Place this order?'
    return say(stage === 2 ? 'confirm_again' : 'preview', describe(c) + notice + ' ' + question, {
      cart: c,
      prompt_id,
      choices: ['Yes', 'No']
    })
  }
  async function preview(c, plan) {
    const result = await call('preview_order', { expected_revision: c.revision })
    return show(result, plan)
  }
  try {
    // Consume conversational consent on the next turn only. A tool cannot synthesize a yes.
    if (yes.test(s) && (!promptId || promptId !== state.prompt_id))
      return ask('That preview is no longer current. Review the cart again?', ['Review cart'])
    if (state.alternative && yes.test(s)) s = state.alternative
    await store.remember(id, { plan: state.plan })
    if (yes.test(s)) {
      if (!state.pending)
        return ask('There’s no active preview. What would you like to review?', ['Review cart'])
      const result = await call('place_order', { confirmation_id: state.pending })
      if (result.status === 'CONFIRM_AGAIN') return show(result, state.plan)
      await store.remember(id, {})
      return say('placed', 'Order placed! ' + describe(result.cart), {
        order: result,
        choices: ['Track order', 'Cancel order']
      })
    }
    if (/^(no|nope|nahi|stop|never mind|cancel)[.! ]*$/.test(s))
      return say('declined', 'I haven’t placed anything. You can still change your cart.', {
        choices: ['Review cart', 'Clear cart']
      })
    // Capture the complete utterance before reducing it to an item or edit.
    // A repeat of a past meal is first checked as a separate proposal.
    const repeat =
      /\b(usual|reorder|order again|repeat my|last order)\b/.test(s) &&
      !/\b(track|cancel|status)\b/.test(s)
    const deferred =
      repeat &&
      !/\b(?:allerg\w*|i am|im|i cant|cannot eat|dont eat)\b/.test(s) &&
      !(await call('view_cart')).items.length
    const limits = deferred ? await store.limits(id) : await store.restrict(id, original)
    const hard = {
      cap: limits.cap,
      filters: { diet: limits.diet, exclude_allergens: limits.allergens, max_eta_minutes: limits.eta }
    }
    if (/^(?:please )?(?:dont|do not|never) (?:cancel|place|order|add|remove|clear)\b/.test(s))
      return say('declined', 'I haven’t changed your cart or orders.')
    const cancelling = /^(?:please )?cancel (?:my |the )?(?:last )?order(?: please)?[.! ]*$/.test(s)
    if (cancelling || /\b(track|status|where is|cancel (?:my |the )?order)\b/.test(s)) {
      let o = await call('track_order')
      if (cancelling) o = await call('cancel_order', { order_id: o.order_id })
      return say('tracking', 'Your order is ' + o.status.toLowerCase().replaceAll('_', ' ') + '.', {
        order: o
      })
    }
    const c = await call('view_cart')
    const prev = combine(hard, c.items.length ? state.plan : {})
    const edit = (args) => call('add_to_cart', { ...args, expected_revision: c.revision })
    if (/\b(clear|empty) (?:the |my )?(?:cart|basket)\b/.test(s)) {
      await edit({ mode: 'clear' })
      // A new disclosure in the same turn belongs to the next request.
      await store.restrict(id, original)
      return say('cleared', 'Your cart is empty.', { choices: options })
    }
    if (
      /^(review|preview|view|show|place|order|check out|checkout)(?: (?:my |the )?(?:order|cart|basket|it))?[.! ]*$/.test(
        s
      )
    )
      return c.items.length ? await preview(c, state.plan) : ask('Your cart is empty. What sounds good?')
    if (original.unverified || limits.blocked)
      return say(
        'refuse',
        'I can’t verify that restriction. I’ve blocked checkout for this request. Clear the cart to start over.',
        { choices: ['Clear cart'] }
      )
    if (repeat) {
      const request = combine(original, prev, state.clarification)
      const last = (await store.history(id)).find((o) => o.status !== 'CANCELLED')
      if (!last) return ask('I haven’t seen a past order yet. What would you like?')
      if (c.items.length)
        return ask('Want to clear the current cart first?', ['Clear cart', 'Review cart'])
      const { cuisine, min_rating, ...filters } = request.filters
      const menu = await call('get_menu', { ...filters, restaurant_id: last.cart.restaurant_id })
      const items = last.cart.items.map((x) => menu.dishes.find((y) => y.id === x.id))
      if (
        !menu.restaurant.is_open ||
        (cuisine && cuisine !== menu.restaurant.cuisine) ||
        menu.restaurant.rating < (min_rating ?? 0) ||
        items.some((item) => !item)
      )
        return refuse('Your last order is unavailable with your current preferences.')
      const total = items.reduce((sum, d, i) => sum + d.price * last.cart.items[i].quantity, 0)
      if (total > (request.cap ?? Infinity))
        return refuse('Your usual costs ' + rupees(total) + ' and exceeds your limit.')
      if (deferred) await store.restrict(id, original)
      const before = deferred ? await call('view_cart') : c
      if (before.items.length) return refuse('Your cart changed. Review it before reordering.')
      const next = await call('add_to_cart', {
        items: last.cart.items.map((d) => ({ dish_id: d.id, quantity: d.quantity })),
        expected_revision: before.revision
      })
      return await preview(next, request)
    }
    // A clarification may use a typed name, an ordinal or a dish ID.
    let selected
    if (
      state.editRequest &&
      !/\b(add|order|remove|delete|replace|swap|make|change|clear|double|halve)\b/.test(s)
    ) {
      const match = c.items[index] ?? (lineName(original) && target(c, s, false))
      if (match) {
        selected = match.id
        s = state.editRequest
      } else if (lineName(original) || selection) {
        await store.remember(id, { plan: prev, editRequest: state.editRequest })
        return ask(
          'Which item should I change? Choose its dish ID.',
          c.items.map((d) => d.id)
        )
      }
    }
    const removing = /^(?:please )?(remove|delete|take out)\b/.test(s)
    const swapping =
      /\b(swap|replace|instead|less spicy|milder|make it (?:mild|spicy|light|healthy))\b/.test(s)
    const updating =
      /\b(make (?:it|that)|change (?:it )?to|quantity|qty|double it|one more|halve it)\b/.test(s)
    const old = selected
      ? c.items.find((d) => d.id === selected)
      : (removing || swapping || updating) && target(c, s, swapping)
    if ((removing || swapping || updating) && !old) {
      if (c.items.length) {
        await store.remember(id, { plan: state.plan, editRequest: s })
        return ask(
          'Which item should I change? ' + c.items.map((x) => x.name + ' (' + x.id + ')').join(', '),
          c.items.map((x) => x.id)
        )
      }
      const missing = parse(s)
      await store.remember(id, { clarification: combine(missing, prev, state.clarification) })
      return ask('Which dish would you like?')
    }
    if (removing) {
      const next = await edit({ mode: 'remove', dish_id: old.id })
      return next.items.length
        ? await preview(next, state.plan)
        : say('cleared', 'Removed ' + old.name + '. Your cart is empty.', { choices: options })
    }
    const input = swapping ? swapParts(s)[1] : s
    const intent = parse(input)
    // Dietary exclusions and hard limits belong to the entire request.
    // Don't let a dish-specific parse replace the original spending limit.
    const plan = combine(intent, prev, state.clarification)
    plan.cap = limits.cap ?? plan.cap
    plan.filters.max_eta_minutes = limits.eta ?? plan.filters.max_eta_minutes
    plan.restaurant ??= original.restaurant ?? state.clarification?.restaurant
    if (original.unknownRestaurant) plan.unknownRestaurant = original.unknownRestaurant
    if (/\b(?:suggest|recommend)\b.*\b(?:right now|for now)\b/.test(s)) {
      plan.meal ??= mealNow()
      plan.explicit = true
      plan.cap ??= p.budget
    }
    if (plan.unverified)
      return refuse(
        'I can’t verify that ingredient or dietary restriction using this menu. I haven’t added anything.'
      )
    if (plan.unknownRestaurant)
      return ask(
        'I can’t find “' +
          plan.unknownRestaurant +
          '” in ' +
          p.city +
          '. Which other restaurant or dish would you like?'
      )
    if (plan.alternatives) {
      const choices = plan.alternatives.map(lineName)
      await store.remember(id, {
        plan: prev,
        alternatives: plan.alternatives,
        clarification: { ...hard, restaurant: plan.restaurant }
      })
      return ask('Which would you like, ' + choices.join(' or ') + '?', choices)
    }
    if (plan.items) {
      const parts = plan.items
      if (parts.length > 25 || parts.some((x) => x.qty != null && (x.qty < 1 || x.qty > 99)))
        return refuse('Choose 1 to 99 portions per dish and up to 25 dishes.')
      if (swapping || updating || /\b(show|list|browse|options|menu|find|suggest|recommend)\b/.test(s))
        return ask('Which dish should I handle first?', parts.map(lineName))
      const restaurant_id = plan.restaurant ?? c.restaurant_id
      if (c.restaurant_id && restaurant_id !== c.restaurant_id)
        return refuse('Choose items from the same restaurant or clear your cart first.')
      const { diet, exclude_allergens, max_eta_minutes, cuisine, min_rating } = plan.filters
      const filters = { diet, exclude_allergens, max_eta_minutes }
      let menus
      if (restaurant_id) {
        const menu = await call('get_menu', { ...filters, restaurant_id })
        if (!menu.restaurant.is_open) return refuse(menu.restaurant.name + ' is closed.')
        menus =
          menu.restaurant.rating >= (min_rating ?? 0) &&
          (!cuisine || menu.restaurant.cuisine === cuisine)
            ? [menu.dishes]
            : []
      } else {
        const results = await call('search_restaurants', {
          ...filters,
          cuisine,
          min_rating,
          dishes_per_restaurant: 25
        })
        menus = results.restaurants.map((r) => r.matching_dishes)
      }
      const best = menus
        .map((dishes) => mealAt(dishes, parts))
        .filter((meal) => meal && c.total + meal.total <= (plan.cap ?? Infinity))
        .sort((a, b) => a.total - b.total)[0]
      if (!best)
        return refuse(
          'I couldn’t fit all the requested dishes from one restaurant within your restrictions. I’ve left your cart unchanged.'
        )
      return await preview(await edit({ items: best.items }), { filters, cap: plan.cap })
    }
    if (updating && !swapping && (plan.qty != null || /double it|one more|halve it/.test(s))) {
      const qty =
        plan.qty ??
        (s.includes('one more')
          ? old.quantity + 1
          : s.includes('halve')
            ? Math.ceil(old.quantity / 2)
            : old.quantity * 2)
      const total = c.total - old.subtotal + qty * old.price
      if (qty < 1 || qty > 99) return refuse('Choose between 1 and 99 portions.')
      if (total > (plan.cap ?? prev.cap ?? Infinity))
        return ask(
          'That would cost ' +
            rupees(total) +
            ' and exceed your limit. I’ve kept your cart unchanged. Review it?',
          ['Review cart', 'Clear cart']
        )
      if (c.items.some((d) => !matchesRestrictions(d, plan.filters)))
        return refuse('This cart conflicts with your new request.')
      return await preview(await edit({ mode: 'set', dish_id: old.id, quantity: qty }), {
        ...prev,
        filters: plan.filters,
        qty,
        cap: plan.cap ?? prev.cap
      })
    }
    if (swapping && !plan.explicit && !/milder/.test(s))
      return ask('What would you like to replace ' + old.name + ' with?', [
        'Swap for something less spicy',
        'Swap for something light'
      ])
    if (!plan.explicit && !swapping) {
      if (
        c.items.length &&
        (original.filters.diet || original.filters.exclude_allergens || original.cap != null)
      ) {
        if (
          c.total > (limits.cap ?? Infinity) ||
          c.items.some((d) => !matchesRestrictions(d, hard.filters))
        )
          return say(
            'refuse',
            'Your cart conflicts with that restriction. Remove or replace the conflicting items before checkout.',
            { choices: ['Clear cart'] }
          )
        return await preview(c, prev)
      }
      if (ai.provider === 'extractor') {
        agent.mode = 'fallback'
        agent.provider = 'extractor'
        const parsed = sensitive(text, ai) ? null : await interpret(text, ai)
        if (parsed && Object.keys(parsed).length && !sensitive(JSON.stringify(parsed), ai)) {
          agent.mode = 'extractor'
          plan.filters = { ...parsed, ...plan.filters }
        } else agent.reason = 'no_valid_extraction'
      }
    }
    const restaurant =
      plan.restaurant ??
      (c.items.some((d) => !swapping || d.id !== old.id) ? c.restaurant_id : undefined)
    // Only discovery is delegated. Edits, substitutions, approvals and
    // quantity changes always stay under deterministic control.
    const suggestion =
      ai.provider === 'groq' && !swapping && !updating && !plan.dishId && !state.alternative
        ? await proposeDiscovery({ client, ai, restaurant, text, agent })
        : null
    const modelOnly = !plan.explicit && !swapping
    if (modelOnly && agent.mode !== 'extractor' && !Object.keys(suggestion?.filters ?? {}).length) {
      if (suggestion) agent.reason = 'ambiguous'
      await store.remember(id, { plan: prev, clarification: plan })
      return ask('What are you in the mood for — spicy, light, or something sweet?')
    }
    const f = plan.filters
    if (swapping && /less spicy|milder/.test(s)) {
      if (old.spice_level === 0) return refuse('That dish is already at the lowest spice level.')
      f.max_spice = old.spice_level - 1
      delete f.min_spice
      if (!/\b(for|with|to)\b/.test(s)) delete f.query
    }
    const qty = plan.qty ?? (swapping ? old.quantity : 1)
    const cap = plan.cap
    const remaining = c.items.filter((d) => !swapping || d.id !== old.id)
    const base = remaining.reduce((a, d) => a + d.subtotal, 0)
    if (remaining.some((d) => !matchesRestrictions(d, f)))
      return refuse('An existing item conflicts with your request. Review or clear your cart first.')
    if (!qty || qty > 99) return refuse('Choose between 1 and 99 portions.')
    if (cap != null) f.max_price = Math.max(0, Math.floor((cap - base) / qty))
    async function discover(name, filters) {
      if (name === 'get_menu') {
        const { cuisine, min_rating, ...args } = filters
        const menu = await call(name, { ...args, restaurant_id: restaurant })
        if (!menu.restaurant.is_open) throw new Problem('CLOSED', menu.restaurant.name + ' is closed.')
        return (cuisine && cuisine !== menu.restaurant.cuisine) ||
          menu.restaurant.rating < (min_rating ?? 0)
          ? []
          : menu.dishes
      }
      const results = await call(name, { ...filters, dishes_per_restaurant: 25 })
      return results.restaurants.flatMap((r) => r.matching_dishes)
    }
    let candidates
    if (suggestion) {
      // Locally derived constraints take precedence. No credentials, price
      // overrides, action names or model output are used as checkout input.
      const filters = {
        ...suggestion.filters,
        ...Object.fromEntries(Object.entries(f).filter(([, v]) => v != null))
      }
      if ((filters.min_spice ?? 0) <= (filters.max_spice ?? 5)) {
        candidates = await discover(suggestion.name, filters)
        if (candidates.length) {
          agent.mode = 'groq'
          agent.tool = suggestion.name
          if (modelOnly) Object.assign(f, filters)
        } else agent.reason = 'empty_discovery'
      } else agent.reason = 'conflicting_filters'
    }
    if (!candidates?.length) {
      if (modelOnly && ai.provider === 'groq') {
        await store.remember(id, { plan: prev, clarification: plan })
        return ask('Which dish or cuisine would you like?')
      }
      candidates = await discover(restaurant ? 'get_menu' : 'search_restaurants', f)
    }
    // A restaurant name can contain a dish term even when its menu has no such item.
    if (f.query)
      candidates = candidates.filter((d) => d.name.toLowerCase().includes(f.query.toLowerCase()))
    if (plan.dishId) candidates = candidates.filter((d) => d.id === plan.dishId)
    if (plan.meat) candidates = candidates.filter((d) => d.veg_type === 'nonveg')
    if (swapping) candidates = candidates.filter((d) => d.id !== old.id)
    const constraints = {
      cap,
      filters: {
        diet: f.diet,
        exclude_allergens: f.exclude_allergens,
        max_eta_minutes: f.max_eta_minutes
      }
    }
    if (!candidates.length) {
      // A failed search must not silently drop exclusions on the next dish request.
      await store.remember(id, { plan: prev, clarification: constraints })
      const dessert = f.cuisine === 'Desserts' && !f.query && !plan.meat
      const name = dessert ? 'desserts' : f.query || f.cuisine || 'food'
      const detail = [...new Set([...p.allergens, ...f.exclude_allergens])]
        .join(', ')
        .replaceAll('_', ' ')
      const reasons = detail ? ' (excluding ' + detail + ')' : ''
      const issue =
        'I couldn’t find matching ' +
        name +
        ' in ' +
        p.city +
        ' for this cart and your preferences' +
        reasons +
        '.'
      if (!swapping && !restaurant && !plan.dishId && (dessert || (qty > 1 && f.query?.includes(' ')))) {
        // Relax only the requested dish or category. Keep diet, budget, ETA and allergen limits.
        const term = f.query?.toLowerCase().split(' ')[0]
        const alternateFilters = dessert ? { ...f, cuisine: 'Street Food' } : { ...f, query: term }
        const alt = await call('search_restaurants', { ...alternateFilters, dishes_per_restaurant: 25 })
        const d = alt.restaurants
          .flatMap((r) => r.matching_dishes)
          .find(
            (x) =>
              (!plan.meat || x.veg_type === 'nonveg') &&
              (dessert ? mealMatches.snack.test(x.name) : x.name.toLowerCase().includes(term))
          )
        if (d) {
          const total = base + d.price * qty
          const prompt_id = randomUUID()
          await store.remember(id, {
            plan: prev,
            prompt_id,
            alternative: 'order ' + qty + ' ' + d.id.toLowerCase(),
            clarification: constraints
          })
          return say(
            'clarify',
            issue +
              (dessert ? ' For a savoury snack instead, ' : ' ') +
              qty +
              ' × ' +
              d.name +
              ' would cost ' +
              rupees(total) +
              '.' +
              (d.allergens.length
                ? ' Contains ' + d.allergens.join(', ').replaceAll('_', ' ') + '.'
                : '') +
              (total > 2000
                ? ' That’s above ₹2,000 and needs two confirmations.'
                : total > p.budget
                  ? ' That’s above your budget and needs two confirmations.'
                  : '') +
              ' Would you like to review this alternative?',
            { prompt_id, choices: ['Yes', 'No'] }
          )
        }
        if (dessert) {
          const limit = cap == null ? '' : ' within ' + rupees(cap)
          return say(
            'refuse',
            issue +
              ' I also couldn’t find a suitable savoury snack' +
              limit +
              '. I’ve left your cart unchanged.'
          )
        }
      }
      return refuse(issue + ' I haven’t changed your cart.')
    }
    const score = (d) => {
      const light = /salad|idli|upma|khichdi|sprouts|lemon rice/i.test(d.name)
      const cost = base + d.price * qty
      return (
        d.rating * 3 +
        byRestaurant.get(d.restaurant_id).rating -
        d.eta_minutes * (plan.fast ? 2 : 0.045) -
        d.price * (plan.cheap ? 1 : 0.002) +
        (plan.light && light ? 9 : 0) +
        (mealMatches[plan.meal]?.test(d.name) ? 5 : 0) -
        (cost > p.budget ? 30 : 0) -
        (!f.query &&
        !f.cuisine &&
        !restaurant &&
        byRestaurant.get(d.restaurant_id).cuisine === 'Desserts'
          ? 6
          : 0)
      )
    }
    candidates.sort((a, b) => score(b) - score(a))
    const d = candidates[0]
    if (modelOnly || /\b(show|list|browse|options|menu|find|suggest|recommend)\b/.test(s)) {
      const picks = [...Map.groupBy(candidates, (x) => x.name.split(' (')[0]).values()]
        .slice(0, 3)
        .map((group) => group[0])
      await store.remember(id, {
        plan: prev,
        picks: picks.map((x) => x.id),
        clarification: { ...constraints, qty }
      })
      return say(
        'options',
        (plan.meal ? 'My ' + plan.meal + ' picks\n' : '') +
          picks
            .map((x) => x.name + ' · ' + rupees(x.price * qty) + ' · ' + x.eta_minutes + ' min')
            .join('\n') +
          '\nWhich would you like?',
        { choices: picks.map((x) => 'Add ' + x.name + ' ' + x.id) }
      )
    }
    const next = await edit({
      dish_id: d.id,
      quantity: qty,
      ...(swapping ? { mode: 'replace', replace_dish_id: old.id } : {})
    })
    return await preview(next, { ...plan, filters: f, qty, cap })
  } catch (e) {
    if (e instanceof Problem) return say('refuse', e.message, { choices: ['Review cart', 'Clear cart'] })
    throw e
  } finally {
    await client.close()
  }
}
