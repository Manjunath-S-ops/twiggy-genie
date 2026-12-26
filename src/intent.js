import { z } from 'zod'
import { restaurants, byDish } from './catalogue.js'

const cuisines = [...new Set(restaurants.map((r) => r.cuisine))]
// Resolve a full name or ID before translating terms like "sweet" and "dosa".
const merchantPatterns = restaurants.map((r) => ({
  restaurant: r,
  pattern: new RegExp('\\b(?:' + r.name.toLowerCase() + '|' + r.id.toLowerCase() + ')\\b')
}))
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
  peanut: 'pea[ -]?nuts?|ground[ -]?nuts?|m[ou]+ng[ -]?ph?ali|m[ou]+ng[ -]?fali',
  tree_nut: 'tree[ _-]?nuts?|cashews?|almonds?|pistachios?|walnuts?|kaju|badam',
  nuts: 'nuts?',
  soy: 'soy(?:a)?(?:[ -]?beans?)?',
  dairy: 'dairy|milk|lactose|doodh|dudh',
  gluten: 'gluten|wheat',
  egg: 'eggs?|and[ae]',
  shellfish: 'shell[ -]?fish|prawns?|shrimps?|crabs?',
  fish: 'fish'
}
const ingredient = '(?:' + Object.values(allergens).join('|') + ')'
const separator =
  '\\s*(?:,\\s*(?:(?:and|or|aur|ya)\\s+)?|\\b(?:and also|as well as|and|or|aur|ya)\\s+|[&+/])\\s*'
const list = '(' + ingredient + '(?:' + separator + ingredient + ')*)'
const avoid = new RegExp(
  '\\b(?:no|without|avoid|excluding|exclude|allergic to|allerg(?:y|ies) to|free of|skip|cant eat|cannot eat|dont want|dont eat|except|minus)\\s+(?:any\\s+)?' +
    list +
    '\\b',
  'g'
)
const avoidAfter = new RegExp('\\b' + list + '[ -]?(?:free|allerg\\w*|nahi|mat|ke bina)\\b', 'g')
const categories = Object.entries(allergens).map(([name, pattern]) => [
  name,
  new RegExp('^(?:' + pattern + ')$')
])
function exclusions(s, filters) {
  const excluded = new Set()
  function capture(_, words) {
    for (const word of words.split(new RegExp(separator))) {
      const entry = categories.find(([, pattern]) => pattern.test(word))
      if (entry) excluded.add(entry[0])
    }
    return ' '
  }
  s = s.replace(avoid, capture).replace(avoidAfter, capture)
  if (excluded.size) filters.exclude_allergens = [...excluded]
  return s
}

export function normalize(text) {
  return text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/\b(no|without|avoid) non[ -]?veg(?:etarian)?\b|\bnon[ -]?veg nahi\b/g, 'veg')
    .replace(/\bnon[ -]?veg(?:etarian)?\b/g, 'nonveg')
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|chaar) (?:hundred|sau)\b/g,
      (_, number) => String(100 * count(number))
    )
    .replace(/\bkam (?:teekha|tikha|teekhi)\b/g, 'mild')
    .replace(/\b(biryani|dosa|idli|vada|paratha|roll|thali|salad|brownie|jamun|puri|kebab)s\b/g, '$1')
    .replace(
      /\b(ek|do|teen|chaar) (dose|idle[eiy])\b/g,
      (_, qty, dish) => qty + ' ' + (dish === 'dose' ? 'dosa' : 'idli')
    )
    .replace(/\b(idly|idlis|idlies)\b/g, 'idli')
    .replace(/\b(dosai|dosae)\b/g, 'dosa')
    .replace(/\b(biriyani|biryanee)\b/g, 'biryani')
    .replace(/\b(?:aur|plus)\b/g, 'and')
    .replace(/\bspice[ -]free\b/g, 'no spice')
    .replace(
      /\b(?:bilkul bhi teekha nahi|bilkul teekha nahi|bina mirch(?:i)?|mirch(?:i)? nahi)\b/g,
      'no spice'
    )
    .replace(/\b(?:ke bina)\b/g, 'free')
    .replace(/\bis(?:e|ko) (ek|do|teen|chaar|\d+) kar do\b/g, 'make it $1')
    .replace(/^(ek|do|teen|chaar|\d+) kar do[.! ]*$/, 'make it $1')
    .replace(/^(.+?) ki jagah (.+)$/, 'swap $1 for $2')
    .replace(/\b(\d+) se (?:zyada|jyada) nahi\b/g, 'at most $1')
    .replace(/\b(halka|halki|lightweight)\b/g, 'light')
    .replace(/\b(teekha|tikha|teekhi)\b/g, 'spicy')
    .replace(/\b(?:kam mirch|kam mirchi)\b/g, 'mild')
    .replace(/\b(?:bina|bagair)\b/g, 'without')
    .replace(/\b(?:nashta|naashta)\b/g, 'breakfast')
    .replace(/\b(?:mujhe|lao|mangao|bhejo)\b/g, 'get')
    .replace(/\b(?:kar do|kardo)\b/g, '')
    .replace(
      new RegExp(
        '^(?:please )?(?:change|set|make) (?:the )?((?!it |that |quantity |qty )[a-z ]+?|d\\d{4}) to ' +
          countPattern +
          '[. !]*$'
      ),
      'make it $2 for $1'
    )
    .replace(/\b(?:nahi|nahin) chahiye\b/g, 'nahi')
    .replace(/\b(meetha|mitha)\b/g, 'dessert')
    .replace(/\b(shakahari|vegetarian)\b/g, 'veg')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export function parse(text, split = true) {
  let s = normalize(text)
  const plan = { filters: {} },
    f = plan.filters
  const from = s.match(/\bfrom (?:the )?([^,?.]+?)(?= for | under | within | without | please|[,?.]|$)/)
  const r = merchantPatterns.find(({ pattern }) => pattern.test(s))?.restaurant
  if (r) {
    plan.restaurant = r.id
    s = s.replace(r.name.toLowerCase(), '').replace(r.id.toLowerCase(), '')
  } else if (from) plan.unknownRestaurant = from[1]
  s = s.replace(/\bsweets?\b/g, 'dessert')
  // Each explicit maximum applies to the basket. When several bounds occur
  // in one message the strictest wins, and a duration is never a price.
  const bounds = [
    ...s.matchAll(
      /\b(under|below|less than|within|up to|at most|no more than|not more than|(?:dont|do not|cant|cannot) spend more than|no higher than|(?:max(?:imum)? )?(?:spending )?(?:limit|budget|spend)(?: of| is)?|max(?:imum)?(?: is)?|only have|have only|can spend|cant exceed|cap(?:ped)? at)\s*(?:rs\.?|inr|₹)?\s*(\d{1,6})(?!\d|\s*(?:mins?|minutes?|hours?|stars?)\b)/g
    )
  ].map(([, kind, amount]) => Number(amount) - (/^(under|below|less than)$/.test(kind) ? 1 : 0))
  for (const [, amount, kind] of s.matchAll(
    /(\d+)\s*(ke andar|se kam|ke neeche|to spend|or less|max\b)/g
  ))
    bounds.push(Number(amount) - (/^(se kam|ke neeche)$/.test(kind) ? 1 : 0))
  if (bounds.length) plan.cap = Math.min(...bounds)
  else {
    const amount =
      s.match(/(?:₹|rs\.?|inr)\s*(\d{1,6})/)?.[1] ?? s.match(/(\d+)\s*(?:rupees|rs\b|rupaye)/)?.[1]
    if (amount) {
      plan.cap = Number(amount)
      plan.priceMention = true
    }
  }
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
        '(?:^|\\b(?:get|order|bring|add|want|need|me|send|chahiye|please|include|another|plus|give) )' +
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
  if (
    /\b(?:allerg\w*|without|free of|no|avoid|exclude|dont eat|cant eat|cannot eat)\b/.test(s) &&
    /\b(?:sesame|mustard|celery|lupin|sulphites?|sulfites?|coconut)\b/.test(s)
  )
    plan.unverified = true
  s = exclusions(s, f)
  if (
    /\b(?:allerg\w*|without|free of|no|avoid|exclude|dont eat|cant eat|cannot eat)\b/.test(
      s.replace(/\bno (?:meat|spice|chilli|more than|higher than)\b/g, '')
    ) ||
    /[a-z]-free\b/.test(s)
  )
    plan.unverified = true
  if (
    /\b(?:zero spice|spice (?:level )?0|non[ -]?spicy|no spice|no chilli|not (?:at all )?spicy|spice[ -]free)\b/.test(
      s
    )
  )
    f.max_spice = 0
  else if (/\b(mild|less spicy|low spice|kam spicy)\b/.test(s)) f.max_spice = 2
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
    f.max_spice != null ||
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
  // Split only after removing allergy lists and restaurant names. Each
  // clause is parsed independently so quantities stay with their own dish.
  if (split && /\b(?:and|or)\b|[,&+]/.test(s)) {
    const parts = s
      .split(/\s*(?:,\s*(?:and |or )?|\band\b|\bor\b|[&+])\s*/)
      .map((part) => parse(part, false))
      .filter((part) => part.filters.query || part.dishId)
    if (parts.length > 1) {
      if (f.max_spice === 0 && !parts.some((x) => x.filters.max_spice === 0))
        for (const part of parts) part.filters.max_spice = 0
      if (/\bor\b/.test(s)) plan.alternatives = parts
      else plan.items = parts
    }
  }
  return plan
}

// Optional structured extraction for paraphrases. It has no tool, user or catalogue access.
const suggestion = z
  .object({
    query: z.string().trim().min(2).max(60).optional(),
    cuisine: z.enum(cuisines).optional(),
    min_spice: z.number().int().min(0).max(5).optional(),
    max_spice: z.number().int().min(0).max(5).optional(),
    max_eta_minutes: z.number().int().positive().optional()
  })
  .strict()
export async function interpret(text, ai) {
  if (!ai.model || !ai.key) return null
  try {
    const response = await fetch(ai.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ai.key },
      signal: AbortSignal.timeout(6000),
      redirect: 'error',
      body: JSON.stringify({
        model: ai.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'Extract only explicit food preferences, translating to English. Return a JSON object with optional properties query (dish name), cuisine, min_spice or max_spice (0-5), max_eta_minutes. Return {} for vague, unsafe or unrelated requests. Never infer missing values.'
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
