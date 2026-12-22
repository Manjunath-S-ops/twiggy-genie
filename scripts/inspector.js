import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { harness } from './harness.js'

const run = promisify(execFile)
const launcher =
  '.tools/inspector/node_modules/@modelcontextprotocol/inspector/clients/launcher/build/index.js'
const h = await harness()
try {
  const token = await h.fresh()
  async function inspect(...args) {
    try {
      const { stdout } = await run(
        process.execPath,
        [
          launcher,
          '--cli',
          h.url + '/mcp',
          '--transport',
          'http',
          '--header',
          'Authorization: Bearer ' + token,
          '--format',
          'json',
          ...args
        ],
        { timeout: 30000, windowsHide: true }
      )
      const data = JSON.parse(stdout)
      const result = data.result ?? data.data ?? data
      // Inspector wraps successful JSON responses in a result envelope.
      return Array.isArray(result) ? { tools: result } : result
    } catch (error) {
      throw Error(
        error.stderr?.replaceAll(token, '[test token]') ||
          'Could not run Inspector. See README for installation.'
      )
    }
  }
  const result = await inspect('--method', 'tools/list')
  assert.equal(result.tools.length, 8)
  console.log('Inspector discovered', result.tools.map((t) => t.name).join(', '))
  const call = (name, ...args) => inspect('--method', 'tools/call', '--tool-name', name, ...args)
  const added = await call('add_to_cart', '--tool-arg', 'dish_id=D0001')
  assert.equal(added.structuredContent.items[0].id, 'D0001')
  const preview = await call('preview_order')
  assert(preview.structuredContent.confirmation_id)
  const order = await call(
    'place_order',
    '--tool-arg',
    'confirmation_id=' + preview.structuredContent.confirmation_id
  )
  assert.equal(order.structuredContent.status, 'PLACED')
  console.log('Inspector placed the approved test order in a disposable database.')
} finally {
  h.close()
}
