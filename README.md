# Twiggy Genie

An ordering assistant for Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. The web chat and third-party MCP clients use the same eight commerce tools. All orders and delivery events are simulated.

![Genie with a live cart and editable preferences](docs/genie.png)

## Run locally

Use Node.js 22.19+ or 24 and npm. The app loads the supplied 120 restaurants and 3,000 dishes from JSON at startup. The original IDs are preserved. No API key or separate database service is required.

```sh
npm ci
npm start
```

Open [Genie](http://127.0.0.1:3000). In Windows PowerShell use `npm.cmd` if local execution policy blocks `npm.ps1`. Node 22 may print an experimental SQLite warning.

You start in a fresh guest profile with a vegetarian diet, Bengaluru delivery, no declared allergens and a ₹500 budget. Select the location or **Edit** to change preferences. **Sign in → Create an account** copies preferences to a new account with an empty cart. The address is a label. Supply coordinates to change the ETA from the city-centre estimate.

Try these conversations, clearing the cart between them.

- “Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian.” Check the preview and answer “yes” or “no”.
- “Spicy paneer”, “make it two”, “swap the paneer for something less spicy”, “yes”. If the total exceeds your budget, confirm the amount again.
- “Something nice” triggers one question. “Show me dosa” lists choices. “Kuch teekha 300 ke andar” and “haan” illustrate the limited Hinglish vocabulary.
- “Track order”, “cancel order”, or “my usual”. Reordering uses the latest non-cancelled order and checks the current menu and profile before previewing it.

Expand the tool count to see live calls and results. The microphone fills the message box for review. The speaker button enables spoken replies. Speech availability depends on browser support, microphone permission and a secure context. Browser speech services may process audio remotely.

## Get a bearer token

`POST /api/eval/token` creates a **fresh isolated user on every call**. Keep the same token throughout a scenario. Sessions last seven days unless revoked.

```sh
curl -sS http://127.0.0.1:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

```json
{"token":"<opaque user token>"}
```

PowerShell example

```powershell
$base = 'http://127.0.0.1:3000'
$profile = @{diet='veg'; allergens=@('peanut'); city='Bengaluru'; budget=500}
$session = Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body ($profile | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($session.token)" }
Invoke-RestMethod "$base/api/cart" -Headers $headers
```

Profiles accept `veg`, `jain`, `eggetarian` or `nonveg`. Supported allergen labels include `peanut`, `tree_nut`, `dairy`, `egg`, `soy`, `gluten` and `shellfish`. `nuts` excludes both nut groups. Fish is matched against dish names. Unknown profile allergens are rejected. These checks depend on the sample labels and cannot establish cross-contact safety in a real kitchen.

## Connect an MCP client

Use **Streamable HTTP** at `http://127.0.0.1:3000/mcp` or the deployed HTTPS origin with the same path. Set the request header `Authorization: Bearer <token>`. The server uses stateless HTTP POST with JSON responses. Clients should accept both `application/json` and `text/event-stream`. Browser cookies alone cannot authorize MCP.

For MCP Inspector, use Node 22.19+ and a disposable token. In the same PowerShell window as the example above, run

```powershell
npx.cmd -y @modelcontextprotocol/inspector@2.13.0 --cli "$base/mcp" --transport http --header "Authorization: Bearer $($session.token)" --method tools/list
npx.cmd -y @modelcontextprotocol/inspector@2.13.0 --cli "$base/mcp" --transport http --header "Authorization: Bearer $($session.token)" --method tools/call --tool-name get_menu --tool-arg restaurant_id=R001
```

The repo also includes a repeatable Inspector smoke test with an ephemeral server and disposable data.

```sh
npm install --prefix .tools/inspector --ignore-scripts @modelcontextprotocol/inspector@2.13.0
npm run test:inspector
```

Inspector discovered all eight tools and completed a test checkout. Each tool advertises JSON input and output schemas and returns structured content plus text. Tool errors carry `isError`.

| Tool | Example arguments and behavior |
| --- | --- |
| `search_restaurants` | `{"cuisine":"South Indian","veg_only":true,"max_price":300,"min_rating":4,"max_eta_minutes":30,"min_spice":4}` |
| `get_menu` | `{"restaurant_id":"R001","exclude_allergens":["peanut"]}` |
| `add_to_cart` | `{"dish_id":"D0001","quantity":1}`. Optional mode is `add`, `set`, `replace`, `remove` or `clear`. Replace uses `replace_dish_id` for the old item. |
| `view_cart` | `{}` returns line items, totals, revision, address, ETA and budget flags. |
| `preview_order` | `{}` issues a single-use `confirmation_id` valid for five minutes. Show the full preview and wait for consent. |
| `place_order` | `{"confirmation_id":"<from preview>"}`. On `CONFIRM_AGAIN`, show the amount, wait for a second yes and submit the **new** ID. No order exists until `PLACED`. |
| `track_order` | `{"order_id":"<uuid>"}` or `{}` for the most recent order. |
| `cancel_order` | `{"order_id":"<uuid>"}` during PLACED or ACCEPTED. |

Search is scoped to the profile city, defaults to open restaurants, and filters at dish level. `max_price` is per serving. Genie applies explicit spending limits to the whole cart. A profile budget is a threshold for additional approval. Any cart above the budget or above ₹2,000 needs two approvals. Changes and new previews invalidate old IDs. External clients are responsible for showing previews and collecting human consent.

## Commerce and chat HTTP API

All amounts are integer rupees with no added fees. The same bearer works for authenticated REST requests. The browser uses an HttpOnly, SameSite=Strict cookie.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/signup`, `POST /api/login` | Email and password of 8–128 characters. Signup also takes a nested `profile`. Both issue a session. |
| `POST /api/guest`, `POST /api/logout` | Create an isolated demo session or revoke the current session. |
| `GET /api/profile`, `PUT /api/profile` | Read or replace the profile. Optional `address`, `lat` and `lng`. Changing city, diet or allergens clears the cart. |
| `GET /api/restaurants`, `GET /api/restaurants/:restaurant_id/menu` | Same filters as the MCP tools via query string. Separate allergen labels with commas. |
| `GET /api/cart`, `POST /api/cart`, `DELETE /api/cart` | Read, edit or clear a single-restaurant cart. Supply `expected_revision` to reject stale edits. |
| `POST /api/orders/preview`, `POST /api/orders` | Preview and place with the same confirmation rules as MCP. |
| `GET /api/orders`, `GET /api/orders/:order_id`, `POST /api/orders/:order_id/cancel` | History, status and cancellation. |
| `POST /api/chat`, `POST /api/chat/reset` | Send `{"text":"..." }` for an NDJSON stream or start a fresh conversation while retaining the cart. |
| `GET /api/events`, `GET /health` | Authenticated SSE for cart revisions and order status, plus a public health check. |

## Evaluation

```sh
npm test
npm run eval
npm run test:browser
```

The browser test uses installed Chrome through Playwright Core. Set `BROWSER_CHANNEL=msedge` to use Edge. Screenshots are written to `.runtime/`. The integration tests exercise authorization, menu filters, injection isolation, unsafe writes, stale and concurrent approvals, closure after preview, lifecycle, cancellation, multi-turn edits, consent and substitutions.

### Recorded local run

| Sample intents | Task success | Constraint violations | Mean MCP calls per task | Mean task latency | Model cost |
| --- | --- | --- | --- | --- | --- |
| 40 | 35/40 (87.5%) | 0 | 3.17 | 58.58 ms | US$0 |

[Per-intent outcomes](eval-results.json) include responses, failure reasons, tool counts and elapsed time. Recorded on Windows with Node 22.19. The harness creates fresh users, sends the sample text through the chat HTTP endpoint, traverses real loopback MCP calls and answers yes to valid previews. It inspects the original dish records, cart and order history independently. Timing includes chat, automatic follow-ups and verification reads after user creation. The artificial word delay, optional remote model, browser rendering, human response time and hosting cost are excluded. The score is for this finite suite, which repeats some templates across cities.

**Five unfulfilled requests** remain counted as failures. Pune has no paneer biryani for intent 5. Delhi and Pune lack chicken biryani for 15 and 29. Mumbai and Hyderabad have no dessert restaurants for 20 and 34. Genie offers an alternative where available or declines. Intent 6 names an absent merchant, so the grader requires an explanation and no addition. A separate integration test checks every seeded restaurant for injection leakage.

For intent 5, the agent now quotes a real paneer alternative and asks before substituting. Accepting the substitution opens a preview. Two further approvals are required for the ₹2,280 cart. The regression test verifies that the first checkout approval creates no order.

## Deployment

```sh
docker compose up --build -d
```

The container runs as an unprivileged user and stores SQLite in the `twiggy-data` volume. Compose binds to loopback on port 3000. For remote access, put a TLS reverse proxy on the same host, forward the original Host header and Authorization, disable response buffering for chat and SSE, and set `COOKIE_SECURE=true` and `PUBLIC_ORIGIN=https://your-host`. Alternatively deploy the Dockerfile as one persistent service with a writable volume mounted at `/app/.runtime`. Point the evaluator at that origin's `/api/eval/token` and `/mcp`.

| Setting | Default |
| --- | --- |
| `HOST`, `PORT` | `127.0.0.1`, `3000` locally. Container host is `0.0.0.0`. |
| `DB_PATH` | `.runtime/twiggy.sqlite` |
| `ORDER_STEP_MS` | 30000 per simulated phase |
| `GENIE_MODEL`, `GENIE_KEY`, `GENIE_URL` | Optional OpenAI-compatible JSON extraction for unrecognized requests. Supply both model and key to enable. The default URL is the OpenAI chat completions endpoint. |

The default planner runs locally. Its vocabulary is bounded. When enabled, the optional model receives the unmatched user utterance and can propose search fields only. It never receives bearer tokens, merchant descriptions or confirmation IDs. Do not put credentials in the repository. The public evaluation route is intended for the challenge. Apply upstream traffic limits and plan data retention before exposing it at scale.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the state machine and trust boundaries. The source catalogue and intents are from the [supplied Twiggy Genie v1 dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip). The three food photographs are illustrative generated artwork.
