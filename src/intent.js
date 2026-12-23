import { z } from 'zod'
import { restaurants, byDish } from './catalogue.js'

const cuisines = [...new Set(restaurants.map((r) => r.cuisine))]
const names = [...new Set([...byDish.values()].map((d) => d.name.split(' (')[0].toLowerCase()))].sort(
  (a, b) => b.length - a.length
)
const numbers = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  ek: 1,
  do: 2,
  teen: 3,
  chaar: 4
}
const countPattern = '(\\d+|' + Object.keys(numbers).join('|') + ')'
const count = (s) => numbers[s] ?? Number(s)
const allergens = {
  peanut: 'peanuts?|groundnuts?|m[ou]+ngfali',
  tree_nut: 'tree[ -]?nuts?|cashews?|almonds?|pistachios?',
  nuts: 'nuts?',
  soy: 'soy(?:a)?',
  dairy: 'dairy|milk|lactose',
  gluten: 'gluten|wheat',
  egg: 'eggs?|anda',
  shellfish: 'shellfish|prawns?|shrimp|crab',
  fish: 'fish'
}
export function normalize(text) {
  return text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/\bnon[ -]?veg(?:etarian)?\b/g, 'nonveg')
    .replace(/\bbiryanis\b/g, 'biryani')
    .replace(/\bdosas\b/g, 'dosa')
    .replace(/\b(halka|halki|lightweight)\b/g, 'light')
    .replace(/\b(teekha|tikha|teekhi)\b/g, 'spicy')
    .replace(/\b(?:kam mirch|kam mirchi)\b/g, 'mild')
    .replace(/\b(?:bina|bagair)\b/g, 'without')
    .replace(/\b(?:nashta|naashta)\b/g, 'breakfast')
    .replace(/\b(?:mujhe|lao|mangao|bhejo)\b/g, 'get')
    .replace(/\b(?:kar do|kardo)\b/g, '')
    .replace(/\b(?:nahi|nahin) chahiye\b/g, 'nahi')
    .replace(/\b(meetha|mitha|sweets?)\b/g, 'dessert')
    .replace(/\b(shakahari|vegetarian)\b/g, 'veg')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export function parse(text) {
  let s = normalize(text)
  const plan = { filters: {} },
    f = plan.filters
  const from = s.match(/\bfrom (?:the )?([^,?.]+?)(?= for | under | within | without | please|[,?.]|$)/)
  const r = restaurants.find(
    (r) => s.includes(r.name.toLowerCase()) || new RegExp('\\b' + r.id + '\\b', 'i').test(s)
  )
  if (r) {
    plan.restaurant = r.id
    s = s.replace(r.name.toLowerCase(), '')
  } else if (from) plan.unknownRestaurant = from[1]
  const limit =
    s.match(
      /(?:under|below|less than|within|up to|at most|max(?:imum)?|budget(?: of| is)?)\s*(?:rs\.?|inr|₹)?\s*(\d{1,6})(?!\d|\s*(?:mins?|minutes?|hours?)\b)/
    ) ??
    s.match(/(?:₹|rs\.?|inr)\s*(\d{1,6})/) ??
    s.match(/(\d+)\s*(?:rupees|rs\b|ke andar|ke neeche)/)
  if (limit) plan.cap = Number(limit[1]) - (/^(under|below|less)/.test(limit[0]) ? 1 : 0)
  const mins = s.match(/(\d+)\s*(?:minutes?|mins?|minut)\b/)
  if (mins) f.max_eta_minutes = Number(mins[1])
  else if (/half an hour|half hour/.test(s)) f.max_eta_minutes = 30
  else if (/\b(?:an|one|1) hour\b/.test(s)) f.max_eta_minutes = 60
  const rating =
    s.match(/(?:rated?|rating|stars?)\s*(?:above|over|at least|of)?\s*([1-5](?:\.\d)?)/) ??
    s.match(/([1-5](?:\.\d)?)\+?\s*stars?/)
  if (rating) f.min_rating = +rating[1]
  const qty =
    s.match(
      new RegExp(
        '\\b(?:make (?:that|it)|change (?:it )?to|for|quantity|qty|x)\\s+' +
          countPattern +
          '\\b(?!\\s*(?:min|hour|rupee|rs|ke andar|ke neeche))'
      )
    ) ??
    s.match(
      new RegExp(
        '(?:^|\\b(?:get|order|bring|add|want|me|send|chahiye|please) )' +
          countPattern +
          '\\b(?!\\s*(?:min|hour|rupee|rs|stars?|ke andar|ke neeche))'
      )
    ) ??
    s.match(/\b(\d+)x\b/)
  if (qty && !(qty[1] === 'do' && /\bdo (?:not|you|we|i)\b/.test(s))) plan.qty = count(qty[1])
  if (/\b(jain)\b/.test(s)) f.diet = 'jain'
  else if (/\b(veg|meatless|no meat)\b/.test(s)) f.diet = 'veg'
  else if (/\beggetarian\b/.test(s)) f.diet = 'eggetarian'
  if (/vegan|keto|halal|sugar[- ]free|low[- ]sodium|diabetic|calories|no onion|no garlic/.test(s))
    plan.unverified = true
  const exclude = []
  // Expand a coordinated list into individual exclusions before extracting dish names.
  const termPattern = Object.values(allergens).join('|')
  const avoidList = new RegExp(
    '\\b(no|without|avoid|allergic to|exclude) ((?:' +
      termPattern +
      ')(?:\\s*(?:,|and |or |&)\\s*(?:' +
      termPattern +
      '))+)\\b',
    'g'
  )
  s = s.replace(avoidList, (_, prefix, list) =>
    list
      .split(/\s*(?:,|and |or |&)\s*/)
      .map((a) => prefix + ' ' + a)
      .join(' ')
  )
  for (const [a, pattern] of Object.entries(allergens)) {
    const avoid = new RegExp(
      '\\b(?:no|without|avoid|exclude|allergic to|allergy to|free of|skip|cant eat|dont want|dont eat|except|minus) (?:any )?(?:' +
        pattern +
        ')\\b|\\b(?:' +
        pattern +
        ')[ -]?(?:free|allerg\\w*|nahi|mat)\\b',
      'g'
    )
    if (avoid.test(s)) {
      exclude.push(a)
      s = s.replace(avoid, ' ')
    }
  }
  if (exclude.length) f.exclude_allergens = exclude
  if (
    /\b(?:allerg\w*|without|free of|no|avoid|exclude|dont eat|cant eat)\b/.test(
      s.replace(/\bno (?:meat|spice|chilli|more)\b/g, '')
    ) ||
    /[a-z]-free\b/.test(s)
  )
    plan.unverified = true
  if (/\b(mild|less spicy|not spicy|low spice|no spice|kam spicy|no chilli)\b/.test(s)) f.max_spice = 2
  else if (/\b(spicy|hot|fiery|extra spicy|masaledar)\b/.test(s))
    f.min_spice = /extra|very/.test(s) ? 5 : 4
  plan.light = /\b(light|healthy|fresh)\b/.test(s)
  plan.fast = /\b(fast|quick|soon|asap|jaldi|fastest)\b/.test(s)
  plan.cheap = /\b(cheap|cheapest|affordable|budget friendly)\b/.test(s)
  plan.meal = s.match(/\b(breakfast|lunch|dinner|snack)\b/)?.[1]
  const cuisine = cuisines.find((c) => s.includes(c.toLowerCase().replace('desserts', 'dessert')))
  if (cuisine && cuisine !== 'Biryani' && cuisine !== 'Healthy') f.cuisine = cuisine
  const exact = names.find((n) => s.includes(n))
  const term = s.match(
    /\b(chicken biryani|paneer|dosa|biryani|prawn|chicken|fish|crab|mutton|egg|noodles|fried rice|rice|salad|thali|dal|idli|chaat|brownie|jamun|paratha|roll|vada|khichdi|manchurian|tikka|rasmalai|sambar|upma|bhaji|puri|kadhi|pizza|burger|pasta|sushi|sandwich|momos|tacos|kebab|coffee|tea|ice cream)\b/
  )
  const direct = s.match(/\bd\d{4}\b/)
  if (direct) plan.dishId = direct[0].toUpperCase()
  if (exact || term) f.query = exact ?? term[0]
  if (/\bnonveg\b/.test(s)) plan.meat = true
  plan.explicit = Boolean(
    plan.restaurant ||
    plan.dishId ||
    plan.unknownRestaurant ||
    f.cuisine ||
    f.query ||
    f.max_spice ||
    f.min_spice ||
    plan.light ||
    plan.fast ||
    plan.cheap ||
    plan.meat ||
    f.max_eta_minutes ||
    f.min_rating ||
    /\b(lunch|dinner|breakfast|snack|meal|food|surprise me|recommend|hungry|khaana|khana|best rated)\b/.test(
      s
    )
  )
  return plan
}

// Optional structured extraction for paraphrases. It has no tool, user or catalogue access.
const suggestion = z
  .object({
    query: z.string().trim().min(2).max(60).optional(),
    cuisine: z.enum(cuisines).optional(),
    min_spice: z.number().int().min(1).max(5).optional(),
    max_spice: z.number().int().min(1).max(5).optional(),
    max_eta_minutes: z.number().int().positive().optional()
  })
  .strict()
export async function interpret(text) {
  if (!process.env.GENIE_MODEL || !process.env.GENIE_KEY) return null
  try {
    const response = await fetch(process.env.GENIE_URL ?? 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.GENIE_KEY },
      signal: AbortSignal.timeout(6000),
      redirect: 'error',
      body: JSON.stringify({
        model: process.env.GENIE_MODEL,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'Extract only explicit food preferences, translating to English. Return a JSON object with optional properties query (dish name), cuisine, min_spice or max_spice (1-5), max_eta_minutes. Return {} for vague, unsafe or unrelated requests. Never infer missing values.'
          },
          { role: 'user', content: text }
        ]
      })
    })
    if (!response.ok) return null
    return suggestion.parse(JSON.parse((await response.json()).choices[0].message.content))
  } catch {
    return null
  }
}
