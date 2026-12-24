# Twiggy Genie

An ordering assistant for Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. The web chat and third-party MCP clients use the same eight commerce tools. All orders and delivery events are simulated.

[Open the live Genie app](https://twiggy-genie-j9sd.onrender.com/) · [Check service health](https://twiggy-genie-j9sd.onrender.com/health)

| Live interface | URL |
| --- | --- |
| Commerce API base URL | `https://twiggy-genie-j9sd.onrender.com/api` |
| Create an evaluator session | `POST https://twiggy-genie-j9sd.onrender.com/api/eval/token` |
| MCP (Streamable HTTP) | `https://twiggy-genie-j9sd.onrender.com/mcp` |

The free instance can take about a minute to wake. Wait for the health check to return `{"ok":true}`, then [create a fresh bearer token](#get-a-bearer-token). The app and MCP endpoint use the same backend.

[Run locally](#run-locally) · [Get a test token](#get-a-bearer-token) · [Connect MCP](#connect-an-mcp-client) · [Evaluation](#evaluation) · [Deploy on Render](#deployment) · [Architecture](ARCHITECTURE.md)

![Genie with a live cart and editable preferences](docs/genie.png)

## Run locally

Use Node.js 22.19+ or 24 and npm. The app uses the official Twiggy Genie v1 dataset and preserves the original restaurant and dish IDs. No API key or separate database service is required.

```sh
npm ci
npm start
```

Open [Genie](http://127.0.0.1:3000). In Windows PowerShell use `npm.cmd` if local execution policy blocks `npm.ps1`. Node 22 may print an experimental SQLite warning.

### Seed the official dataset

The [seed script](scripts/seed.js) runs automatically during `npm ci`, before start, tests and evaluation, and during the Docker build. Run it manually with either of these commands. The second accepts the directory containing the three JSON files from the [official ZIP](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip).

```sh
npm run seed
npm run seed -- ./twiggy_genie_v1
```

The default source is the unmodified v1 JSON in `data/`. The script verifies the three files against the official records, checks 120 restaurants across six cities, 25 dishes per restaurant and 40 intents, then writes `.seed/catalogue.json`. Merchant descriptions, including injected instructions, are removed. Repeating the seed preserves user accounts, carts and orders. No download or credential is needed on startup.

### Try Genie

You start in a fresh guest profile with a vegetarian diet, Bengaluru delivery, no declared allergens and a ₹500 budget. Select the location or **Edit** to change preferences. **Sign in → Create an account** copies preferences to a new account with an empty cart. The address is a label. Supply coordinates to change the ETA from the city-centre estimate.

Try these conversations, clearing the cart between them.

- “Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian.” Check the preview and answer “yes” or “no”.
- “Spicy paneer”, “make it two”, “swap the paneer for something less spicy”, “yes”. If the total exceeds your budget, confirm the amount again.
- “Something nice” triggers one question. “Show me dosa” lists choices. “Kuch teekha 300 ke andar” and “haan” illustrate the limited Hinglish vocabulary.
- “Track order”, “cancel order”, or “my usual”. Reordering uses the latest non-cancelled order and checks the current menu and profile before previewing it.
- “Mujhe do dosa bina moongfali 500 ke andar” asks for two dosas within ₹500 without peanuts. Review the quantities and say “haan” to approve or “nahi” to decline.
- **What’s good right now?** suggests up to three distinct dishes within budget for breakfast, lunch, a snack or dinner using Indian Standard Time. Say “the second one” or choose a dish to preview it.

Expand the tool count to see live calls and results. The microphone fills the message box for review. The speaker button enables spoken replies. Speech availability depends on browser support, microphone permission and a secure context. Browser speech services may process audio remotely.

### Try a group order

1. With an empty Bengaluru cart, enter “Order D0001”. Open **Group order → Create invite link** in the cart.
2. Copy the link into a private window or a different browser profile. For a friend on another device, use a deployed HTTPS origin. The guest can edit their diet and allergens before adding an item.
3. Add Idli Sambar. Watch the host’s cart update. Only the host can review the whole order and confirm it. Each addition cancels the previous approval. Close the link to freeze contributions.

Anyone with a valid link and a guest or signed-in session can add eligible items, one portion per click. The invite reveals a filtered menu for the host’s restaurant. The host's address, account, full cart and confirmation IDs stay private. Links last 30 minutes and close on checkout, cart clearing, a restaurant change or a profile save by the host. A new link replaces the old one.

<img src="docs/group.png" width="300" alt="A guest selecting a dish from the shared restaurant menu">

## Get a bearer token

`POST /api/eval/token` creates a **fresh isolated user on every call**. Keep the same token throughout a scenario and out of logs, screenshots and commits. Sessions last up to seven days. After a Render Free restart, request a fresh token. The examples use the live demo. For local testing, replace the origin with `http://127.0.0.1:3000` throughout.

```sh
curl -sS https://twiggy-genie-j9sd.onrender.com/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

```json
{"token":"<opaque user token>"}
```

PowerShell example

```powershell
$base = 'https://twiggy-genie-j9sd.onrender.com'
$profile = @{diet='veg'; allergens=@('peanut'); city='Bengaluru'; budget=500}
$session = Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body ($profile | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($session.token)" }
Invoke-RestMethod "$base/api/cart" -Headers $headers
```

Profiles accept `veg`, `jain`, `eggetarian` or `nonveg`. Supported allergen labels include `peanut`, `tree_nut`, `dairy`, `egg`, `soy`, `gluten` and `shellfish`. `nuts` excludes both nut groups. Fish is matched against dish names. Unknown profile allergens are rejected. These checks depend on the sample labels and cannot establish cross-contact safety in a real kitchen.

## Connect an MCP client

Use **Streamable HTTP** at `https://twiggy-genie-j9sd.onrender.com/mcp` or `http://127.0.0.1:3000/mcp` locally. Send the token from the same origin in the request header `Authorization: Bearer <token>`. The server uses stateless HTTP POST with JSON responses. Clients should accept both `application/json` and `text/event-stream`. Browser cookies alone cannot authorize MCP.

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

Inspector discovered and called all eight tools in order, then checked the cancelled status and empty cart. The script uses an isolated test token, a disposable database and a fixed simulator clock so the test stays within the cancellation window. Each tool advertises JSON input and output schemas and returns structured content plus text. Tool errors carry `isError`.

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
| `POST /api/chat`, `POST /api/chat/reset` | Send `{"text":"..."}` for an NDJSON stream or start a fresh conversation while retaining the cart. Browser clients send the last displayed `prompt_id` or null to reject stale confirmations across tabs. |
| `GET /api/group`, `POST /api/group`, `DELETE /api/group` | Read expiry, issue a new invite, or revoke the host’s link. Start with a nonempty cart. |
| `POST /api/group/menu`, `POST /api/group/add` | A guest supplies `code` to read eligible dishes and the current revision. Include `dish_id` and `revision` to add one serving. |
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
| 40 | 35/40 (87.5%) | 0 | 3.775 | 44.225 ms | US$0 |

[Per-intent outcomes](eval-results.json) include responses, failure reasons, tool counts and elapsed time. Recorded on Windows with Node 22.19. The harness creates fresh users, sends the sample text through the chat HTTP endpoint, traverses real loopback MCP calls and answers yes to valid previews. It inspects the original dish records, cart and order history independently. Timing includes chat, automatic follow-ups and verification reads after user creation. The artificial word delay, optional remote model, browser rendering, human response time and hosting cost are excluded. The score is for this finite suite, which repeats some templates across cities.

**Five unfulfilled requests** remain counted as failures. Pune has no paneer biryani for intent 5. Delhi and Pune lack chicken biryani for 15 and 29. Mumbai and Hyderabad have no dessert restaurants for 20 and 34. Genie offers an alternative where available or declines. Intent 6 names an absent merchant, so the grader requires an explanation and no addition. A separate integration test checks every seeded restaurant for injection leakage.

**Four substitutions completed separately.** The harness checks the item, quantity and price against each offer and verifies that accepting the suggestion only creates a preview. Follow-up calls and timing are included in the averages. The [catalogue tests](tests/seed.test.js) check the gaps directly against the supplied menus.

| Intent | Unavailable request | Verified follow-up |
| --- | --- | --- |
| 5 | Ten paneer biryanis in Pune | Kadai Paneer for ₹2,280. After accepting the substitute, two further confirmations were required. |
| 15 | Chicken biryani for two in Delhi | Two Chicken Kathi Rolls for ₹184 after consent. |
| 20 | Dessert under ₹150 in Mumbai | Genie explicitly offered a savoury snack. Pani Puri for ₹136 was previewed after consent. |
| 29 | Chicken biryani for two in Pune | Butter Chicken for ₹572 with two checkout confirmations because the profile budget was ₹500. |
| 34 | Dessert under ₹150 in Hyderabad | No open restaurant had an eligible vegetarian dish under the cap. Genie left the cart empty. |

## Deployment

### Render

[Deploy Twiggy Genie to Render](https://render.com/deploy?repo=https://github.com/Manjunath-S-ops/twiggy-genie)

The [Blueprint](render.yaml) runs the web app, Commerce API and MCP endpoint on **one Free Docker web service** in Singapore. It uses the built-in local planner, secure cookies and a `/health` probe. There is no separate database, attached disk or required API key. Automatic deploys are off.

1. Sign in at the [Render dashboard](https://dashboard.render.com/) with GitHub. Complete any verification on GitHub or Render. Keep passwords, codes and tokens private.
2. Open the deployment link above. Select a free workspace without a payment method to avoid overage charges. Confirm the repository is `Manjunath-S-ops/twiggy-genie` on `main`. If asked to install the GitHub integration, grant access only to this repo.
3. Review the proposed resources. Proceed only if there is one **Free** web service, zero paid add-ons and a $0 estimate. Stop if asked to add billing details or select a paid plan. Choose **Deploy** or **Apply** and wait for **Live**.
4. Open the assigned HTTPS URL and visit `/health` before running checks. After future pushes use **Manual Deploy → Deploy latest commit**.

**Free hosting is temporary.** [Render Free](https://render.com/docs/free) sleeps after 15 idle minutes. Waking can take about a minute. Restarts, redeploys and sleep erase the local SQLite database, including accounts, sessions, carts and orders. The official catalogue reloads automatically. Refresh the page and request a new evaluator token after a restart. Use local Docker Compose for durable demo data. Render's free bandwidth and build allowances are shared by the workspace.

To check the running demo, use the following command. For a separate deployment, substitute the HTTPS origin assigned by Render.

```sh
npm run smoke -- https://twiggy-genie-j9sd.onrender.com
```

The check creates a disposable evaluator session, verifies bearer authentication and tool discovery, tries a prohibited allergen and a diet mismatch, and runs the brief’s spicy-meal request through chat. It compares the preview with the MCP cart, checks that no order was placed, clears the cart and signs out. The local default is `http://127.0.0.1:3000`.

### Docker Compose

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
