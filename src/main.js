import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { providerFromEnv } from './ai.js'
import { createApp } from './server.js'

const file = process.env.DB_PATH || '.runtime/twiggy.sqlite'
const databaseUrl = process.env.DATABASE_URL?.trim()
if (!databaseUrl && process.env.REQUIRE_POSTGRES === 'true') {
  console.error('DATABASE_URL is required when REQUIRE_POSTGRES=true.')
  process.exit(1)
}
if (!databaseUrl) mkdirSync(dirname(file), { recursive: true })
const port = Number(process.env.PORT || 3000)
const step = Number(process.env.ORDER_STEP_MS || 30000)
if (!Number.isInteger(port) || port < 0 || port > 65535 || !Number.isSafeInteger(step) || step < 1)
  throw Error('Invalid PORT or ORDER_STEP_MS')
let instance
try {
  instance = createApp({ file, databaseUrl, step, ai: providerFromEnv() })
  await instance.store.ready()
} catch {
  console.error(
    'Application initialization failed. Check AI_PROVIDER. Check storage settings and run npm run db:migrate for PostgreSQL.'
  )
  process.exit(1)
}
const { app, store } = instance
const host = process.env.HOST || '127.0.0.1'
const server = app.listen(port, host)
server.once('listening', () => console.log('Twiggy Genie on http://localhost:' + server.address().port))
server.once('error', async (error) => {
  await store.close()
  if (error.code === 'EADDRINUSE') {
    // Never claim a successful production start or trust an unrelated listener.
    if (process.env.NODE_ENV !== 'production' && ['127.0.0.1', 'localhost', '::1'].includes(host)) {
      const origin = 'http://' + (host === '::1' ? '[::1]' : host) + ':' + port
      try {
        const health = await fetch(origin + '/health', {
          redirect: 'error',
          signal: AbortSignal.timeout(10000)
        })
        if (
          health.ok &&
          health.headers.get('x-twiggy-service') === 'genie' &&
          (await health.json()).ok === true
        ) {
          console.log('Twiggy Genie is already running at ' + origin)
          return
        }
      } catch {
        // The port may belong to a non-HTTP service or an unhealthy instance.
      }
    }
    console.error(
      'Port ' + port + ' is already in use. Stop the other listener or set a different PORT.'
    )
  } else {
    console.error('Twiggy could not start listening on port ' + port + ' (' + error.code + ').')
  }
  process.exitCode = 1
})
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    server.close(() => store.close())
    server.closeAllConnections()
  })
