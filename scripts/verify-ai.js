import { providerFromEnv } from '../src/ai.js'
import { harness } from './harness.js'

const ai = providerFromEnv()
if (ai.provider === 'local' || !ai.key || !ai.model) {
  console.log(
    'SKIPPED: no enabled model credentials. Zero live calls. Live latency, success and cost are unmeasured.'
  )
  process.exit(0)
}
// Deliberately separate from the official suite. Never test with customer
// records, and never treat a working fallback as a successful model call.
const h = await harness({ databaseUrl: null, ai })
const prompts =
  ai.provider === 'groq'
    ? [
        ['Show me vegetarian dosa under 400', 'search_restaurants', 'options'],
        ['Show me idli from R001', 'get_menu', 'options'],
        [
          "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian.",
          'search_restaurants',
          'preview'
        ]
      ]
    : [['I fancy a tangy curd-based accompaniment', null]]
let passed = 0
try {
  for (const [text, tool, kind] of prompts) {
    const token = await h.fresh()
    const start = performance.now()
    const r = await h.chat(token, text)
    const providerUsed = r.agent.mode === ai.provider
    const executed = tool
      ? r.agent.tool === tool && r.calls.includes(tool)
      : r.calls.includes('search_restaurants')
    const ok = providerUsed && executed && !r.calls.includes('place_order') && (!kind || r.kind === kind)
    console.log({
      provider: ai.provider,
      model: ai.model,
      mode: r.agent.mode,
      tool: r.agent.tool,
      kind: r.kind,
      reason: r.agent.reason,
      passed: ok,
      elapsed_ms: Math.round(performance.now() - start),
      usage: r.agent.usage ?? 'not returned',
      billed_cost: 'unknown'
    })
    if (ok) passed++
  }
} finally {
  await h.close()
}
console.log('Live model checks passed:', passed, '/', prompts.length)
if (passed !== prompts.length) process.exitCode = 1
