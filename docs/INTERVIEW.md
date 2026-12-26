# Five-minute Twiggy Genie demonstration

## Before the interview

For a reproducible local demo, run `npm ci`, `npm test`, `npm run eval` and `npm run build -- --verify` beforehand. Start the server with `npm start`. Open [Genie](http://127.0.0.1:3000) in a private window. The [automatic guest session](../README.md#test-login) starts with a Bengaluru vegetarian profile, an empty cart and a ₹500 budget.

Prepare the [Inspector CLI](../README.md#connect-an-mcp-client) and the [evaluation report](../eval-results.json). Keep secrets, developer tools, terminal history and provider dashboards off the shared screen. Use the local planner unless you have already configured a free Groq account and verified it with `npm run test:llm`. Check the visible mode on each reply. Do not present a fallback as a model call.

## 0:00–0:45 · Show the shared architecture

Open the diagram in [ARCHITECTURE.md](../ARCHITECTURE.md). Trace a chat turn through the official SDK client, the bearer-protected Streamable HTTP endpoint and the shared commerce handlers. Mention the six cities, 120 restaurants and 3,000 dishes. Restaurant descriptions are discarded when the seed is built. PostgreSQL holds production state when configured, and local SQLite works without a network service.

## 0:45–1:35 · Find a meal and inspect the trace

Enter “Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian.” Expand the tool trace. Read the actual dish, price, ETA and cart contents. Explain how the local planner extracts restrictions before discovery. When enabled, Groq can request a search or a restaurant menu. Application code validates arguments and owns cart edits and consent.

Try “make it two”. If that exceeds the hard cap, show how the original cart stays intact. Select **Clear cart** or type “clear cart”.

## 1:35–2:25 · Show a safety failure that was fixed

Enter “add paneer”, then “I am allergic to dairy”, “review cart” and “yes”. Show the checkout warning and empty order history. Explain how a late restriction used to be lost at review, how it now changes the cart revision and why the database checks every line again. Clear the cart. Mention that the sample labels cannot establish cross-contact safety.

## 2:25–3:15 · Demonstrate ambiguity and edits

Enter “dosa or idli” and answer by name. Clear the cart. Enter “add two dosas and three idlis”. Ask “make it two” and reply “idli”. Show the independent quantities. Explain that the batch succeeds or rolls back together, and that the assistant asks a single question when more than one item could be edited. Clear the cart.

## 3:15–4:15 · Prove consent and status changes

Enter “order seven D0001”. Check that the total exceeds ₹2,000. Say “yes” once, then show that there is still no order. Say “yes” again. Show the order history and track the order. The status advances every 30 seconds. Cancellation is available only while placed or accepted.

Explain that the server binds a five-minute, single-use ID to an owner, cart revision and exact snapshot. The first approval rotates the ID for a high total. An edit invalidates it. Chat additionally checks the displayed prompt ID. A third-party client must collect human consent.

## 4:15–5:00 · Show external interoperability and honest results

Show the Inspector verification from `npm run test:inspector`. This invokes all eight tools against a separate disposable user. An empty cart there illustrates isolation. Explain that the HTTP evaluation endpoint creates a new user for every call.

Show 35/40 strict successes. For intent 5, the Pune menu has no paneer biryani. The agent can propose an available substitute, obtain consent to preview, and request checkout approval separately. That alternative still counts as a miss for the original request. Four substitutes completed. Intent 34 had no eligible vegetarian alternative under the cap. End by naming the actual database and model mode used for the demo.
