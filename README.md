# Agent-O-Phone

*(called Phone-a-Human, then kerr, in early versions)*

**A phone line for AI agents.** Give an agent a task by phone, hang up, and get a call back when the work is done or a decision is needed. Any agent (Claude, ChatGPT, Zapier, a coding agent) can use it as the approval step before it sends, pays or deletes anything.

Built for the [Twilio Voice AI Hackathon](https://twilio.devpost.com/), Track 1: The Voice AI Agent.

- **Voice**: Twilio ConversationRelay (inbound intake, outbound approval calls with barge-in and keypad fallback), Programmable Voice (AMD, retries), Messaging (SMS codes, recaps)
- **Safety**: server-side risk tiers, approvals bound to a SHA-256 action hash, signed ES256 receipts, approvals only from the user's own phone (call, WhatsApp answer, or a code for the dashboard), append-only audit log
- **Work**: background worker on context.dev (search, read, extract); email via AgentMail after approval
- **Integrations**: remote MCP server, REST API, signed webhooks

## Quick start
```bash
pnpm install
cp .env.example .env    # fill in credentials (see docs/08)
pnpm check:creds        # verifies Twilio, AgentMail, context.dev, LLM
pnpm test
pnpm dev                # API :8080, dashboard :5173
```
For real calls: set `OWNER_PHONE_NUMBER`, run `pnpm tunnel`, put the URL in `PUBLIC_BASE_URL`, then `pnpm --filter @pah/server twilio:configure`.

## Put it online
One container with a disk: `Dockerfile`, `render.yaml` for Render, or `fly.toml` for Fly.io. What to set and what to do first is in [docs/08](docs/08_Setup_and_Deployment.md#hosting-for-the-demo-week-4).

## Repo
```
apps/server     Fastify API · ConversationRelay WebSocket · approval engine · worker · MCP
apps/web        Dashboard (Vite + React), mobile-first
packages/core   Action schemas, canonical hash, risk tiers, status machine
docs/           Technical planning (start at docs/README.md)
```

## License
MIT
