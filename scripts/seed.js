import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Fingerprints of the parsed JSON in the official Twiggy Genie v1 archive.
// Ignore whitespace and platform line endings without accepting changed records.
const fingerprints = {
  restaurants: '884d20d717be780951d9aa3ca81552f33307ca4eca2c169df90cb51472cf9070',
  dishes: '69624ae42d1e7f8d5b9f9262359fe0fcc886debaf1cd2389dc76558f67790a0d',
  intents: 'b658a378826ea02389a84c99f663cccb932bf9a3b33de650685fe59db868d19d'
}
const root = resolve(import.meta.dirname, '..')
const source = resolve(process.argv[2] ?? resolve(root, 'data'))
function records(name) {
  const data = JSON.parse(readFileSync(resolve(source, name + '.json'), 'utf8'))
  const fingerprint = createHash('sha256').update(JSON.stringify(data)).digest('hex')
  if (fingerprint !== fingerprints[name])
    throw Error(name + '.json differs from the official Twiggy Genie v1 dataset. Seed aborted.')
  return data
}
const restaurants = records('restaurants').map(
  ({ id, name, city, cuisine, lat, lng, rating, is_open, open_hours, price_band }) => ({
    id,
    name,
    city,
    cuisine,
    lat,
    lng,
    rating,
    is_open,
    open_hours,
    price_band
  })
)
const dishes = records('dishes')
const intents = records('intents')
const menus = Map.groupBy(dishes, (dish) => dish.restaurant_id)
if (
  restaurants.length !== 120 ||
  new Set(restaurants.map((r) => r.city)).size !== 6 ||
  restaurants.some((r) => menus.get(r.id)?.length !== 25) ||
  new Set(dishes.map((d) => d.id)).size !== 3000 ||
  intents.length !== 40
)
  throw Error('Invalid Twiggy v1 catalogue or evaluation suite.')

// Only the sanitized catalogue goes into the serving image. Never touch the user database.
const destination = resolve(root, '.seed')
mkdirSync(destination, { recursive: true })
const output = resolve(destination, 'catalogue.json')
const temp = output + '.' + process.pid + '.tmp'
writeFileSync(temp, JSON.stringify({ restaurants, dishes }) + '\n')
renameSync(temp, output)
console.log(
  'Twiggy v1 verified and seeded. 6 cities, 120 restaurants, 3,000 dishes, 40 evaluation cases.'
)
