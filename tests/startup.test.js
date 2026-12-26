import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

function start(port, mode = 'development') {
  return spawn(process.execPath, ['src/main.js'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_ENV: mode,
      HOST: '127.0.0.1',
      PORT: String(port),
      AI_PROVIDER: 'local',
      DB_PATH: ':memory:',
      DATABASE_URL: '',
      REQUIRE_POSTGRES: 'false'
    }
  })
}

async function secondStart(port, mode) {
  const child = start(port, mode)
  let log = ''
  child.stdout.on('data', (data) => (log += data))
  child.stderr.on('data', (data) => (log += data))
  try {
    const [code] = await once(child, 'close', { signal: AbortSignal.timeout(30000) })
    assert.doesNotMatch(log, /TypeError/)
    return { code, log }
  } finally {
    if (child.exitCode === null) child.kill()
  }
}

test('a duplicate local start recognizes healthy Twiggy and leaves the first server available', async () => {
  const first = start(0)
  try {
    const [message] = await once(first.stdout, 'data', { signal: AbortSignal.timeout(30000) })
    const port = String(message).match(/localhost:(\d+)/)?.[1]
    assert(port)
    const duplicate = await secondStart(port)
    assert.equal(duplicate.code, 0)
    assert.match(duplicate.log, /already running/)
    assert(duplicate.log.includes('http://127.0.0.1:' + port))
    assert.equal((await secondStart(port, 'production')).code, 1)
    const health = await fetch('http://127.0.0.1:' + port + '/health')
    assert.deepEqual(await health.json(), { ok: true })
  } finally {
    first.kill()
  }
})

test('an unrelated HTTP listener on the requested port is a clear startup error', async () => {
  const other = createServer((_req, res) => res.end('{"ok":true}'))
  other.listen(0, '127.0.0.1')
  try {
    await once(other, 'listening')
    const { code, log } = await secondStart(other.address().port)
    assert.equal(code, 1)
    assert.match(log, /already in use/)
  } finally {
    other.close()
  }
})
