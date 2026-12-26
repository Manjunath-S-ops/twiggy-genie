'use strict'
const $ = (q) => document.querySelector(q)
const icons = () => lucide.createIcons()
const icon = (name) => '<i data-lucide="' + name + '"></i>'
const safe = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const money = (n) => '₹' + n.toLocaleString('en-IN')
const diets = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-veg' }
const allergens = ['peanut', 'tree_nut', 'egg', 'dairy', 'soy', 'gluten', 'shellfish', 'fish', 'nuts']
const cities = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune']
const statusText = (o) => o.status.toLowerCase().replaceAll('_', ' ')
const dialog = $('dialog'),
  messages = $('#messages'),
  input = $('textarea')
let profile,
  email,
  cart,
  invitation,
  joining,
  orders = [],
  stream,
  spoken = false,
  busy = false,
  pendingRevision = -1,
  promptId = null,
  timer,
  recognition
const toast = (text) => {
  clearTimeout(timer)
  const box = dialog.open ? $('#form-error') : $('#toast')
  box.textContent = text
  timer = setTimeout(() => (box.textContent = ''), 4500)
}
async function api(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch('/api/' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body)
  })
  if (response.status === 401 && path === 'profile' && method === 'GET') return null
  const data = await response.json().catch(() => ({ error: 'Please try again shortly.' }))
  if (!response.ok) throw Error(data.error)
  return data
}
function prefs() {
  $('#location').textContent = profile.city
  $('#account span').textContent = email?.split('@')[0] || 'Sign in'
  $('#prefs').innerHTML = [
    ['leaf', 'Diet', diets[profile.diet]],
    [
      'shield-alert',
      'Allergens',
      profile.allergens.map((a) => a.replace('_', ' ')).join(', ') || 'None set'
    ],
    ['wallet', 'Budget', money(profile.budget)]
  ]
    .map(
      ([i, key, value]) =>
        '<div class="row">' +
        icon(i) +
        key +
        '<div class="spacer"></div><b class="' +
        (i === 'leaf' && profile.diet !== 'nonveg' ? 'veg' : '') +
        '">' +
        safe(value) +
        '</b></div>'
    )
    .join('')
  icons()
}
function drawCart(c) {
  cart = c
  const n = c.items.reduce((a, d) => a + d.quantity, 0)
  $('#badge').textContent = n + (n === 1 ? ' item' : ' items')
  $('#count').textContent = n + (n ? ' · ' + money(c.total) : '')
  $('#cart').innerHTML = n
    ? '<h3>' +
      safe(c.restaurant) +
      '</h3><div class="muted">' +
      c.eta_minutes +
      ' min · ' +
      safe(c.address) +
      ', ' +
      safe(c.city) +
      '</div>' +
      '<button class="share-cart" data-action="group">' +
      icon('users-round') +
      'Group order' +
      icon('chevron-right') +
      '</button>' +
      c.items
        .map(
          (d) =>
            '<div class="line"><div class="row"><b>' +
            safe(d.name) +
            '</b><div class="spacer"></div><div class="qty">' +
            '<button aria-label="Decrease quantity" data-item="' +
            d.id +
            '" data-qty="' +
            (d.quantity - 1) +
            '">' +
            icon(d.quantity === 1 ? 'trash-2' : 'minus') +
            '</button>' +
            d.quantity +
            '<button aria-label="Increase quantity" data-item="' +
            d.id +
            '" data-qty="' +
            (d.quantity + 1) +
            '">' +
            icon('plus') +
            '</button></div></div>' +
            '<small>' +
            money(d.price) +
            ' each · Spice ' +
            d.spice_level +
            '/5 · ' +
            safe(d.veg_type) +
            '</small>' +
            (d.allergens.length
              ? '<small>Contains ' + safe(d.allergens.join(', ').replaceAll('_', ' ')) + '</small>'
              : '') +
            '</div>'
        )
        .join('') +
      '<div class="totals"><div class="row"><b>Total</b><div class="spacer"></div><b>' +
      money(c.total) +
      '</b></div>' +
      (c.checkout_blocked
        ? '<p class="warn">Checkout blocked. Review your restrictions or change the cart.</p>'
        : c.requires_second_confirmation
          ? '<p class="warn">Extra confirmation required for this total.</p>'
          : '<p>Within your ' + money(c.max_total ?? c.budget) + ' budget</p>') +
      '<button class="primary" data-text="Review cart">Review order ' +
      icon('arrow-right') +
      '</button></div>'
    : '<div class="empty"><img src="/bag.svg" alt=""><h3>Your cart is empty</h3><p>Tell Genie what you’re craving and your picks will show up here.</p></div>'
  icons()
}
function scrollDown() {
  $('#scroll').scrollTop = $('#scroll').scrollHeight
}
function node(tag, cls, text, parent) {
  const el = document.createElement(tag)
  el.className = cls
  el.textContent = text
  parent.append(el)
  return el
}
async function syncCart() {
  if (busy || !cart || pendingRevision <= cart.revision) return
  const account = await api('profile')
  if (!account) return
  const next = await api('cart')
  if (busy || next.revision <= cart.revision) return
  profile = account.profile
  prefs()
  clearChoices()
  promptId = null
  drawCart(next)
}
function follow() {
  stream?.close()
  stream = new EventSource('/api/events')
  stream.onmessage = async (event) => {
    const data = JSON.parse(event.data)
    for (const order of data.orders) {
      const prev = orders.find((o) => o.order_id === order.order_id)
      if (prev && prev.status !== order.status) {
        $('#welcome').hidden = true
        node('div', 'live', order.cart.restaurant + ' · Order ' + statusText(order), messages)
        scrollDown()
      }
    }
    orders = data.orders
    if (dialog.open && $('#history')) showOrders()
    pendingRevision = Math.max(pendingRevision, data.revision)
    await syncCart().catch((e) => toast(e.message))
  }
}
async function init() {
  let account = await api('session')
  if (!account) {
    await api('guest', {})
    account = await api('profile')
  }
  ;({ profile, email } = account)
  prefs()
  drawCart(await api('cart'))
  orders = (await api('orders')).orders
  follow()
  if (location.hash.startsWith('#group=')) {
    joining = location.hash.slice(7)
    history.replaceState(null, '', location.pathname + location.search)
    await groupMenu()
  }
}
function clearChoices() {
  for (const el of messages.querySelectorAll('.choices')) el.remove()
}
function lock(value) {
  busy = value
  $('.send').disabled = value
  input.readOnly = value
}
async function send(text) {
  if (!text?.trim() || busy) return
  lock(true)
  window.speechSynthesis?.cancel()
  dialog.close()
  $('aside').classList.remove('open')
  $('#welcome').hidden = true
  clearChoices()
  input.value = ''
  input.style.height = ''
  node('div', 'bubble mine', text, messages)
  const row = node('div', 'answer', '', messages)
  const avatar = node('img', '', '', row)
  avatar.src = '/genie.svg'
  avatar.alt = 'Genie'
  const reply = node('div', '', '', row)
  const details = node('details', '', '', reply),
    title = node('summary', '', 'Thinking…', details)
  const content = node('div', 'bubble', '', reply)
  content.hidden = true
  scrollDown()
  let buffer = '',
    steps = 0,
    trace,
    done = false
  function receive(data) {
    if (data.event === 'tool') {
      steps++
      title.textContent = 'Working · ' + data.name.replaceAll('_', ' ') + '…'
      trace = node('div', 'trace', data.name.replaceAll('_', ' '), details)
    }
    if (data.event === 'tool_result') trace.textContent += ' → ' + data.summary
    if (data.event === 'delta') {
      title.textContent = steps + ' tool call' + (steps === 1 ? '' : 's')
      content.hidden = false
      content.textContent += data.text
    }
    if (data.event === 'error') throw Error(data.message)
    if (data.event === 'done') {
      done = true
      promptId = data.prompt_id ?? null
      content.textContent = data.message
      drawCart(data.cart)
      const labels = {
        local: 'Local planner',
        groq: 'Groq · MCP tool call',
        fallback: 'Local fallback',
        extractor: 'LLM extraction · local tools'
      }
      const label = labels[data.agent?.mode] ?? labels.local
      title.textContent = label + (steps ? ' · ' + steps + ' tool call' + (steps === 1 ? '' : 's') : '')
      if (!steps) node('div', 'trace', label, details)
      if (data.agent?.reason) node('div', 'trace', data.agent.reason.replaceAll('_', ' '), details)
      const controls = node('div', 'choices', '', reply)
      for (const choice of data.choices ?? []) node('button', '', choice, controls).dataset.text = choice
      if (spoken && window.speechSynthesis) {
        const speech = new SpeechSynthesisUtterance(data.message)
        speech.lang = 'en-IN'
        window.speechSynthesis.speak(speech)
      }
    }
    scrollDown()
  }
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, prompt_id: promptId })
    })
    if (!res.ok) throw Error((await res.json().catch(() => null))?.error || 'Please try again shortly.')
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    while (true) {
      const part = await reader.read()
      if (part.done) break
      const lines = (buffer + part.value).split('\n')
      buffer = lines.pop()
      for (const line of lines) if (line) receive(JSON.parse(line))
    }
    if (!done) throw Error('Reply interrupted. Review your cart and orders.')
  } catch (error) {
    title.textContent = 'Interrupted'
    content.hidden = false
    content.textContent = error.message
    drawCart(await api('cart'))
  } finally {
    lock(false)
    await syncCart().catch((e) => toast(e.message))
    scrollDown()
    if (innerWidth > 900) input.focus()
  }
}
function modal(title, html) {
  $('#modal').innerHTML =
    '<div class="row"><h2>' +
    title +
    '</h2><div class="spacer"></div><button class="icon" data-action="close" aria-label="Close">' +
    icon('x') +
    '</button></div>' +
    html +
    '<p id="form-error" class="warn" role="alert"></p>'
  if (!dialog.open) dialog.showModal()
  icons()
}
async function group() {
  const open = await api('group')
  const link =
    open && open.expires === invitation?.expires ? location.origin + '/#group=' + invitation.code : ''
  modal(
    'Group order',
    '<div class="group"><p>Invite friends to add dishes from <b>' +
      safe(cart.restaurant) +
      '</b>. They can’t see your address or check out. You review the final total.</p>' +
      (open
        ? '<p class="muted">Anyone with the link can add items until ' +
          new Date(open.expires).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) +
          ' or until you close the link.</p>' +
          (link
            ? '<label>Invite link<input id="invite" readonly value="' +
              safe(link) +
              '"></label><button class="primary" data-action="copy">' +
              icon('copy') +
              'Copy link</button>'
            : '<button class="primary" data-action="invite">Replace existing link</button>') +
          '<button class="secondary" data-action="end">Close link</button>'
        : '<p class="muted">Anyone with the link can add items for 30 minutes. Each addition requires a fresh review.</p>' +
          '<button class="primary" data-action="invite">' +
          icon('link') +
          'Create invite link</button>') +
      '</div>'
  )
}
async function groupMenu(added) {
  let menu
  try {
    menu = await api('group/menu', { code: joining })
  } catch (error) {
    modal('Group order', '<p class="group">' + safe(error.message) + '</p>')
    return
  }
  const items = menu.dishes
    .map(
      (d) =>
        '<div class="row line"><div><b>' +
        safe(d.name) +
        ' · ' +
        money(d.price) +
        '</b><small>' +
        safe(d.veg_type) +
        ' · Spice ' +
        d.spice_level +
        '/5' +
        (d.allergens.length ? ' · Contains ' + safe(d.allergens.join(', ').replaceAll('_', ' ')) : '') +
        '</small></div><div class="spacer"></div><button class="secondary" data-add="' +
        d.id +
        '" data-revision="' +
        menu.revision +
        '">Add</button></div>'
    )
    .join('')
  modal(
    'Join group order',
    '<div class="group"><p>Add a dish from <b>' +
      safe(menu.restaurant) +
      '</b> to the host’s cart. The host reviews and places the order.</p>' +
      '<p class="muted">Your preferences · ' +
      diets[profile.diet] +
      ' · ' +
      (profile.allergens.length
        ? 'Excluding ' + safe(profile.allergens.join(', ').replaceAll('_', ' '))
        : 'No allergens set') +
      ' <button class="edit" data-action="guestPrefs">Edit</button></p>' +
      (added ? '<b class="added" role="status">Added to the host’s cart.</b>' : '') +
      '<div class="group-menu">' +
      (items || 'No matching dishes left for this group.') +
      '</div></div>'
  )
}
function showOrders() {
  modal(
    'My orders',
    '<div id="history">' +
      (orders.length
        ? orders
            .map(
              (o) =>
                '<div class="order"><div class="row"><b>' +
                safe(o.cart.restaurant) +
                '</b><div class="spacer"></div>' +
                money(o.cart.total) +
                '</div>' +
                '<small>' +
                safe(o.cart.items.map((d) => d.quantity + ' × ' + d.name).join(', ')) +
                '</small>' +
                '<div class="row"><span class="pill">' +
                statusText(o) +
                '</span><small>' +
                new Date(o.placed_at).toLocaleString('en-IN') +
                '</small></div>' +
                (['PLACED', 'ACCEPTED'].includes(o.status)
                  ? '<button class="secondary" data-cancel="' + o.order_id + '">Cancel order</button>'
                  : '') +
                '</div>'
            )
            .join('')
        : '<p class="muted">Your confirmed orders will appear here.</p>') +
      '</div>' +
      (orders.some((o) => o.status !== 'CANCELLED')
        ? '<button class="primary" data-text="Reorder my usual">Review my usual</button>'
        : '')
  )
}
function preferences() {
  const option = (v, label, selected) =>
    '<option value="' + v + '" ' + (selected === v ? 'selected' : '') + '>' + label + '</option>'
  modal(
    'Preferences',
    '<form id="preferences"><label>Delivery address<input name="address" required maxlength="180" value="' +
      safe(profile.address) +
      '"></label>' +
      '<label>City<select name="city">' +
      cities.map((c) => option(c, c, profile.city)).join('') +
      '</select></label>' +
      '<div class="row"><label>Latitude<input type="number" step="any" min="-90" max="90" name="lat" placeholder="Optional" value="' +
      (profile.lat ?? '') +
      '"></label>' +
      '<label>Longitude<input type="number" step="any" min="-180" max="180" name="lng" placeholder="Optional" value="' +
      (profile.lng ?? '') +
      '"></label></div>' +
      '<small>ETA uses the city centre when coordinates are blank.</small>' +
      '<div class="row"><label>Diet<select name="diet">' +
      Object.entries(diets)
        .map(([k, v]) => option(k, v, profile.diet))
        .join('') +
      '</select></label>' +
      '<label>Budget (₹)<input name="budget" type="number" required min="1" max="100000" value="' +
      profile.budget +
      '"></label></div>' +
      '<fieldset><legend>Allergens to avoid</legend><div class="allergens">' +
      allergens
        .map(
          (a) =>
            '<label><input type="checkbox" name="allergens" value="' +
            a +
            '" ' +
            (profile.allergens.includes(a) ? 'checked' : '') +
            '>' +
            a.replace('_', ' ') +
            '</label>'
        )
        .join('') +
      '</div></fieldset>' +
      '<small>Changing city, diet or allergens clears the cart. Allergen checks rely on restaurant labels.</small><button class="primary">Save preferences</button></form>'
  )
  $('#preferences select[name=city]').onchange = () => {
    $('#preferences input[name=lat]').value = ''
    $('#preferences input[name=lng]').value = ''
  }
}
function account(signup = false) {
  if (email)
    return modal(
      'Your account',
      '<div class="order"><b>' +
        safe(email) +
        '</b><button class="secondary" data-action="preferences">Preferences</button><button class="secondary" data-action="logout">Sign out</button></div>'
    )
  modal(
    signup ? 'Create account' : 'Sign in',
    '<form id="' +
      (signup ? 'signup' : 'login') +
      '"><label>Email<input type="email" autocomplete="email" name="email" required></label>' +
      '<label>Password<input type="password" name="password" autocomplete="' +
      (signup ? 'new' : 'current') +
      '" required minlength="8" maxlength="128" placeholder="At least 8 characters"></label>' +
      '<small>' +
      (signup
        ? 'Your preferences will be copied into a fresh account.'
        : 'Sign in to open your saved profile, cart and orders.') +
      '</small>' +
      '<button class="primary">' +
      (signup ? 'Create account' : 'Sign in') +
      '</button><button type="button" data-action="' +
      (signup ? 'account' : 'signup') +
      '">' +
      (signup ? 'Already registered? Sign in' : 'Create an account') +
      '</button></form>'
  )
}
function toggleAudio() {
  if (!window.speechSynthesis) return toast('Spoken replies are unavailable in this browser.')
  spoken = !spoken
  if (!spoken) window.speechSynthesis.cancel()
  $('#audio').innerHTML = icon(spoken ? 'volume-2' : 'volume-x')
  icons()
  toast(spoken ? 'Spoken replies on' : 'Spoken replies off')
}
function speak() {
  if (recognition) return recognition.stop()
  const Voice = window.SpeechRecognition || window.webkitSpeechRecognition
  if (!Voice) return toast('Voice input needs a browser with speech recognition.')
  recognition = new Voice()
  recognition.lang = 'en-IN'
  recognition.onresult = (e) => {
    input.value = e.results[0][0].transcript
    input.focus()
  }
  recognition.onerror = () => toast('Voice input unavailable. Check microphone permissions.')
  recognition.onend = () => {
    recognition = null
    $('#mic').classList.remove('warn')
  }
  recognition.start()
  $('#mic').classList.add('warn')
  toast('Listening… Review the transcript before sending.')
}
const actions = {
  audio: toggleAudio,
  mic: speak,
  account: () => account(),
  signup: () => account(true),
  close: () => dialog.close(),
  preferences,
  orders: showOrders,
  group,
  invite: async () => {
    invitation = await api('group', {})
    await group()
  },
  copy: async () => {
    const field = $('#invite')
    field.select()
    try {
      await navigator.clipboard.writeText(field.value)
      toast('Invite link copied')
    } catch {
      toast('Select Copy to share the highlighted link.')
    }
  },
  end: async () => {
    await api('group', null, 'DELETE')
    invitation = undefined
    dialog.close()
    toast('Group link closed')
  },
  guestPrefs: () => {
    preferences()
    $('#preferences').dataset.group = 'true'
  },
  mobile: () => $('aside').classList.toggle('open'),
  logout: async () => {
    stream?.close()
    await api('logout', {})
    location.reload()
  },
  reset: async () => {
    await api('chat/reset', {})
    promptId = null
    messages.replaceChildren()
    $('#welcome').hidden = false
    input.value = ''
    input.focus()
    window.speechSynthesis?.cancel()
  }
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('button')
  if (!btn) return
  if (busy && !['audio', 'mobile', 'close'].includes(btn.dataset.action))
    return toast('Wait for Genie to finish.')
  try {
    if (btn.dataset.add) {
      btn.disabled = true
      try {
        await api('group/add', {
          code: joining,
          dish_id: btn.dataset.add,
          revision: Number(btn.dataset.revision)
        })
        await groupMenu(true)
      } catch (error) {
        await groupMenu()
        toast(error.message)
      }
      return
    }
    if (btn.dataset.action) await actions[btn.dataset.action]()
    if (btn.dataset.text) await send(btn.dataset.text)
    if (btn.dataset.item) {
      const qty = Number(btn.dataset.qty)
      await send((qty ? 'Make it ' + qty + ' for ' : 'Remove ') + btn.dataset.item)
    }
    if (btn.dataset.cancel) {
      const result = await api('orders/' + btn.dataset.cancel + '/cancel', {})
      orders = orders.map((o) => (o.order_id === result.order_id ? result : o))
      showOrders()
    }
  } catch (err) {
    toast(err.message)
  }
})
dialog.addEventListener('submit', async (e) => {
  e.preventDefault()
  const values = new FormData(e.target),
    body = Object.fromEntries(values)
  try {
    if (e.target.id === 'preferences') {
      body.budget = Number(body.budget)
      body.allergens = values.getAll('allergens')
      for (const key of ['lat', 'lng'])
        if (body[key]) body[key] = Number(body[key])
        else delete body[key]
      const result = await api('profile', body, 'PUT')
      profile = result.profile
      promptId = null
      drawCart(result.cart)
      prefs()
      clearChoices()
      if (e.target.dataset.group) await groupMenu()
      else {
        dialog.close()
        toast('Preferences saved')
      }
    } else {
      if (e.target.id === 'signup') body.profile = profile
      await api(e.target.id, body)
      location.reload()
    }
  } catch (err) {
    toast(err.message)
  }
})
$('#send').onsubmit = (e) => {
  e.preventDefault()
  send(input.value)
}
input.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send(input.value)
  }
}
input.oninput = () => {
  input.style.height = '26px'
  input.style.height = input.scrollHeight + 'px'
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !dialog.open) $('aside').classList.remove('open')
})
icons()
init().catch((e) => toast(e.message))
