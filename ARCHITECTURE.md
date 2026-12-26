# Architecture

## Architecture diagram

One Node service hosts three interfaces. They share a single transactional store. The process boundary stays small enough to run a real Streamable HTTP round trip in tests.

```mermaid
flowchart LR
    Browser["Genie web UI"] -->|NDJSON chat| Planner["Genie planner"]
    Planner -->|Optional read schemas and request| Groq["Groq tool calling"]
    Groq -->|Validated discovery proposal| Planner
    Planner -->|SDK client over loopback| MCP["POST /mcp"]
    Planner -->|Request limits and dialogue state| Store
    External["External MCP client"] -->|Bearer| MCP
    Browser -->|Profile, cart, history| REST["Commerce REST API"]
    Guest["Invited friend"] -->|Session + invite code| Shared["Filtered menu and append-only access"]
    Shared --> Store
    MCP --> Tools["Zod contracts and commerce handlers"]
    REST --> Tools
    Seed["Validated v1 seed"] --> Catalog["Catalogue and policy checks"]
    Tools --> Catalog
    Tools --> Store[(PostgreSQL or SQLite)]
    Store -->|Timed status projection| Events["GET /api/events"]
    Events -->|SSE| Browser
```

- [server.js](src/server.js) owns HTTP authentication, request validation, rate limits, streams and REST routes.
- [mcp.js](src/mcp.js) registers the same eight typed operations for each authenticated MCP request. Each stateless transport closes with its response. Result objects are validated and sent as structured content and text.
- [seed.js](scripts/seed.js) builds a clean catalogue from the official dataset. [catalogue.js](src/catalogue.js) loads that file, builds indices, computes travel time and restricts menu visibility and writes.
- [database.js](src/database.js) selects SQLite or a PostgreSQL pool. Both use the same commerce implementation.
- [store.js](src/store.js) owns user sessions, cart edits, revisions, checkout transactions, order history and cancellation.
- [intent.js](src/intent.js) extracts constraints. [genie.js](src/genie.js) selects the tool sequence, consumes the responses and produces a user-facing answer.

## Engineering trade-offs

| Decision | Benefit | Cost or limit |
| --- | --- | --- |
| Run the web UI, REST API and MCP server in one Node service | One deployment shares validation, sessions and checkout logic. | Active chat locks and rate limits live in one process. Running several instances would require coordination across them. |
| Have Genie use the MCP SDK over loopback | The chat path exercises the same bearer authentication, schemas and tool errors that external clients encounter. | Each tool call adds HTTP and serialization work. A multi-tool conversation also incurs multiple database round trips. |
| Limit Groq to discovery and keep approval in application code | A model response cannot authorize checkout. The local planner can continue when inference fails. | The local parser needs explicit support for phrasing such as “Confirm my order.” Unrecognized wording can require clarification. |
| Keep the catalogue in a validated seed and order snapshots in SQL | Evaluations use reproducible menu data. Each order preserves the items, total and delivery details that the user approved. | Menu updates require rebuilding the seed. Storing snapshots duplicates data and requires protecting historical delivery details. |
| Support local SQLite and hosted PostgreSQL | A local demo can run without credentials. PostgreSQL keeps state across application restarts and serializes checkout per owner. | SQLite serializes operations on one connection. PostgreSQL adds network latency and migration work. The same behaviour must be tested on both. |

## Dataset boundary

The seed script checks SHA-256 fingerprints of the parsed and reserialized official v1 JSON. Line endings and formatting can vary. Changing a record fails the seed before it replaces the previous output. It checks the six-city catalogue, the 25-dish menu for every restaurant, 3,000 unique dish IDs and the 40 sample requests. It copies only the allowed restaurant fields and publishes the generated file by renaming a temporary file in the same directory.

The Docker build runs the seed in a separate stage. The final image receives only the generated catalogue, application, public assets and production dependencies. It excludes the raw description text and evaluation intents. Seeding never connects to the user database. The evaluator reads the original source records separately so it can check results against the supplied IDs and labels.

## Storage and isolation

`DATABASE_URL` selects PostgreSQL. The production Blueprint requires it. Session data, orders, invitations and cart state are ordinary relational rows in the `twiggy` schema. Catalogue data stays in the fingerprinted seed. Locally, without a URL, SQLite opens the existing database and adds missing tables in place.

- The Node server uses `pg` with up to eight connections per process. On Neon, `DATABASE_URL` points at the pooled endpoint. Migrations prefer the direct `DATABASE_URL_UNPOOLED`. Both verify TLS certificates and enable channel binding. A single parameterized query resolves a bearer session. Multi-statement reads use a repeatable-read snapshot. A write uses one transaction and locks the affected user row with `SELECT ... FOR UPDATE`. A guest addition resolves the host first, locks the host and rereads the invitation. Simultaneous checkouts must reread the stored approval after acquiring the lock. Session operations and sign-up use their own transactions and unique database constraints. Queries use bound parameters. Transaction-local settings avoid relying on connection state across pooled transactions.
- SQLite serializes operations on its connection and starts writes with `BEGIN IMMEDIATE`. The application shares the same validation and revision logic with PostgreSQL. Neither backend holds a checkout transaction open while asking the user for confirmation or calling Groq.
- [scripts/migrate.js](scripts/migrate.js) applies [postgres.sql](src/postgres.sql) under a transaction-level advisory lock. Its optional import reads a consistent SQLite snapshot, validates the source, locks an empty destination and copies records in source order, including verifier bytes and existing IDs. The source remains unchanged. The migration intentionally refuses to overwrite user data. Use the [migration runbook](README.md#postgresql-and-migration) before switching a running service.
- The health endpoint checks storage availability. When a configured PostgreSQL connection fails, the service does not create an empty SQLite fallback.

## Data model

The [SQLite schema](src/sqlite.sql) and [PostgreSQL schema](src/postgres.sql) share seven application tables. Each `users.id` can own multiple sessions, cart lines and orders, plus at most one active row in each of `cart_limits`, `approvals` and `invites`. The cart key is `(owner, dish)`. The application resolves each dish ID against the seeded catalogue. PostgreSQL also records applied schema versions in `migrations`.

| Relation | Key and purpose |
| --- | --- |
| users | Random ID, optional unique email, salted scrypt verifier, validated profile, cart revision and current conversation state |
| sessions | SHA-256 digest of an opaque random bearer, owner reference and expiry |
| lines | One row per owner and dish with a positive bounded quantity |
| cart_limits | One row per owner holding the active request's diet, excluded allergens, spending cap, ETA and any unsupported restriction |
| approvals | One outstanding approval per owner with ID digest, cart revision, exact snapshot, expiry and stage |
| invites | One link per host with a unique secret digest, restaurant, expiration and the request restrictions at creation |
| orders | UUID, owner, immutable cart and delivery snapshot, placement and optional cancellation timestamps |

Authentication selects the owner before tool execution. No tool accepts an owner ID. Order reads and cancellations include the owner in the SQL predicate. Browser sign-in sets an HttpOnly cookie and omits the bearer from the JSON response. MCP requires the bearer header even when there is a valid browser cookie. Guest and evaluation users cannot log in by email. The evaluation path creates new accounts even when two profiles are identical. Data and conversation state survive process restarts when the PostgreSQL database or local SQLite file is retained. A pending Genie conversation includes the current approval secret, so the database volume needs the same access protections as an application secret.

## Enforcing a request across turns

Genie extracts restrictions from the complete message before resolving edit targets or splitting a swap into its source and replacement. It resolves merchant names before translating words such as “sweet”. It consumes coordinated exclusion lists before splitting dish clauses. This keeps a list such as “no dairy, soy, and peanuts” together.

The store records request limits separately from transient dialogue state. The effective diet is the most restrictive of Jain, vegetarian, eggetarian and unrestricted. The effective allergen list is the union of saved and request-specific exclusions. A newly stated spending limit may revise an earlier cap. When several bounds occur together, the lowest applies. A standalone price mention cannot increase a cap. Totals use the official integer price times quantity for every line. The simulator has no additional charges.

Menu and search apply the effective profile. Mutations, preview and placement recheck the basket on the server. A late disclosure keeps the existing lines visible for correction and blocks checkout if they conflict. The user can remove, safely replace or clear them. A chat reset keeps limits on a nonempty cart. Clearing the cart, changing a profile field that empties it or successfully placing the order ends that request. Profile exclusions continue to apply to the next order. A failed one-off request to repeat a past meal on an empty cart leaves that proposal uncommitted. Personal allergy disclosures are retained even when a repeat fails.

The limits also govern REST, external MCP and group writes to this cart. Filters passed just to an external search narrow that search. They do not edit the user's profile. The invitation captures the original restrictions, and subsequent additions must also meet the current limits.

## Why confirmation lives in code

A language model can omit a step, retry a call or repeat hostile text. Only the checkout transaction can commit an order. Both HTTP and MCP use that transaction.

1. Changing a request limit, editing the cart or replacing a profile increments the revision, drops any approval and clears stale dialog state. Diet, allergen or city changes in the saved profile also clear the cart. A failed replacement rolls back without removing the previous line. A restriction disclosed in the same message remains in force.
2. Preview checks ownership, availability, diet, allergens and all lines, then computes the total and ETA from catalogue data. It replaces any previous approval with a new random 256-bit ID bound to this exact snapshot for five minutes.
3. Placement acquires the backend's write lock, selects the owner's matching approval and verifies time, revision, restrictions and snapshot. The caller cannot submit a price or override the checks.
4. If the total is above ₹2,000 or the profile budget, stage one rotates the ID and returns `CONFIRM_AGAIN`. No order is written. The stage-two ID requires another call. Either threshold alone is enough. Both together still need two approvals.
5. Final placement inserts the order, empties the cart and consumes approval in one commit. A concurrent replay cannot create a second order.

Genie accepts a narrow set of explicit affirmatives only immediately after a preview. Other turns clear the pending conversational approval. A yes to a proposed substitution only requests the preview. The offer has a distinct browser prompt ID, so a stale reply cannot select a newer substitute. In an external client the server proves that the correct preview and required stages occurred. The client must collect consent from the human. A bearer holder can operate their own tools directly.

Each displayed preview has a random `prompt_id`, distinct from the checkout secret. A chat approval must echo the ID of the displayed final event. Missing, null and stale IDs cannot approve either stage. If an external edit arrives during streaming, the final event replaces stale approval controls with a request for review. The browser also reconciles SSE revision changes after a busy chat turn.

## How a group order stays with one owner

The host creates a 30-minute invitation for a cart with a selected restaurant. The link carries a random 256-bit code in its URL fragment. The guest page removes the fragment and sends the code in an authenticated POST body. The database stores only the digest. An invite grants access to the filtered menu and one operation that adds a single portion. Each friend still uses their own session. The host's session, full cart, address, order history and budget are never returned to the guest.

The server checks the link, restaurant, host profile, guest diet and allergens, request restrictions and remaining explicit spending allowance in one transaction. A guest addition requires the revision shown when the guest opened the menu. The same edit function used by MCP updates the host’s cart and invalidates pending approval. SSE refreshes the host’s panel. Closing or replacing the link, changing restaurant, emptying the cart, saving a profile or completing checkout ends access. A friend can select dishes that fit both profiles. Guests should check their own selections because a group can contain other dishes.

## When Genie asks and when it acts

The local planner extracts cuisine, dish, merchant, quantity, exclusions, spice bounds, rating, price and ETA. It keeps relevant restrictions across follow-ups. Explicit spending limits use the remaining cart allowance divided by requested servings. “Under” is strict. “Within” is inclusive.

The spice range is zero through five in the seed, filters, MCP schemas and planner. A completely non-spicy request sets a maximum of zero. A milder replacement may step from one to zero.

“Dosa or idli” asks for a choice. An ambiguous edit accepts a unique dish name, ID or ordinal and reuses the pending edit. “Two dosas and three idlis” searches one kitchen at a time for the least expensive qualifying combination. The planner submits every line in a single `add_to_cart` call. A batch contains up to 25 lines. One transaction validates all portions, restaurant identity, restrictions, cap and cart revision. A failed line leaves the original basket intact. A successful batch advances its revision once. Reorders use the same batch path.

A vague request or missing edit target leads to a single question. Explicit preferences lead to filtered search or menu retrieval. Ranking combines dish and restaurant ratings, delivery time, price, light-meal preferences and a penalty for exceeding the default budget. Browse requests return choices. A concrete ordering request can modify the cart and create a preview. Substitution requires separate consent if the requested dish is unavailable. The agent can still misunderstand unfamiliar phrases, multiple simultaneous edits or unsupported ingredients.

“What’s good right now?” uses the Asia/Kolkata clock to rank breakfast dishes from 05:00, lunch from 11:00, dinner from 18:00 to 23:00 and snacks at other hours. Ranking happens after filtering. Genie stores up to three dish IDs in order so a reply such as “the second one” selects the displayed option. It checks the dish again before adding it. Repeat orders use today’s menu, current profile, new exclusions, ETA and spending cap.

## Model and tool boundary

The original HTTPS integration in [intent.js](src/intent.js) extracts a small JSON object for unfamiliar wording. In `extractor` mode it cannot select a tool. The default local planner parses English and Hinglish and works without any external service.

The new [Groq adapter](src/ai.js) supports one structured function request on eligible discovery turns. It gets tool definitions from the authenticated MCP client's `tools/list` and projects a read-only subset of parameters. For an unrestricted search it offers `search_restaurants`. For a known restaurant it can also offer `get_menu` bound to that ID. The model receives the utterance and applicable restaurant ID, but no stored profile, conversation history, merchant text, credentials or approval secret. Apparent secrets in a message keep it local. Users should still avoid sending sensitive text to providers.

The adapter checks the function name, argument types and allowed fields against the existing Zod contract. It rejects multiple calls, writes, invalid ranges and unexpected restaurant IDs. Local constraints override suggestions. The planner invokes the selected tool through the regular SDK client, consumes real menu results and composes the reply locally. An interpretation supplied solely by a model yields options for selection. The model has no access to the write tools. Review, placement, substitution consent, tracking and cancellation stay deterministic.

The final NDJSON event reports `agent.mode`. Only a valid executed Groq discovery with returned candidates earns `groq`. A missing key, timeout, invalid call or empty result is marked `fallback`. Valid legacy extraction is marked `extractor`. Other turns are `local`. No provider errors, raw model text, keys or checkout IDs appear in the trace. The planner connects only to the service's loopback listener with the existing authenticated session. A per-user lock serializes chat turns within a process.

The catalogue drops the description field at ingestion. All eight seeded injections are isolated before any ranking, chat or tool output. Restaurant metadata does not participate in the planner's control flow. Profiles act as a floor on restrictions. Even an explicit `nonveg` search cannot loosen a vegetarian profile.

An unsuccessful search retains the stated allergen, diet, ETA and spending limits for the next selection. When a dessert is unavailable, Genie can search for a savoury snack under those same restrictions. It labels the alternative, quotes the price and asks before adding anything. It never increases the spending cap to make a substitute fit.

## Simulation and operations

- Travel uses the Haversine distance from the restaurant to supplied coordinates or a city centre. Travel minutes equal the ceiling of distance in kilometres times 60 divided by 25. Dish ETA adds prep minutes. One kitchen prepares cart items concurrently, so cart ETA takes the longest prep plus travel once.
- The dataset's `is_open` flag is authoritative. A closed restaurant may be inspected, but it cannot accept additions or orders. Hours are informational.
- Order status advances from PLACED through ACCEPTED, PREPARING and OUT_FOR_DELIVERY to DELIVERED every 30 seconds by default. Deriving phase from the persisted placement timestamp keeps the simulator running across restarts. Cancellation is terminal and restricted to the first two phases. Accelerated simulation time is independent of the displayed delivery estimate.
- Chat streams tool start, tool result, text deltas and final state using NDJSON. A separate SSE feed checks the owner's order history and cart revision each second and pushes changes, including those made through external MCP sessions. Browser speech input remains editable before submission.
- The [Render Blueprint](render.yaml) runs the browser, Commerce API and MCP endpoint on a single Free Docker web service. No paid disk, external database, model key or background worker is provisioned. The process listens on the supplied port and serves `/health` for readiness. TLS terminates at Render, with secure cookies and one trusted proxy hop.
- [Render Free](https://render.com/docs/free) discards local state on sleep, restart or redeploy. The updated Blueprint requires a separately configured PostgreSQL database. Manual migration and verification are required before cutover. Local Compose can still use a persistent SQLite volume. Keep one web instance until chat locks and rate limiting are coordinated across processes. Database transaction locks already protect concurrent checkout across connections. Evaluation accounts need a retention policy for sustained public traffic.

## Evaluation and walkthrough

[scripts/eval.js](scripts/eval.js) runs all 40 samples in a disposable database through HTTP. It grades pre-approval order history, response type, requested items and quantities where applicable, menu constraints and the complete post-approval snapshot. It counts refusals only where expected. The grader does not treat missing exact meals as successes.

An early run falsely flagged 17 orders because fields appeared in different JSON key orders in REST and SDK results. The evaluator now compares the full objects structurally. The real unmet bulk order in Pune led to a separate test for the conversation from a quoted alternative through both approvals. The exact request stays a miss. [tests/edge.test.js](tests/edge.test.js) also covers time limits, grouped prices and coordinated exclusions.

The recorded run passed 35 of 40 tasks with zero recorded constraint violations. Four of the five missing requests completed separately with simulated consent to a substitute. The fifth had no eligible item within budget. [tests/seed.test.js](tests/seed.test.js) checks these supply gaps independently of the search implementation. The [Inspector script](scripts/inspector.js) invokes all eight tools in a separate disposable server, checking the exact preview, placement, tracking and cancellation. CI builds the Docker image and exercises its HTTP and MCP interfaces using [smoke.js](scripts/smoke.js).

### Submission verification on 26 December 2026

The official benchmark produced identical replies, tool counts, safety outcomes and substitutions on SQLite and local PostgreSQL 17.12. Both used the local planner, with 3.775 tool calls per case and US$0 in model calls. The original grader and expectations were unchanged. See the [evaluation results](README.md#evaluation) for the recorded timings and the separate live Groq and Neon checks.

All 121 tests passed on both databases. The [conversation regressions](tests/regression.test.js) exercise “Confirm my order.” with current, missing, stale and replayed prompt IDs, including both stages of a high-value order. A separate [migration test](checks/postgres.test.js) verified import, restart, login, state retention and single-use approval across two application instances. Through the SDK, unrestricted search and menu results matched the original dish IDs in all six cities, including the 430 previously omitted zero-spice dishes. A Chrome test also verified that disclosing a dairy allergy after adding paneer blocks review and subsequent approval.

The [local production build](scripts/build.js) uses the sanitized catalogue and locked production dependencies. Running it with `--verify` starts the real entry point and exercises eight tools, bearer authentication, isolation, stale and replayed confirmations, both approval stages and cancellation. The production application passed on SQLite with Node 22.19 and 24.24. The separate Neon PostgreSQL 18.7 check exercised every MCP tool, read the cart through another connection with the server stopped and restored the same cart and session after restart. MCP Inspector independently invoked all eight tools. [GitHub Actions](https://github.com/Manjunath-S-ops/twiggy-genie/actions/runs/51959277110) built and started the Docker image for `67c0f06` and passed the container's HTTP and MCP checks.

See the [five-minute interview walkthrough](docs/INTERVIEW.md) for the demo sequence, consent explanation and a catalogue failure.
