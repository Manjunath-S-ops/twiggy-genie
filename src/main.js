import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createApp } from './server.js'

const file = process.env.DB_PATH || '.runtime/twiggy.sqlite'
mkdirSync(dirname(file), { recursive: true })
const port = Number(process.env.PORT || 3000)
const { app, store } = createApp({ file, step: Number(process.env.ORDER_STEP_MS || 30000) })
const server = app.listen(port, process.env.HOST || '127.0.0.1', () =>
  console.log('Twiggy Genie on http://localhost:' + port)
)
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    server.close(() => store.close())
    server.closeAllConnections()
  })
