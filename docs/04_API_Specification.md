# 04 · API specification

Base URL: `PUBLIC_BASE_URL` (e.g. `https://pah.example.com`). Implemented in `apps/server/src/gateway/`.

## Authentication
| Surface | Method | Status |
|---|---|---|
| REST `/v1/*` | `Authorization: Bearer pah_live_…` per-agent key; stored as HMAC-SHA256(pepper, key); shown once; revocable | Built |
| MCP `/mcp` | Same Bearer key (custom header in the connector) | Built |
| MCP OAuth | OAuth 2.1 + dynamic client registration for claude.ai custom connectors | Planned (week 4) |
| Dashboard `/api/*` | Session cookie from signing in with a phone code (`x-dashboard-token` for the owner's local dev server) | Built |
| Twilio webhooks | `X-Twilio-Signature` validated against `PUBLIC_BASE_URL + path` | Built |
| AgentMail webhook | svix signature (`AGENTMAIL_WEBHOOK_SECRET`) | Built |
| Our outbound webhooks | `X-PAH-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "t.body")>` | Built |

## Action schema (`packages/core/src/actions.ts`)
Strict: unknown keys → 400.
| type | payload | Default tier |
|---|---|---|
| `send_email` | `{to: email[1..10], cc?: email[], subject, body, reply_to_message_id?}` | medium (first-time recipients noted) |
| `payment` | `{amount_cents: int>0, currency: 3 letters, payee, reference?}` | high |
| `delete_data`, `account_change` | free-form object | high |
| `booking` | free-form | medium (high when Cautious) |
| `post_message`, `custom` | free-form | medium (custom → high when Cautious) |
| `report` | free-form | low (no approval) |
| `tool_call` | `{toolkit: "github", tool: "GITHUB_CREATE_AN_ISSUE", arguments: {...}}` | from slug verbs + provider hints: reads low, writes medium, destructive/money/infra/access high ([12](12_Connected_Apps_and_Scaling.md)) |

Risk is computed by the server (`classifyRisk`), never accepted from the caller. `tool_call` is validated before any call: the tool must exist, belong to `toolkit`, have only declared and all required arguments, and the user must have the app connected (`422 unknown_tool`, `422 invalid_request`, `409 app_not_connected`, `403 policy_denied` for `allowed_toolkits`).

## REST
### `POST /v1/approvals` → `202`
```json
{
  "summary": "Send cancellation email to support@acme.com",
  "action": { "type": "send_email", "payload": { "to": ["support@acme.com"], "subject": "Cancel my trial", "body": "..." } },
  "context_urls": ["https://acme.com/terms"],
  "options": ["approve", "edit", "cancel"],
  "expires_in": 3600,
  "callback_url": "https://agent.example/hook",
  "idempotency_key": "a1b2c3"
}
```
```json
{ "approval_id": "apr_…", "status": "pending", "action_hash": "sha256:…", "tier": "medium", "expires_at": "2026-12-21T18:00:00.000Z" }
```
Same `idempotency_key` + same action → same approval; different action → `409`.

### `GET /v1/approvals/{id}` → `200`
```json
{
  "approval_id": "apr_…", "status": "edited", "summary": "…", "tier": "medium",
  "risk_reasons": ["sends an email", "first-time recipient: support@acme.com"],
  "action": { "type": "send_email", "payload": { … original … } },
  "edited_payload": { … final payload … },
  "action_hash": "sha256:… (hash of the final action)",
  "confirmed_via": ["voice"],
  "receipt": "eyJhbGciOiJFUzI1NiIs…",
  "execution": { "status": "sent", "message_id": "…", "thread_id": "…" },
  "expires_at": "…", "created_at": "…"
}
```
Status values: `pending`, `calling`, `approved`, `edited`, `cancelled`, `expired`, `failed`. Agents proceed only on `approved`/`edited`, using `edited_payload` when present.

### Tasks
- `POST /v1/tasks` `{ "prompt": "...", "deliver": "call" | "sms" | "email" }` → `202 { task_id, status }`
- `GET /v1/tasks/{id}` → `{ task_id, status, prompt, result, events[] }`
- `POST /v1/tasks/{id}/cancel`

Task status: `queued`, `running`, `waiting_approval`, `done`, `failed`, `cancelled`.

### Errors
`{ "error": { "code": "...", "message": "..." } }`: `400 invalid_request` (zod issues included), `401 unauthorized`, `403 policy_denied | sms_required`, `404 not_found`, `409 conflict`, `422 unsupported`, `429 rate_limited` (planned).

## Webhook callback
On completion (approved, edited, cancelled, expired) and again after execution, `POST callback_url`:
```json
{ "type": "approval.completed", "data": { …same body as GET… } }
```
Header `X-PAH-Signature: t=1797800000,v1=<hex>`; verify `HMAC_SHA256(secret, "${t}.${rawBody}")` and reject if `t` is older than 5 minutes. Retries with exponential backoff up to 8 attempts.

## Connected apps (REST)
| Route | Returns |
|---|---|
| `GET /v1/apps` | `{apps: [{toolkit, name}]}` |
| `GET /v1/apps/tools?toolkit=&q=` | `{tools: [{tool, toolkit, description, required, arguments}]}` |
| `POST /v1/apps/use` `{tool, toolkit?, arguments, summary, expires_in?}` | `200 {status: done, result}` or `202 {status: pending_approval, approval_id, tier, risk_reasons}` |

Execution results of approved tools appear in `execution` on `GET /v1/approvals/{id}` and in the webhook: `{status: succeeded|failed, tool, data, error}`. Failed side effects are not retried.

## Receipts
ES256 JWT. Header `kid`; claims `sub` (user), `agent_id`, `action_hash`, `tier`, `approved_via`, `iss` (= `PUBLIC_BASE_URL`), `iat`, `exp` (15 min). Keys at `GET /.well-known/jwks.json`. Before acting, a downstream tool must check signature, `exp`, and that `action_hash` equals `sha256(canonicalize(action))` of the action it is about to run. Canonical JSON = keys sorted, no whitespace, `undefined` dropped (`packages/core/src/hash.ts`).

## MCP (`POST /mcp`, Streamable HTTP, stateless, JSON responses)
Server `instructions` tell the model to call `request_approval` before irreversible actions and to wait for approved/edited.
| Tool | Input | Returns |
|---|---|---|
| `request_approval` | `summary`, `action {type, payload}`, `context_urls?`, `expires_in?` | `approval_id`, `status: pending`, `tier`, `action_hash` (immediately) |
| `get_approval` | `approval_id` | Same as REST GET |
| `create_task` | `prompt`, `deliver?` | `task_id` |
| `get_task` | `task_id` | status + result |
| `list_apps` | — | connected apps |
| `find_app_tools` | `query`, `toolkit?` | tool names, required arguments, descriptions |
| `use_app` | `tool`, `arguments`, `summary` | `{status: done, result}` for reads, `{status: pending_approval, approval_id}` otherwise |

Chat clients poll `get_approval` (10-20 s) instead of blocking.

## Voice and messaging webhooks (Twilio → us)
| Route | Purpose |
|---|---|
| `POST /voice/inbound` | Number's voice URL. Verified caller → ConversationRelay intake; unknown caller → polite refusal |
| `POST /voice/outbound?call=…` | TwiML for calls we place; machine → neutral voicemail + retry |
| `POST /voice/status?call=…` | Call status; no-answer/busy/failed → retry schedule |
| `POST /voice/connect-action` | End of ConversationRelay session → hang up |
| `WS /relay` | ConversationRelay WebSocket ([06](06_Voice_and_Call_Design.md)) |
| `POST /sms/inbound` | Texted tasks from the verified number |
| `POST /webhooks/agentmail` | `message.received` → reply on a task thread, or a new task from `OWNER_EMAIL` |

## Dashboard API (`/api`)
For the signed-in user only. Signing in: `POST /signin` `{phone, via: 'message' | 'call'}`, `POST /signin/confirm` `{phone, code}` sets the cookie, `POST /signout`. `GET /welcome` (public) gives Agent-O-Phone's number and whether new people can join. The web app reads it through `apps/web/src/app/data/http.ts`; add `?mock` to a dashboard URL for offline demo data.
- **Profile:** `GET /me`; `PATCH /me` with `name`, `email`, `phone` (+E.164; saved as the verified number in this single-owner draft), `safety_preset`, `sms_only`, `paused_minutes`.
- **Overview:** `GET /stats` (waiting, approved today, calls today, average seconds to decide, approvals per day for 7 days), `GET /activity?cursor=&kind=` (audit trail as readable events, 40 per page), `GET /feed`, `GET /audit`.
- **Approvals:** `GET /approvals?status=waiting|decided|all` (with the requesting agent's name), `POST /approvals/:id/call` (call me now), `POST /approvals/:id/cancel` (saying no; approving always needs a call).
- **Tasks:** `GET /tasks` (with progress steps and the spoken result), `GET /tasks/:id`, `POST /tasks`.
- **Calls:** `POST /call-me` (intake call), `POST /test-call`, `GET /calls/:id`.
- **Agents:** `GET|POST /agents`, `POST /agents/:id/revoke`.
- **Apps:** `GET /apps?fresh=1` (catalogue + connections); `POST /apps/connect` `{toolkit, via: 'browser' | 'message'}` returns the sign-in URL, or sends a one-use link to the user's phone; `POST /apps/:id/disconnect`.
- **Goals:** `GET /goals` (status, schedule, what's still needed, recent progress, items waiting for review), `POST /goals` `{request}` (Agent-O-Phone plans it), `POST /goals/:id/pause|resume|stop|run`.
- **Live updates:** `GET /events` (SSE: `task.updated`, `task.event`, `approval.updated`, `call.updated`, `call.transcript`).

## Connect links (public)
`GET /c/:token`: the link Agent-O-Phone sends to the user's phone. One use until connected, expires after 15 minutes, and opens the app's Composio sign-in. A watcher checks every 10 s; once connected, the user gets a message and any task in `waiting_connection` resumes. Expired or unknown tokens get a plain "expired" page.

## Planned
- `pah` CLI: `pah ask "deploy to production?" --risk high` → creates a `custom` approval, polls, exits 0 on approve.
- Coding-agent hook (Claude Code `PreToolUse`) that calls `pah ask` for risky shell commands.
- `429` rate limits per agent key; per-day email caps (docs/09).
