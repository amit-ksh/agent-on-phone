# 11 · Decisions and open questions

## Decision log
**ADR-001 · Voice: ConversationRelay first** (Dec 21, provisional; confirm after first real calls)
Twilio handles STT/TTS/barge-in/DTMF and gives us a text WebSocket, which keeps the voice adapter ~300 lines and testable without audio. Agent Connect (recommended in the brief) is a fallback behind the same `voice/` boundary if it proves better on latency or judging. Media Streams rejected: we would own STT/TTS and VAD.

**ADR-002 · Consent is deterministic.** The approval flow is a state machine; the LLM only classifies utterances and rewrites edits. Approve requires an explicit intent (regex or classified), plus the SMS code for high risk.

**ADR-003 · Approvals only on outbound calls** to the verified number. Inbound channels create tasks only.

**ADR-004 · Single process, SQLite (`node:sqlite`), DB job queue.** Durable and dependency-free; one instance in the demo. To be replaced by Postgres + BullMQ/Redis with split api/relay/worker processes (Jan 4-10, [12](12_Connected_Apps_and_Scaling.md#scaling-plan-jan-4-10)).

**ADR-005 · OpenAI-compatible LLM via env (Nebius Qwen).** Fast model (Qwen3-30B-A3B-Instruct) for live voice; smart model (Qwen 27B, thinking off) for the worker and edits. Measured 0.4-1.3 s for short replies. Swappable without code changes.

**ADR-006 · Single-user "owner" mode for the hackathon.** Multi-user sign-up is cut; all queries still scoped by `user_id`. *Replaced on Dec 24, 2026: anyone can join by writing or calling, and the phone number is the account.*

**ADR-007 · The service executes `send_email` itself; other action types are returned to the agent with a receipt.** Keeps credentials minimal (only the AgentMail inbox).

**ADR-008 · MCP is stateless Streamable HTTP with Bearer keys now, OAuth later.**

**ADR-009 · Vite + React + plain CSS tokens** for the dashboard, served by the API in production.

**ADR-010 · Connected apps through Composio** (Dec 21). One `tool_call` action type covers ~250 apps (Gmail, Calendar, GitHub, Slack, Notion, Stripe, ...) instead of one executor per service. Composio holds OAuth tokens; we store nothing but its connection ids. Risk is the stricter of our slug-verb rules and Composio's hints, so a wrong hint can't lower it. Read-only tools run inline; writes go through the phone approval and a run-once executor. Supersedes ADR-007 for apps (agents can still execute other action types themselves with a receipt). Provider is behind `AppsProvider`, so tests run offline and a different provider can be swapped in.

## Open questions
| Question | Owner | By |
|---|---|---|
| Your mobile number and name for `OWNER_PHONE_NUMBER` / `OWNER_NAME` | You | Now |
| Is the +1 740 number OK to repoint (inbound) for this project, or buy a dedicated number? | You | Week 1 |
| Will SMS to your phone deliver (US 10DLC registration; your phone's country)? | Us | Week 1 |
| Does claude.ai's custom connector accept a Bearer header, or must we ship OAuth? | Us | Week 4 |
| Agent Connect: available on the account, and better than ConversationRelay? | Us | Week 1-2 |
| Exact Devpost judging criteria and rules (page returned 403 to our fetcher) | You | Week 1 |
| High-risk demo: Stripe test mode vs a fake "demo invoice" executor | Us | Week 3 |
| Hosting choice (Render vs Fly) and domain name | You | Week 4 |
| Which domain to buy for Agent-O-Phone (ADR-015) | You | Before deploy |

### ADR-011 · AWS: ECS Fargate + RDS Postgres + ElastiCache (BullMQ), no workflow orchestrator (Dec 21)
- **Decision:** one image, three ECS Fargate services (api, relay, worker); Postgres is the source of truth; Redis/Valkey with BullMQ for queues, timers, rate limits and live events; S3 + CloudFront for pages; CDK for infrastructure. No Step Functions or Temporal until flows last hours/days or need compensation.
- **Why:** low cost (~$85/month at launch), simple to build in 6-8 days, stable (a sweeper rebuilds queues from Postgres; side effects are claimed once). App Runner was rejected because it lacks WebSockets, which the relay needs.
- **Details:** [aws-architecture.html](aws-architecture.html).

### ADR-012 · Name and mark: kerr (Dec 21; the name was replaced by ADR-015, the mark stays)
- **Decision:** the product name is **kerr** (lowercase wordmark). The name and mark come from the Kerr black hole (a spinning black hole where space-time twists into one singularity): a dark horizon with a photon ring, a lensed arc over the top and a tilted accretion disk in the brand gradient. Every agent, app and action spirals into one point: the user's yes. The domain is not chosen yet.
- **Note:** internal package names (`@pah/*`) and the repo folder keep their old names for now.

### ADR-013 · Standard plan kept (Dec 21)
- **Decision:** keep ADR-011 as written: Redis (ElastiCache Valkey) with BullMQ from day one, and api, relay and worker as separate services, about $85 a month.
- **Considered and declined:** Postgres-backed queues with a merged web service (about $61) and a Cloudflare Tunnel instead of the load balancer (about $35).

### ADR-014 · Provider-neutral LLM adapter (Dec 21)
- **Decision:** all model calls go through `apps/server/src/llm` with neutral `Msg`/`ToolDef`/`ChatResult` types. Two tiers (`fast`, `smart`), each routed as `provider:model` in settings, plus an optional `LLM_FALLBACK` route tried once on retryable errors.
- **Adapters:** OpenAI-compatible (Nebius today; also OpenAI, Groq, Together, OpenRouter, Ollama, vLLM and any `LLM_<NAME>_BASE_URL`), Anthropic (official SDK; adaptive thinking, `effort` per tier, server-side refusal fallbacks on supported models), Bedrock (Claude via IAM role, no key), and a mock for offline tests.
- **Details:** Anthropic turns are replayed unchanged to the same provider so their thinking blocks stay valid; parallel tool results go back in a single user turn; JSON replies tolerate fences. Live-checked on Nebius (chat, JSON, streaming, tool calls); Anthropic and Bedrock are covered by offline conversion tests only until keys are configured.

### ADR-015 · Name: Agent-O-Phone (Dec 31)
- **Decision:** the app is called **Agent-O-Phone** on the web, in messages, on calls, in the command line tool (`agent-o-phone`, `AGENT_O_PHONE_API_KEY`) and in the docs. The mark from ADR-012 stays.
- **The AI is called Elio**. The app is Agent-O-Phone, the one who talks is Elio, and each user can still pick another name.
- **On calls:** speech-to-text may write it as "agent o phone", "agentophone" or "agent on phone"; `APP_HEARD` in `@pah/core/names` accepts all of them.
- **Kept on purpose:** `@pah/*` package names, `pah_live_` keys and `pah.db` (nobody sees them), and the WhatsApp templates `kerr_needs_answer` and `kerr_update_ready`, which are approved under those names and don't show them.

### ADR-016 · Consent on calls is read by fixed rules only (Jan 1)
- **What happened:** acting out calls showed the AI reading "that's all, thanks" as a yes, and the event was added to the calendar.
- **Decision:** `saysApprove` (`voice/turns.ts`) must find a clear yes in the person's own words, with no "no", "but", "wait" or question. The AI's reading can only lead to asking again.

### ADR-017 · One server until after the deadline (Jan 1)
- **Measured:** one process with SQLite handles 250 people writing within ten seconds; what held it back was a limit of 5 tasks at a time and waiting for the disk on every write. Both are fixed.
- **Proposed:** Postgres and Redis (ADR-011, ADR-013) wait until after Jan 25. They bring several servers and releases that don't cut calls, not speed, and touch every query. The user hasn't decided yet.
