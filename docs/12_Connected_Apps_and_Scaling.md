# 12 · Connected apps (every action type) and scaling

Agents can act in the user's real apps through **Composio**, which holds the OAuth tokens. Agent-O-Phone stays the
gate: read-only tools run at once, and anything that sends, changes or deletes phones the user first.

![Connecting an app from the Apps page](images/dashboard-connect-app.png)

## How one action runs

```mermaid
sequenceDiagram
  participant Agent as Agent / built-in worker
  participant PAH as Agent-O-Phone
  participant C as Composio
  participant U as User's phone
  Agent->>PAH: use_app {tool, arguments, summary}
  PAH->>C: tool metadata (cached 1 h)
  PAH->>PAH: check toolkit, arguments, connection, agent policy
  PAH->>PAH: risk = stricter of (slug verbs, provider hints)
  alt read-only (low)
    PAH->>C: execute (inline)
    PAH-->>Agent: {status: done, result}
  else write / destructive
    PAH-->>Agent: {status: pending_approval, approval_id}
    PAH->>U: outbound call, spoken summary from template
    U->>PAH: approve (+ SMS code if high)
    PAH->>PAH: receipt bound to action hash
    PAH->>C: execute once (atomic claim)
    PAH-->>Agent: webhook / get_approval → execution result
  end
```

Code: `packages/core/src/tools.ts` (risk), `apps/server/src/integrations/` (Composio provider, validation, `useApp`),
`apps/server/src/executors/index.ts` (run-once executor), `apps/server/src/voice/speech.ts` (spoken templates).

### Risk rules (server-side, never from the agent)
- **High**: slug has a dangerous verb (delete, remove, merge, deploy, refund, pay, transfer, cancel, revoke, ...), the
  provider marks it `destructiveHint`, it writes to a money app (Stripe, PayPal, ...) or infrastructure (Vercel, AWS, ...),
  or it writes access/credential settings (collaborator, permission, token, webhook, member, billing). High needs voice + SMS code.
- **Low**: only when the slug verb is a read (get, list, fetch, search, ...) **and** the provider says `readOnlyHint`.
  In *cautious* mode reads are medium (data leaves the app).
- **Medium**: other writes (create, send, update, post, ...).
- **Unknown** verbs: high.
- A voice edit re-computes risk; the tier can only go up. An edit can never change which tool runs.

### Execution guarantees
- The executor re-verifies the ES256 receipt against the action hash, then claims the row with
  `UPDATE … WHERE execution_json IS NULL`. Concurrent or retried jobs cannot run a side effect twice (tested).
- Failed side effects are recorded and reported by SMS, **not retried** automatically.
- Results are stored (truncated to 16 KB) and returned to the agent through `get_approval` / webhook.

## Action catalogue and difficulty

| Area | Examples | How | Difficulty | Status |
|---|---|---|---|---|
| Email | Gmail / Outlook send, reply, draft, trash | Composio; AgentMail fallback | Easy | ✅ built (needs user to connect) |
| Chat | Slack, Discord messages | Composio | Easy | ✅ built |
| Calendar & meetings | Google Calendar create/update/delete, Zoom, Calendly | Composio | Easy | ✅ built |
| Docs & tasks | Notion, Google Drive/Sheets/Docs, Todoist, Trello | Composio | Easy | ✅ built |
| Development | GitHub issues, comments, PRs, merge, releases; Linear, Jira, Sentry; Vercel deploy | Composio | Easy-medium (merge/deploy/delete are high) | ✅ built |
| Coding agents | Claude Code / Cursor hook and `pah` CLI to phone before force-push, prod migration, `rm -rf` | Our REST API | Medium | ⬜ Jan 11-17 |
| SMS / WhatsApp to other people | Twilio messaging | Own executor | Medium (A2P 10DLC, WhatsApp templates) | ⬜ |
| Payments (test mode) | Stripe payment intents, refunds | Composio `stripe` (always high) | Medium | ✅ path built; needs Stripe test account |
| Flights | Duffel search/book in test mode | Own executor | Medium | ⬜ stretch |
| AI phones a business | Book a table, cancel a membership, ask a question | Twilio outbound + ConversationRelay to a third party | **Hard**: live dialogue, phone menus, AI disclosure and call-recording consent laws | ⬜ Jan 11-17 |
| Real-money payments | Cards, bank transfers | — | **Out of scope**: KYC, card issuing, compliance | — |
| Arbitrary websites | Cancel on a site with no API | Browser automation | **Out of scope**: CAPTCHAs, terms of service, brittle; we email or phone the company instead | — |

Every app Composio supports (~250) works through the same path; the catalogue above is what the Connect screen
lists. Spoken templates exist for ~30 common tools; any other tool is read as "use *App* to *verb phrase*", and
"details" reads up to six clipped fields.

## API surface
- REST: `GET /v1/apps`, `GET /v1/apps/tools?toolkit=&q=`, `POST /v1/apps/use` (200 done / 202 pending).
  `POST /v1/approvals` also accepts `{"type":"tool_call","payload":{toolkit, tool, arguments}}`.
- MCP: `list_apps`, `find_app_tools`, `use_app` (plus the existing approval/task tools).
- Which app to ask for (`integrations/choose.ts`): Agent-O-Phone's own lists and reminders first, then a connected app that does the same job, the app the user named, and else a free one they most likely have. If nothing tells, one message has a link for Gmail and one for Outlook; "I use Outlook" switches. The Apps page suggests two at most and hides the rest behind "I use another app".
- Dashboard: `GET /api/apps`, `POST /api/apps/connect` → Composio Connect Link, `POST /api/apps/:id/disconnect`.
- Agent policy: `allowed_toolkits` limits which apps a key may use.
- Built-in worker: gets `find_app_tools` and `use_app` when the user has connected apps.

## Scaling plan (Jan 4-10)

**Measured on Jan 1, 2027:** one server with SQLite copes with 250 people writing within ten seconds (see [10](10_Testing_and_Demo.md#how-much-one-server-can-do)), and sign-ups stop at 100 people (`MAX_USERS`). The plan below buys several servers, so releases and crashes don't interrupt calls; it isn't needed for speed. All database code is synchronous today, so step 1 touches every query: not before the deadline.

1. **Postgres** instead of SQLite (same schema; append-only audit via trigger; `SELECT … FOR UPDATE SKIP LOCKED`
   for claims). A dedicated `pah` schema so a shared database cannot collide.
2. **BullMQ on Redis** for jobs (task.run, approval.call/retry/expire/execute, webhooks), with delayed jobs and
   per-queue concurrency. Key prefix `pah:` on a shared Redis.
3. **Split processes**: `api` (REST/MCP/dashboard, stateless, N replicas), `relay` (Twilio WebSockets; each call is
   one socket so no sticky sessions), `worker` (LLM tasks + executors, scaled by queue depth).
4. **Event bus** on Redis pub/sub so SSE works across API replicas.
5. **Fairness and limits**: per-user concurrency caps on tasks; global limiters for Twilio outbound calls
   (≈1 CPS default), LLM requests and Composio; one heavy user cannot starve others.
6. **Idempotency**: the run-once claim already uses the approval row; jobs carry the action hash.
7. **Load test**: 500 concurrent tasks with fake Twilio/Composio/LLM. Targets: p95 < 2 s from approval creation to
   call enqueued; zero duplicate executions; no lost jobs across a worker restart.

Open: confirm reuse of the existing Postgres and Redis URLs (from the local credential files) vs new managed instances.

## Which service does what

| Service | Job | Approval |
|---|---|---|
| **Composio** | Acts in the user's own accounts (Gmail, Calendar, GitHub) | Reads run at once; everything else needs a yes on a call |
| **treg** | Live data: job listings, flights, hotels, places, prices, quotes | Not needed: only the checked list in `agent/lookups.ts` can run |
| **context.dev** | Search, news, sourced answers, page reading, file conversion, page watches | Not needed: read-only |

They never talk to each other; Agent-O-Phone passes results between them. To add a treg lookup, confirm that it only
reads data, then add its id to `LOOKUPS`. SerpApi tools share one URL, so they also need a fixed `engine`.
Costs are capped by `TREG_MAX_CALL_USD` and `TREG_DAILY_USD` (per user, resets at 00:00 UTC).

PDFs with a text layer and plain text files are read on the server. Scans, photos and Office files are sent to
context.dev to be converted; zero data retention there needs a request to their support.

## Finding things to buy
`stores/catalog.ts` searches the shops that run on Shopify, through its [product search for assistants](https://shopify.dev/docs/agents/catalog) (version 2026-08-25). Agent-O-Phone gives one to three options with shop, price, delivery and a link; the link opens the shop's own checkout, where the person sees the final price and pays. Agent-O-Phone orders and pays nothing, so there is nothing to approve.

- Off until `SHOPPING=on`, because using it means accepting Shopify's API terms. Without `SHOPIFY_CLIENT_ID` it works, but shares one request limit with everybody, which Shopify says is not for production.
- Shopify reads `/.well-known/ucp` on Agent-O-Phone's address to know who asks, so it must be reachable from the internet and must not redirect.
- Checkout links are long and one changed letter would buy something else, so the AI only sees a short one (`/buy/…`, works for a week).
- Its own price filter counts in dollars, so a limit in another currency is applied here, and prices in other currencies are then left out.

## Stores (ordering)
`stores/index.ts` defines what a store must offer: search, price a cart, place the order. No store is switched on.

Swiggy Instamart is the first candidate (checked Dec 23, 2026). It has an official MCP server at `https://mcp.swiggy.com/im`, takes cash on delivery only, has no test mode, and orders can't be cancelled. Its [manifest](https://github.com/Swiggy/swiggy-mcp-server-manifest) says third-party apps aren't permitted yet, while its [developer page](https://mcp.swiggy.com/builders/developers/) allows free local development and asks for an application to go live. Ask Swiggy before adding it. Until then Agent-O-Phone keeps the shopping list and the user orders.

Checked again Dec 26, 2026: Swiggy now takes applications from developers and companies at [Builders Club](https://mcp.swiggy.com/builders). It asks for the app's name, sign-in addresses, what it does and a demo video, then gives access to staging and later production. Only the owner of Agent-O-Phone can apply. Once accepted, Instamart becomes one file in `stores/` using the `Store` interface.
