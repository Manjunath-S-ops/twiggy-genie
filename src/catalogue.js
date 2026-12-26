import { z } from 'zod'
import catalogue from '../.seed/catalogue.json' with { type: 'json' }

export const centres = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Pune: [18.5204, 73.8567],
  Chennai: [13.0827, 80.2707],
  Hyderabad: [17.385, 78.4867]
}
const aliases = {
  peanuts: 'peanut',
  ground_nut: 'peanut',
  ground_nuts: 'peanut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  almonds: 'tree_nut',
  almond: 'tree_nut',
  walnuts: 'tree_nut',
  walnut: 'tree_nut',
  pistachios: 'tree_nut',
  pistachio: 'tree_nut',
  pea_nuts: 'peanut',
  pea_nut: 'peanut',
  moongfali: 'peanut',
  soybean: 'soy',
  soybeans: 'soy',
  shell_fish: 'shellfish',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  tree_nuts: 'tree_nut',
  eggs: 'egg',
  milk: 'dairy',
  lactose: 'dairy',
  soya: 'soy',
  wheat: 'gluten',
  shrimp: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  crab: 'shellfish'
}
export const allergen = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(40)
  .transform((a) => a.replace(/[- ]+/g, '_'))
  .transform((a) => aliases[a] || a)
  .pipe(z.enum(['peanut', 'tree_nut', 'nuts', 'dairy', 'soy', 'gluten', 'egg', 'shellfish', 'fish']))
export const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg'])
export const city = z
  .string()
  .trim()
  .transform((c) => c.replace(/^bangalore$/i, 'Bengaluru'))
  .transform((c) => Object.keys(centres).find((x) => x.toLowerCase() === c.toLowerCase()))
  .pipe(z.enum(Object.keys(centres)))
export const profileSchema = z
  .object({
    city,
    diet,
    allergens: z.array(allergen).max(20).default([]),
    budget: z.number().int().positive().max(100000).default(500),
    address: z.string().trim().min(1).max(180).default('City centre'),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional()
  })
  .refine((p) => (p.lat == null) === (p.lng == null), 'Supply both coordinates or neither')

// scripts/seed.js removes untrusted merchant descriptions before the app loads.
export const restaurants = catalogue.restaurants
const dishes = catalogue.dishes
export const byRestaurant = new Map(restaurants.map((r) => [r.id, r]))
export const byDish = new Map(dishes.map((d) => [d.id, d]))
export const menus = Map.groupBy(dishes, (d) => d.restaurant_id)

export class Problem extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}
export function check(test, code, message, status) {
  if (!test) throw new Problem(code, message, status)
}

export function travel(r, p) {
  const [lat, lng] = p.lat == null ? centres[p.city] : [p.lat, p.lng]
  const rad = Math.PI / 180
  const a =
    Math.sin(((lat - r.lat) * rad) / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(r.lat * rad) * Math.sin(((lng - r.lng) * rad) / 2) ** 2
  const km = 12742 * Math.asin(Math.sqrt(Math.min(1, a)))
  return { distance_km: +km.toFixed(2), travel_minutes: Math.ceil((km * 60) / 25) }
}
export function stricterDiet(...diets) {
  return ['jain', 'veg', 'eggetarian', 'nonveg'].find((t) => diets.includes(t))
}
function allowed(d, t) {
  if (!t || t === 'nonveg') return true
  if (t === 'eggetarian') return d.veg_type !== 'nonveg'
  return d.veg_type === 'veg' && (t !== 'jain' || d.jain_friendly)
}
function conflicts(d, allergens) {
  return allergens.some(
    (a) =>
      d.allergens.includes(a) ||
      (a === 'nuts' && d.allergens.some((x) => x === 'peanut' || x === 'tree_nut')) ||
      (a === 'fish' && /\bfish\b/i.test(d.name))
  )
}
export function matchesRestrictions(d, filters = {}) {
  return (
    allowed(d, filters.diet) &&
    !conflicts(d, filters.exclude_allergens ?? []) &&
    d.eta_minutes <= (filters.max_eta_minutes ?? Infinity)
  )
}
export function guard(d, p) {
  check(d, 'DISH_NOT_FOUND', 'Dish not found.', 404)
  const r = byRestaurant.get(d.restaurant_id)
  check(r.city === p.city, 'OUTSIDE_CITY', 'This restaurant does not deliver to your city.')
  check(r.is_open, 'CLOSED', 'This restaurant is closed.')
  check(allowed(d, p.diet), 'DIET', d.name + ' conflicts with your diet.')
  check(!conflicts(d, p.allergens), 'ALLERGEN', d.name + ' contains an excluded allergen.')
  return r
}
export function menuFor(r, p, f = {}) {
  check(r, 'RESTAURANT_NOT_FOUND', 'Restaurant not found.', 404)
  check(r.city === p.city, 'OUTSIDE_CITY', 'This restaurant does not deliver to your city.')
  const trip = travel(r, p)
  const matches = menus
    .get(r.id)
    .filter(
      (d) =>
        allowed(d, p.diet) &&
        allowed(d, f.diet) &&
        (!f.veg_only || d.veg_type === 'veg') &&
        !conflicts(d, [...p.allergens, ...(f.exclude_allergens || [])]) &&
        d.price <= (f.max_price ?? Infinity) &&
        d.price >= (f.min_price ?? 0) &&
        d.spice_level >= (f.min_spice ?? 0) &&
        d.spice_level <= (f.max_spice ?? 5) &&
        d.prep_minutes + trip.travel_minutes <= (f.max_eta_minutes ?? Infinity) &&
        d.rating >= (f.min_dish_rating ?? 0) &&
        (!f.query || d.name.toLowerCase().includes(f.query.toLowerCase()))
    )
    .map((d) => ({ ...d, eta_minutes: d.prep_minutes + trip.travel_minutes }))
  matches.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.price - b.price)
  return { restaurant: { ...r, ...trip }, dishes: matches }
}

export function search(p, f) {
  const results = []
  for (const r of restaurants) {
    if (
      r.city !== p.city ||
      (f.city && p.city !== f.city) ||
      (!r.is_open && !f.include_closed) ||
      r.rating < (f.min_rating ?? 0) ||
      (f.cuisine && !r.cuisine.toLowerCase().includes(f.cuisine.toLowerCase()))
    )
      continue
    const q = f.query?.toLowerCase()
    const whole = q && [r.id, r.name, r.cuisine].some((s) => s.toLowerCase().includes(q))
    const { restaurant, dishes } = menuFor(r, p, whole ? { ...f, query: undefined } : f)
    if (dishes.length)
      results.push({
        ...restaurant,
        min_price: Math.min(...dishes.map((d) => d.price)),
        eta_minutes: Math.min(...dishes.map((d) => d.eta_minutes)),
        matching_dishes: dishes.slice(0, f.dishes_per_restaurant ?? 3)
      })
  }
  return {
    restaurants: results
      .sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes)
      .slice(0, f.limit ?? 20)
  }
}
