# 02 · System architecture

## Shape
One Node.js 24 process (TypeScript, Fastify 5) plus a static React dashboard. That is deliberate: the hackathon needs one public HTTPS/WSS endpoint (Twilio and Claude connectors both require it), and one process keeps the call state, job queue and event bus simple. Every boundary below is a module, so pieces can be split out later.

```
apps/server            Fastify API, voice relay, worker, approvals, MCP (port 8080)
apps/web               Vite + React dashboard (port 5173 in dev; served by the server in prod)
packages/core          Shared: action schemas (zod), canonical JSON + action hash, risk tiers, status machine
docs/                  This planning set
```

## Components
| Component | Module | Responsibility |
|---|---|---|
| Voice adapter | `voice/twilio.ts`, `voice/relay.ts` | TwiML for `<Connect><ConversationRelay>`; WebSocket `/relay` that receives STT text/DTMF and sends TTS text. Hides the provider from the rest of the system. |
| Call controller | `voice/calls.ts`, `voice/routes.ts` | Inbound `/voice/inbound`, outbound `calls.create` with answering-machine detection, status callbacks, retries, transcripts. |
| Task store + queue | `db/`, `jobs/queue.ts` | SQLite (`node:sqlite`, WAL) and a DB-backed job table with locking, backoff and max attempts. Survives hang-ups and restarts. |
| Worker agent | `agent/worker.ts`, `agent/web.ts` | LLM tool loop (search_web, read_page, extract, propose_email, finish) on context.dev. Never executes side effects itself. |
| Approval engine | `approvals/engine.ts` | Risk classification, action hash, policy checks, SMS codes, the only `decide()` path, receipts, expiry, webhooks. |
| Executor | `executors/email.ts`, `jobs/handlers.ts` | Runs approved actions after re-verifying the receipt against the hash. AgentMail is the first executor. |
| Gateway | `gateway/rest.ts`, `gateway/mcp.ts`, `routes/webhooks.ts` | REST `/v1`, remote MCP `/mcp` (Streamable HTTP, stateless), AgentMail inbound webhook. |
| Dashboard API | `routes/dashboard.ts` | `/api/*` for the web app + SSE `/api/events` live stream. |
| LLM client | `agent/llm.ts` | Any OpenAI-compatible endpoint; `fast` and `smart` models set by env. Currently Nebius Token Factory (Qwen). |

## Data flow
```mermaid
flowchart LR
  caller((User phone)) <-- PSTN --> TV[Twilio Voice + ConversationRelay]
  TV <-- "wss /relay (text, DTMF)" --> RELAY[Voice relay<br/>state machine]
  TV -- "/voice/* webhooks" --> CC[Call controller]
  SMS((SMS)) <--> TM[Twilio Messaging] -- /sms/inbound --> CC
  MAIL((Email)) <--> AM[AgentMail inbox] -- "/webhooks/agentmail" --> GW
  AGENTS[External agents<br/>Claude · ChatGPT · Zapier · CLI] -- "MCP /mcp · REST /v1" --> GW[Gateway]
  RELAY --> TASKS[(SQLite: tasks, approvals,<br/>calls, jobs, audit_log)]
  CC --> TASKS
  GW --> ENGINE[Approval engine]
  RELAY --> ENGINE
  TASKS --> Q[Job queue] --> WORKER[Worker agent LLM]
  WORKER -- tools --> CTX[context.dev]
  WORKER -- propose --> ENGINE
  ENGINE -- "approval.call job" --> CC -- calls.create --> TV
  ENGINE -- "after approval only" --> EXEC[Executor] --> AM
  ENGINE -- SMS code / recap --> TM
  TASKS -- SSE --> WEB[Dashboard]
```

## Sequence: "Cancel my Acme trial"
```mermaid
sequenceDiagram
  participant U as User
  participant T as Twilio
  participant R as Relay (/relay)
  participant Q as Job queue
  participant W as Worker
  participant C as context.dev
  participant E as Approval engine
  participant M as AgentMail
  U->>T: calls assistant number
  T->>R: setup + prompt("Cancel my Acme trial before it bills me")
  R->>R: intake LLM (fast) → task JSON
  R->>Q: task.run
  R-->>U: "Got it… I'll call you back, feel free to hang up."
  Q->>W: runTask
  W->>C: search + read terms page + extract support email
  W->>E: propose_email → createApproval (hash, tier=medium)
  E->>Q: approval.call
  Q->>T: calls.create(to=verified phone, AMD)
  T->>R: setup(callId) → "Is now okay for thirty seconds?"
  U->>R: "yes" → summary from structured fields
  U->>R: "mention order 1234" → edit (smart LLM) → new hash → re-summary
  U->>R: "approve" (or DTMF 1)
  R->>E: decide(approve, [voice]) → receipt JWT
  E->>Q: approval.execute
  Q->>M: verify receipt == hash → send from agent inbox
  Q-->>U: SMS recap
  M-->>E: reply webhook → task event (facts only)
```

## Technology decisions (summary; full log in [11](11_Decisions_and_Open_Questions.md))
| Area | Choice | Why |
|---|---|---|
| Voice | **Twilio ConversationRelay** | Twilio handles STT (Deepgram) + TTS (ElevenLabs default) + barge-in + DTMF; our side is a text WebSocket. Fastest path to a robust voice agent; fully documented. Agent Connect remains an option behind the same adapter. |
| Approval logic | Deterministic state machine; LLM only classifies speech and rewrites edits | Consent can never be hallucinated; "approve" must be explicit, high risk also needs the SMS code. |
| Runtime | Node 24, TypeScript, Fastify 5, tsx | Matches brief; MCP + AgentMail + context.dev SDKs are TypeScript. |
| Storage | SQLite via built-in `node:sqlite` + DB job table | Zero native deps on Windows, durable, enough for about 100 users on one server. Move to Postgres to run several servers. |
| LLM | OpenAI-compatible (Nebius Qwen3 30B-A3B fast / Qwen 27B smart) | Already provisioned, low latency (0.4-1.3 s measured). Swappable by env only. |
| Web | Vite + React 18/19, plain CSS tokens | Small, fast, no framework lock-in; served by the API in prod. |
| Receipts | ES256 JWT, keys in DB, JWKS at `/.well-known/jwks.json` | Downstream tools can verify offline. |
| Hosting | Single container with a persistent disk (Render or Fly.io) | Needs public HTTPS/WSS on 443, long-lived WebSockets, a disk for SQLite. |

## Latency budget (approval call)
| Step | Budget | Notes |
|---|---|---|
| Twilio STT end-of-turn | ~300-700 ms | Deepgram default; tune `speechTimeout`/turn detection later |
| Our classification | 0 ms (regex fast path) / ≤1.3 s (LLM) | Common words ("approve", "cancel", "yes") never hit the LLM |
| TTS first audio | ~300 ms | ElevenLabs via Twilio |
| **Target** | **< 1.5 s** | Measure on real calls (test matrix) |

Talking doesn't wait for the whole AI answer: the first finished sentence is spoken while the rest, with the tasks, is still being written (`llm/saying.ts`). Measured on Dec 26 with the real model over 21 pairs: first words after 0.55 s instead of 0.88 s, and 0.94 s instead of 1.73 s in the slowest case. After 2.2 s without words Agent-O-Phone says "Okay, one second." Every answer's wait is kept with the call; `pnpm --filter @pah/server calls:speed` sums it up.
