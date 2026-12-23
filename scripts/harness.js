import { once } from 'node:events'
import { createApp } from '../src/server.js'

export async function harness(options = {}) {
  const { app, store } = createApp({ fast: true, ...options })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port,
    url = 'http://127.0.0.1:' + port
  async function request(path, token, body, method = body ? 'POST' : 'GET') {
    return fetch(url + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: 'Bearer ' + token } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    })
  }
  async function api(...args) {
    const res = await request(...args)
    if (!res.ok) throw Error(res.status + ' ' + (await res.text()))
    return res.json()
  }
  const fresh = async (profile = { diet: 'veg', allergens: [], city: 'Bengaluru' }) =>
    (await api('/api/eval/token', null, profile)).token
  async function chat(token, text, prompt_id) {
    const res = await request('/api/chat', token, { text, prompt_id })
    if (!res.ok) throw Error(res.status + ' ' + (await res.text()))
    const events = (await res.text())
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s))
    if (events.at(-1).event !== 'done') throw Error(events.at(-1).message)
    return {
      ...events.at(-1),
      events,
      calls: events.filter((e) => e.event === 'tool').map((e) => e.name)
    }
  }
  const close = () => {
    server.close()
    server.closeAllConnections()
    store.close()
  }
  return { port, url, request, api, fresh, chat, close }
}
