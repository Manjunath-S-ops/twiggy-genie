# Twiggy Genie

An ordering assistant for Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. The web chat and third-party MCP clients use the same eight commerce tools. All orders and delivery events are simulated.

[Open the live Genie app](https://twiggy-genie-j9sd.onrender.com/) · [Check service health](https://twiggy-genie-j9sd.onrender.com/health)

| Live interface | URL |
| --- | --- |
| Commerce API base URL | `https://twiggy-genie-j9sd.onrender.com/api` |
| Create an evaluator session | `POST https://twiggy-genie-j9sd.onrender.com/api/eval/token` |
| MCP (Streamable HTTP) | `https://twiggy-genie-j9sd.onrender.com/mcp` |

The free instance can take about a minute to wake. Once the health check returns `{"ok":true}`, open the app for automatic guest access. For API or MCP testing, [create a fresh bearer token](#get-a-bearer-token) on the same host.

[Test Login](#test-login) · [Feature Status](#feature-status) · [Run locally](#run-locally) · [Connect MCP](#connect-an-mcp-client) · [AI Usage Log](#ai-usage-log) · [Evaluation](#evaluation) · [Architecture](ARCHITECTURE.md) · [Five-minute demo](docs/INTERVIEW.md)

## Test Login

**Guest access.** Open [Genie](https://twiggy-genie-j9sd.onrender.com/) in a fresh private window. The app creates a guest session automatically when there is no active session. No shared email or password is required. The default guest is vegetarian, with Bengaluru delivery, no declared allergens and a ₹500 budget.

**Personal test account.** Choose **Sign in → Create an account**. Enter an email address you control and a unique password of 8–128 characters. Select **Create account**. The new account copies your guest preferences and starts with an empty cart and order history. Use **Sign in** to reopen that account later.

**API and MCP evaluation.** Send a profile as JSON to `POST /api/eval/token`. Each call creates a separate user. Keep the returned `token` private and reuse it as `Authorization: Bearer <token>` on the same host throughout the scenario. The browser guest cookie cannot authorize MCP. See the [curl and PowerShell examples](#get-a-bearer-token).

## Feature Status

These results cover the submitted code. The storage backend and AI provider depend on the environment where the app runs.

| Feature | Status | What was checked |
| --- | --- | --- |
| Catalogue and discovery | Verified | With an unrestricted profile per city and closed restaurants included for inspection, the [catalogue test](tests/regression.test.js) found all 3,000 official dish IDs across 120 restaurants in six cities. |
| Ordering conversation | Verified | Quantity edits, substitutions, explicit spending limits, diet, allergens, ETA and approval checks are covered by [regression tests](tests/regression.test.js). |
| MCP and Commerce API | Verified | [MCP Inspector](scripts/inspector.js) called all eight tools over authenticated Streamable HTTP. REST and MCP share the commerce handlers. |
| Guest, account and group flows | Verified | [Browser tests](scripts/browser.js) exercised desktop and mobile layouts, account access, shared carts and live updates. |
| Groq discovery | Optional, live-tested | All three [live checks](scripts/verify-ai.js) executed the expected read tool. The local planner also works without a model key. |
| Storage | Verified | SQLite and local PostgreSQL passed 121 tests each. A [Neon restart check](scripts/verify-build.js) restored the same session and cart. |
| Order fulfilment | Simulated | Placement, tracking and cancellation update application state. No merchant receives an order and no payment is taken. |
| Voice input and playback | Browser-dependent | Microphone access and speech support depend on the browser and device. Text chat works independently. |
| Official evaluation | 35/40 exact | Four other requests completed with consent to a substitute. One had no eligible alternative. The [evaluation report](eval-results.json) records zero constraint violations. |

![Genie with a live cart and editable preferences](docs/genie.png)

## Run locally

Use Node.js 22.19+ or 24 and npm. The app uses the official Twiggy Genie v1 dataset and preserves the original restaurant and dish IDs. No API key or separate database service is required.

```sh
npm ci
npm start
```

Open [Genie](http://127.0.0.1:3000). In Windows PowerShell use `npm.cmd` if local execution policy blocks `npm.ps1`. Node 22 may print an experimental SQLite warning.

Run `npm run build -- --verify` for a local production build without Docker. It seeds the official data, stages the sanitized catalogue, server, web assets and locked production dependencies under a fresh `.runtime/production-*` directory, and starts the built entry point on loopback with a disposable database. The smoke test exercises all eight tools, user isolation and checkout. Run `node src/main.js` inside that directory to serve the build again.

### Seed the official dataset

The [seed script](scripts/seed.js) runs automatically during `npm ci`, before start, tests and evaluation, and during the Docker build. Run it manually with either of these commands. The second accepts the directory containing the three JSON files from the [official ZIP](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip).

```sh
npm run seed
npm run seed -- ./twiggy_genie_v1
```

The default source is the unmodified v1 JSON in `data/`. The script verifies the three files against the official records, checks 120 restaurants across six cities, 25 dishes per restaurant and 40 intents, then writes `.seed/catalogue.json`. Merchant descriptions, including injected instructions, are removed. Repeating the seed preserves user accounts, carts and orders. No download or credential is needed on startup.

### Try Genie

Select the location or **Edit** to change preferences. The address is a label. Supply coordinates to change the ETA from the city-centre estimate.

Try these conversations, clearing the cart between them.

- “Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian.” Then try “Make it two.”, “Show my cart.”, “Confirm my order.” and “Track my order.” The ₹300 limit covers the entire cart. Review the quantity before confirming.
- “Spicy paneer”, “make it two”, “swap the paneer for something less spicy”, “yes”. If the total exceeds your budget, confirm the amount again.
- “Add two dosas and three idlis” selects a kitchen that can provide the entire meal. Try “make it two” and answer the item question by name, dish ID or position.
- “Add paneer”, “I am allergic to dairy”, “Review cart”, “yes” leaves the order history unchanged. Replace the conflicting dish or clear the cart before trying again.
- “Give me completely non-spicy food” requests spice level zero. “Order dosa or idli” asks which one you want before adding anything.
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

## AI Usage Log

ChatGPT and Codex assisted with development. This log summarizes their contributions by task.

| Task | Assistance and outcome |
| --- | --- |
| Architecture | ChatGPT helped explain the design choices around a shared commerce store, HTTP and MCP interfaces, and the separation of model suggestions from checkout authorization. Codex checked those boundaries against the implementation. |
| Implementation | Codex refined the Groq tool definitions, updated the conversation handler and added regression tests for confirmation and cart limits. It also checked the PostgreSQL implementation against the SQLite behaviour. |
| Debugging | Codex reproduced two failures in the five-turn order flow. It added “Confirm my order.” to the existing prompt-bound approval check and clarified the Groq tool schema after the model put dietary restrictions into a literal dish-name search. |
| Testing | Codex ran the automated suites, the 40 official intents, MCP Inspector, browser tests and live Groq and Neon checks. It checked the saved order through a separate database connection and verified the [GitHub Actions run](https://github.com/Manjunath-S-ops/twiggy-genie/actions/runs/51959277110). |
| Documentation | ChatGPT helped organize the evaluator instructions and explain trade-offs. Codex updated the README, architecture notes and walkthrough, and checked the reported results against the test output. |

**Runtime inference.** The app runs independently of ChatGPT and Codex. In Groq mode, `openai/gpt-oss-20b` is the default model. It can propose `search_restaurants` or `get_menu`. The planner validates the proposal, applies the user's restrictions and executes the read through MCP. Application code handles edits, consent, placement and tracking. The [official evaluation](#evaluation) used the local planner. Its score is separate from the live Groq checks.

## Choose an AI mode

Use an existing private environment file or copy [.env.example](.env.example) to `.env` locally. Start, development, verification and migration scripts read `.env.local` followed by `.env`. Shell variables take priority. Keep both files out of source control. On a host, set secrets in its environment. The browser never needs a provider key.

| Setting | Behaviour and reply trace |
| --- | --- |
| `AI_PROVIDER=local` | Default without credentials. Genie parses requests, calls the official MCP client and renders results locally. No provider calls. |
| `AI_PROVIDER=groq` | Set `GROQ_API_KEY` privately. The default `GROQ_MODEL` is `openai/gpt-oss-20b`. Eligible discovery turns use [Groq function calling](https://console.groq.com/docs/tool-use/local-tool-calling) with selected read schemas from MCP. A successful call appears as **Groq · MCP tool call**. |
| `AI_PROVIDER=extractor` | The earlier optional HTTPS JSON extractor uses `GENIE_MODEL`, `GENIE_KEY` and optionally `GENIE_URL`. It suggests search fields for unmatched wording. The local planner chooses the tools. |
| **Local fallback** | An attempted provider path lacked credentials, timed out, returned an unusable call or failed. Inspect the reason in the trace. The local planner continues or asks a question. |

The final chat event includes `agent.mode` (`local`, `groq`, `extractor` or `fallback`). Groq success records the tool, provider time and token counts when provided. Routine edits, approvals, tracking and cancellation stay local even in Groq mode. Model-only suggestions require a user selection. Providers receive the eligible user utterance and, for Groq, read tool definitions and a relevant restaurant ID. Do not enter personal information or secrets in messages. The app does not send stored credentials, user profiles, merchant descriptions, checkout IDs or cart snapshots to a model.

Only configure a provider on an account with approved free access. With an enabled key, `npm run test:llm` makes live requests using disposable local users and fails if a fallback is mistaken for success. Without credentials, it explicitly skips. The 40-case benchmark always uses the local planner, independent of provider settings.

## Get a bearer token

`POST /api/eval/token` creates a **fresh isolated user on every call**. Keep the same token throughout a scenario and out of logs, screenshots and commits. Sessions last up to seven days. A restarted server can reuse sessions when the underlying database survives. For hosted testing, replace `http://127.0.0.1:3000` with `https://twiggy-genie-j9sd.onrender.com` throughout the examples.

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

Use **Streamable HTTP** at `https://twiggy-genie-j9sd.onrender.com/mcp` or `http://127.0.0.1:3000/mcp` locally. Send the token from the same origin in the request header `Authorization: Bearer <token>`. The server uses stateless HTTP POST with JSON responses. Clients should accept both `application/json` and `text/event-stream`. Browser cookies alone cannot authorize MCP.

For the Inspector UI, launch `npx -y @modelcontextprotocol/inspector@2.13.0`. Choose **Streamable HTTP**, enter the full `/mcp` URL, set the Authorization header to `Bearer <token>`, connect and list tools. Use the same origin and token for the whole scenario. For local browser-origin checks you can use the CLI below instead. Avoid sharing a screen with visible tokens.

For MCP Inspector CLI, use Node 22.19+ and a disposable token. In the same PowerShell window as the example above, run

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
| `add_to_cart` | `{"dish_id":"D0001","quantity":1}`. Optional mode is `add`, `set`, `replace`, `remove` or `clear`. Replace uses `replace_dish_id` for the old item. For atomic additions supply `{"items":[{"dish_id":"D0001","quantity":2},{"dish_id":"D0005","quantity":3}]}`. |
| `view_cart` | `{}` returns line items, totals, revision, address, ETA and budget flags. An explicit cap appears as `max_total`. A conflicting cart has `checkout_blocked: true`. |
| `preview_order` | `{}` issues a single-use `confirmation_id` valid for five minutes. Show the full preview and wait for consent. |
| `place_order` | `{"confirmation_id":"<from preview>"}`. On `CONFIRM_AGAIN`, show the amount, wait for a second yes and submit the **new** ID. No order exists until `PLACED`. |
| `track_order` | `{"order_id":"<uuid>"}` or `{}` for the most recent order. |
| `cancel_order` | `{"order_id":"<uuid>"}` during PLACED or ACCEPTED. |

Search is scoped to the profile city, defaults to open restaurants, and filters at dish level. `max_price` is per serving. Genie applies explicit spending limits to the whole cart. A profile budget is a threshold for additional approval. Any cart above the budget or above ₹2,000 needs two approvals. Changes and new previews invalidate old IDs. External clients are responsible for showing previews and collecting human consent.

The supplied catalogue contains spice levels **0 through 5**. Use `max_spice: 0` to request unspiced dishes. For catalogue inspection, use one unrestricted profile per city, `include_closed: true` and `dishes_per_restaurant: 25`. All 3,000 dishes are discoverable, including 430 with zero spice. Closed restaurants still reject orders.

Genie combines stated exclusions with the saved profile. Cart-specific allergies, diets, delivery limits and spending caps survive reviews, edits and external cart changes. Clearing the cart or completing checkout ends the request. Save lasting allergies in your profile. A new explicit budget can replace a prior cap. Quoting a price cannot increase it. Allergy checks depend on the supplied ingredient labels and cannot establish cross-contact safety.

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
| `POST /api/chat`, `POST /api/chat/reset` | Send `{"text":"..."}` for an NDJSON stream or reset the conversation while retaining the cart. To approve, send `{"text":"yes","prompt_id":"<ID from the displayed done event>"}`. Each substitution, preview and second approval has a distinct ID. Missing or stale IDs cannot approve a prompt. |
| `GET /api/group`, `POST /api/group`, `DELETE /api/group` | Read expiry, issue a new invite, or revoke the host’s link. Start with a nonempty cart. |
| `POST /api/group/menu`, `POST /api/group/add` | A guest supplies `code` to read eligible dishes and the current revision. Include `dish_id` and `revision` to add one serving. |
| `GET /api/events`, `GET /health` | Authenticated SSE for cart revisions and order status, plus a public health check. |

## Evaluation

```sh
npm test
npm run test:regression
npm run eval
npm run test:browser
npm run test:inspector
npm run build -- --verify
```

The browser test uses installed Chrome through Playwright Core. Set `BROWSER_CHANNEL=msedge` to use Edge. Screenshots are written to `.runtime/`. The integration tests exercise authorization, menu filters, injection isolation, unsafe writes, stale and concurrent approvals, closure after preview, lifecycle, cancellation, multi-turn edits, consent and substitutions.

### Submission verification on 26 December 2026

| Run on 40 official intents | Strict task success | Constraint violations | Mean MCP calls per task | Mean task latency | Model cost |
| --- | --- | --- | --- | --- | --- |
| [Report saved in `10a359e`](https://github.com/Manjunath-S-ops/twiggy-genie/blob/10a359e/eval-results.json) | 35/40 (87.5%) | 0 | 3.775 | 44.225 ms | US$0 |
| Current checkout, SQLite | 35/40 (87.5%) | 0 | 3.775 | 105.275 ms | US$0 |
| Current checkout, local PostgreSQL 17.12 | 35/40 (87.5%) | 0 | 3.775 | 226.625 ms | US$0 |

All runs used the local planner. The 40 inputs have 13 distinct prompts. Both current database runs matched on every reply, tool count, substitution and safety outcome. The original grader and official files are unchanged. Timings reflect individual local runs and exclude cloud network latency. The [saved report](eval-results.json) is the current SQLite run. The official benchmark used local databases. Hosted Neon was tested separately with the production smoke and restart checks. The official results do not measure Groq performance.

Live Groq `openai/gpt-oss-20b` passed 3/3 checks through `npm run test:llm` using isolated SQLite. Each response reported Groq mode and executed the expected MCP tool. The search, menu lookup and spicy-meal preview took 2,111 ms, 884 ms and 848 ms respectively. Billed cost was unavailable.

The production build also ran the [five-turn regression](tests/regression.test.js) with live Groq and Neon PostgreSQL 18.7 from a fresh Bengaluru vegetarian profile. The first turn took 31.16 seconds, including 2.991 seconds for Groq (456 input and 232 output tokens). The four follow-ups used local decision logic and Neon storage. The timings below are individual observations.

| Turn | Verified outcome | Elapsed |
| --- | --- | --- |
| Spicy vegetarian meal under ₹300, within 30 minutes, no peanuts | Groq called `search_restaurants`. The preview showed one Mysore Masala Dosa (D2114), spice 4, no listed allergens, ₹272, 18 minutes. | 31.160 s |
| Make it two. | Two would cost ₹544. The cart retained one portion and no order was placed. | 6.801 s |
| Show my cart. | A fresh preview showed the same portion and total. Order history was still empty. | 11.346 s |
| Confirm my order. | The current prompt authorized one simulated order. The cart emptied. | 11.017 s |
| Track my order. | The same order returned `PLACED`. An independent Neon connection matched the saved order snapshot after shutdown. | 8.929 s |

| Independent verification | Local result |
| --- | --- |
| Automated tests | 121 passed on each backend with Node 22.19, 0 failed, 0 skipped. All 121 also passed on SQLite with Node 24.24. |
| Migration and restart | [PostgreSQL integration test](checks/postgres.test.js) passed, including login, retained limits, pending approvals, import refusal into a populated target and a concurrent two-instance replay. |
| Catalogue parity | MCP search and menus matched all 3,000 official dish IDs across 120 restaurants in six cities. Unrestricted menus previously returned 2,570. |
| MCP Inspector | Discovered and invoked all eight tools over authenticated Streamable HTTP, then checked cancellation and the empty cart. |
| Chrome via Playwright | Desktop, mobile, accounts, suggestions, live updates, group order, second approval and a late dairy declaration passed. |
| Production Node build | Passed on Node 22.19 and 24.24 with SQLite. The Neon verifier also exercised all eight tools, checked the cart directly with the server stopped and restored the session and cart after restart. |
| Deployment configuration | Both YAML files passed schema validation. The [Render Blueprint](render.yaml) requires PostgreSQL, uses secure cookies, disables automatic deployment and defaults to the local planner. |
| Docker image | [GitHub Actions for `67c0f06`](https://github.com/Manjunath-S-ops/twiggy-genie/actions/runs/51959277110) built and started the production image and passed its HTTP and MCP smoke checks. |

`npm run test:regression` runs the 93 conversational and commerce regressions. The Inspector command requires the [local Inspector installation](#connect-an-mcp-client) above. Production checks start the server on loopback. The Neon check uses hosted storage.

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

## PostgreSQL and migration

Local SQLite remains available when `DATABASE_URL` is unset. Use `REQUIRE_POSTGRES=true` for a persistent deployment. Startup fails if the URL is then missing, the database is unreachable or the schema has not been applied. There is no automatic failover to another database.

1. Use an existing free Neon project or local PostgreSQL. Keep the database near the service. Use a pooled `DATABASE_URL` and a direct `DATABASE_URL_UNPOOLED` for migrations. The migration command falls back to `DATABASE_URL` when the direct URL is absent. Use a migration role allowed to create the `twiggy` schema. Remote connections verify TLS certificates.
2. Run `npm ci` then `npm run db:migrate`. Schema initialization is repeatable. For a fresh database this is enough.
3. To preserve an existing SQLite installation, pause writes, create an SQLite-consistent backup including committed WAL changes and keep the original private. Run `npm run db:migrate -- --from-sqlite "/path/to/backup.sqlite"` against an **empty** destination. The importer reads the source without changing it, verifies integrity and row counts and imports all tables in one transaction. It refuses to merge into a populated destination. Do this before enabling public traffic.
4. Configure the app with the [pooled Neon connection URL](https://neon.com/docs/connect/connection-pooling), `REQUIRE_POSTGRES=true` and preferably a separate runtime role with schema usage, table read/write and sequence usage privileges. Verify `/health`, sign in and check an existing cart and order history before retiring SQLite. For rollback before new writes, restore the original configuration and file. After new writes, reconcile the databases first.
5. For independent testing set `TEST_DATABASE_URL` in the shell to a **local, disposable** PostgreSQL administrator database with database-creation privileges, then run `npm run test:postgres`. The test creates a new uniquely named database. For the full suite use a separate empty local database, initialize it with `db:migrate`, then set `TWIGGY_TEST_POSTGRES` to that same test URL for `npm test` or `npm run eval`. Use a fresh database for each full test run. Unset test variables afterwards. The harness ignores the application's production database URL.

### Connect Neon and verify persistence

Use [Neon CLI](https://neon.com/docs/cli/init) with an existing project. Sign in through the browser. From the project root, replace the IDs below with your own. The local link in `.neon` is ignored by Git. Review the plan before applying [neon.ts](neon.ts). Only PostgreSQL is needed.

```sh
neon login
neon init -y --org-id YOUR_ORG --project-id YOUR_PROJECT --branch production --services postgres
neon config plan
neon deploy
```

Alternatively, set both connection strings privately from the Neon Connect panel. Set `REQUIRE_POSTGRES=true`. When an existing SQLite database needs importing, complete step 3 above **before** creating test accounts.

```sh
npm run db:migrate
npm run build
npm run verify:postgres -- .runtime/production-REPLACE_WITH_BUILD_SUFFIX
npm start
```

Use the exact directory printed by the build. The verifier starts the production app on loopback with SQLite disabled and the local planner selected. It creates synthetic evaluation accounts and a simulated cancelled order in the configured database. It exercises all eight MCP tools, stops the server, checks the cart through an independent PostgreSQL connection, restarts and compares the restored cart. Use a test branch for repeated runs. The ordinary `npm run build -- --verify` stays on temporary SQLite.

If local DNS refuses Neon hostnames, `NEON_DNS_FALLBACK=true` enables an optional lookup through Google Public DNS over HTTPS for failed Neon lookups only. This sends the endpoint hostname to the resolver. Credentials stay on the TLS connection to Neon. Leave it disabled on hosts with working DNS.

## Deployment

### Render

[Deploy Twiggy Genie to Render](https://render.com/deploy?repo=https://github.com/Manjunath-S-ops/twiggy-genie)

The [Blueprint](render.yaml) defines one Free Docker web service and no paid add-ons. It expects an existing PostgreSQL database and leaves automatic deployment off. Check the service's deploy history for its active commit.

1. If the service uses SQLite, **export any needed data before restarting it**. [Render Free](https://render.com/docs/free) can discard filesystem changes on sleep, restart or redeployment. Follow the [migration instructions](#postgresql-and-migration) before switching databases.
2. Check the Docker CI job for the intended commit. Sign in to Render with GitHub and select the existing service. Confirm the Free plan with no paid add-ons.
3. Set `DATABASE_URL` as a private environment variable, `REQUIRE_POSTGRES=true`, `COOKIE_SECURE=true`, `HOST=0.0.0.0` and `AI_PROVIDER=local`. If using the optional model, select `groq` and add the provider key privately. Set `PUBLIC_ORIGIN` to the HTTPS origin if necessary. An existing service does not automatically acquire new Blueprint settings.
4. When authorized, manually deploy the intended revision. Verify the health endpoint, mint a new evaluator token, run the smoke test and confirm persisted state after a restart. Allow for a cold start on the free plan.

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
| `DB_PATH` | `.runtime/twiggy.sqlite` for local SQLite |
| `DATABASE_URL`, `REQUIRE_POSTGRES` | Unset locally. Required in the production Blueprint. |
| `AI_PROVIDER`, `GROQ_API_KEY`, `GROQ_MODEL` | Use `local` for no external requests. Choose `groq` with a private key for model-assisted discovery. |
| `ORDER_STEP_MS` | 30000 per simulated phase |
| `GENIE_MODEL`, `GENIE_KEY`, `GENIE_URL` | Optional OpenAI-compatible JSON extraction for unrecognized requests. Supply both model and key to enable. The default URL is the OpenAI chat completions endpoint. |

Never commit filled environment files or include them in a Docker image. The public evaluation route is intended for the challenge. Apply upstream traffic limits and plan data retention before exposing it at scale.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the state machine and trust boundaries. The source catalogue and intents are from the [supplied Twiggy Genie v1 dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip). The three food photographs are illustrative generated artwork.
