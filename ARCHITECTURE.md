# Architecture

## Request path

One Node service hosts three interfaces. They share a single transactional store. The process boundary stays small enough to run a real Streamable HTTP round trip in tests.

```mermaid
flowchart LR
    Browser["Genie web UI"] -->|NDJSON chat| Planner["Genie planner"]
    Planner -->|SDK client over loopback| MCP["POST /mcp"]
    External["External MCP client"] -->|Bearer| MCP
    Browser -->|Profile, cart, history| REST["Commerce REST API"]
    Guest["Invited friend"] -->|Session + invite code| Shared["Filtered menu and append-only access"]
    Shared --> Store
    MCP --> Tools["Zod contracts and commerce handlers"]
    REST --> Tools
    Seed["Validated v1 seed"] --> Catalog["Catalogue and policy checks"]
    Tools --> Catalog
    Tools --> Store[(SQLite)]
    Store -->|Timed status projection| Events["GET /api/events"]
    Events -->|SSE| Browser
```

- [server.js](src/server.js) owns HTTP authentication, request validation, rate limits, streams and REST routes.
- [mcp.js](src/mcp.js) registers the same eight typed operations for each authenticated MCP request. Each stateless transport closes with its response. Result objects are validated and sent as structured content and text.
- [seed.js](scripts/seed.js) builds a clean catalogue from the official dataset. [catalogue.js](src/catalogue.js) loads that file, builds indices, computes travel time and restricts menu visibility and writes.
- [store.js](src/store.js) owns user sessions, cart edits, revisions, checkout transactions, order history and cancellation.
- [intent.js](src/intent.js) extracts constraints. [genie.js](src/genie.js) selects the tool sequence, consumes the responses and produces a user-facing answer.

## Dataset boundary

The seed script checks SHA-256 fingerprints of the parsed and reserialized official v1 JSON. Line endings and formatting can vary. Changing a record fails the seed before it replaces the previous output. It checks the six-city catalogue, the 25-dish menu for every restaurant, 3,000 unique dish IDs and the 40 sample requests. It copies only the allowed restaurant fields and publishes the generated file by renaming a temporary file in the same directory.

The Docker build runs the seed in a separate stage. The final image receives only the generated catalogue, application, public assets and production dependencies. It excludes the raw description text and evaluation intents. Seeding never connects to the user database. The evaluator reads the original source records separately so it can check results against the supplied IDs and labels.

## State and isolation

| Relation | Key and purpose |
| --- | --- |
| users | Random ID, optional unique email, salted scrypt verifier, validated profile, cart revision and current conversation state |
| sessions | SHA-256 digest of an opaque random bearer, owner reference and expiry |
| lines | One row per owner and dish with a positive bounded quantity |
| approvals | One outstanding approval per owner with ID digest, cart revision, exact snapshot, expiry and stage |
| invites | One link per host with a unique secret digest, restaurant, expiration and the request restrictions at creation |
| orders | UUID, owner, immutable cart and delivery snapshot, placement and optional cancellation timestamps |

Authentication selects the owner before tool execution. No tool accepts an owner ID. Order reads and cancellations include the owner in the SQL predicate. Guest and evaluation users cannot log in by email. The evaluation path creates new accounts even when two profiles are identical. Data and the active Genie conversation persist across restarts. A pending Genie conversation includes the current approval secret, so the database volume needs the same access protections as an application secret.

## Why confirmation lives in code

A language model can omit a step, retry a call or repeat hostile text. Only the checkout transaction can commit an order. Both HTTP and MCP use that transaction.

1. A successful cart edit or profile replacement increments the revision, drops any approval and clears stale dialog state. Diet, allergen or city changes also clear the cart. A failed replacement rolls back without removing the previous line.
2. Preview checks ownership, availability, diet, allergens and all lines, then computes the total and ETA from catalogue data. It replaces any previous approval with a new random 256-bit ID bound to this exact snapshot for five minutes.
3. Placement starts `BEGIN IMMEDIATE`, selects the owner's matching approval and verifies time, revision, restrictions and snapshot. The caller cannot submit a price or override the checks.
4. If the total is above ₹2,000 or the profile budget, stage one rotates the ID and returns `CONFIRM_AGAIN`. No order is written. The stage-two ID requires another call. Either threshold alone is enough. Both together still need two approvals.
5. Final placement inserts the order, empties the cart and consumes approval in one commit. A concurrent replay cannot create a second order.

Genie accepts a narrow set of explicit affirmatives only immediately after a preview. Other turns clear the pending conversational approval. A yes to a proposed substitution only requests the preview. The offer has a distinct browser prompt ID, so a stale reply cannot select a newer substitute. In an external client the server proves that the correct preview and required stages occurred. The client must collect consent from the human. A bearer holder can operate their own tools directly.

Every displayed browser preview has its own random `prompt_id`, distinct from the checkout secret. The web app sends the ID it last displayed, or null. If another tab has since received a different preview or advanced to stage two, the stale answer cannot trigger a tool call. Each cart edit invalidates all approvals, including edits from MCP clients and invited friends.

## How a group order stays with one owner

The host creates a 30-minute invitation for a cart with a selected restaurant. The link carries a random 256-bit code in its URL fragment. The guest page removes the fragment and sends the code in an authenticated POST body. SQLite stores only the digest. An invite grants access to the filtered menu and one operation that adds a single portion. Each friend still uses their own session. The host's session, full cart, address, order history and budget are never returned to the guest.

The server checks the link, restaurant, host profile, guest diet and allergens, request restrictions and remaining explicit spending allowance in one transaction. A guest addition requires the revision shown when the guest opened the menu. The same edit function used by MCP updates the host’s cart and invalidates pending approval. SSE refreshes the host’s panel. Closing or replacing the link, changing restaurant, emptying the cart, saving a profile or completing checkout ends access. A friend can select dishes that fit both profiles. Guests should check their own selections because a group can contain other dishes.

## When Genie asks and when it acts

The local planner extracts cuisine, dish, merchant, quantity, exclusions, spice bounds, rating, price and ETA. It keeps relevant restrictions across follow-ups. Explicit spending limits use the remaining cart allowance divided by requested servings. “Under” is strict. “Within” is inclusive.

A vague request or missing edit target leads to a single question. Explicit preferences lead to filtered search or menu retrieval. Ranking combines dish and restaurant ratings, delivery time, price, light-meal preferences and a penalty for exceeding the default budget. Browse requests return choices. A concrete ordering request can modify the cart and create a preview. Substitution requires separate consent if the requested dish is unavailable. The agent can still misunderstand unfamiliar phrases, multiple simultaneous edits or unsupported ingredients.

“What’s good right now?” uses the Asia/Kolkata clock to rank breakfast dishes from 05:00, lunch from 11:00, dinner from 18:00 to 23:00 and snacks at other hours. Ranking happens after filtering. Genie stores up to three dish IDs in order so a reply such as “the second one” selects the displayed option. It checks the dish again before adding it. Repeat orders use today’s menu, current profile, new exclusions, ETA and spending cap.

An optional model can parse unfamiliar wording into a small set of search fields. It never picks a tool or authorizes checkout. In the default path no text leaves the service. Genie calls the listener on a fixed loopback address with the current session credential. A per-user lock serializes simultaneous chat turns. Tool summaries sent to the browser omit credentials and confirmation IDs.

The catalogue drops the description field at ingestion. All eight seeded injections are isolated before any ranking, chat or tool output. Restaurant metadata does not participate in the planner's control flow. Profiles act as a floor on restrictions. Even an explicit `nonveg` search cannot loosen a vegetarian profile.

An unsuccessful search retains the stated allergen, diet, ETA and spending limits for the next selection. When a dessert is unavailable, Genie can search for a savoury snack under those same restrictions. It labels the alternative, quotes the price and asks before adding anything. It never increases the spending cap to make a substitute fit.

## Simulation and operations

- Travel uses the Haversine distance from the restaurant to supplied coordinates or a city centre. Travel minutes equal the ceiling of distance in kilometres times 60 divided by 25. Dish ETA adds prep minutes. One kitchen prepares cart items concurrently, so cart ETA takes the longest prep plus travel once.
- The dataset's `is_open` flag is authoritative. A closed restaurant may be inspected, but it cannot accept additions or orders. Hours are informational.
- Order status advances from PLACED through ACCEPTED, PREPARING and OUT_FOR_DELIVERY to DELIVERED every 30 seconds by default. Deriving phase from the persisted placement timestamp keeps the simulator running across restarts. Cancellation is terminal and restricted to the first two phases. Accelerated simulation time is independent of the displayed delivery estimate.
- Chat streams tool start, tool result, text deltas and final state using NDJSON. A separate SSE feed checks the owner's order history and cart revision each second and pushes changes, including those made through external MCP sessions. Browser speech input remains editable before submission.
- The [Render Blueprint](render.yaml) runs the browser, Commerce API and MCP endpoint on a single Free Docker web service. No paid disk, external database, model key or background worker is provisioned. The process listens on the supplied port and serves `/health` for readiness. TLS terminates at Render, with secure cookies and one trusted proxy hop.
- [Render Free](https://render.com/docs/free) discards SQLite state on sleep, restart or redeploy. The catalogue survives in the image. After a cold start, create a new guest session or evaluator token. Local Compose uses a persistent volume. For multiple replicas, move state to a shared transactional database, coordinate turns across replicas and replace local event polling with a shared event stream. The current evaluation route creates demo accounts without garbage collection.

## Evaluation and walkthrough

[scripts/eval.js](scripts/eval.js) runs all 40 samples in a disposable database through HTTP. It grades pre-approval order history, response type, requested items and quantities where applicable, menu constraints and the complete post-approval snapshot. It counts refusals only where expected. The grader does not treat missing exact meals as successes.

An early run falsely flagged 17 orders because fields appeared in different JSON key orders in REST and SDK results. The evaluator now compares the full objects structurally. The real unmet bulk order in Pune led to a separate test for the conversation from a quoted alternative through both approvals. The exact request stays a miss. [tests/edge.test.js](tests/edge.test.js) also covers time limits, grouped prices and coordinated exclusions.

The recorded run passed 35 of 40 tasks with zero recorded constraint violations. Four of the five missing requests completed separately with simulated consent to a substitute. The fifth had no eligible item within budget. [tests/seed.test.js](tests/seed.test.js) checks these supply gaps independently of the search implementation. The [Inspector script](scripts/inspector.js) invokes all eight tools in a separate disposable server, checking the exact preview, placement, tracking and cancellation. CI builds the Docker image and exercises its HTTP and MCP interfaces using [smoke.js](scripts/smoke.js).
