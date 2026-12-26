# 08 · Setup and deployment

## Prerequisites
Node ≥ 24 (built-in `node:sqlite`), pnpm 10, `cloudflared` (or ngrok) for a public tunnel. All present on the dev machine.

## First run
```bash
pnpm install
cp .env.example .env        # already created locally from existing credentials
pnpm check:creds            # Twilio, AgentMail, context.dev, LLM: all should be ✔
pnpm test                   # 15 tests
pnpm dev                    # server :8080 + web :5173
```
Open http://localhost:5173.

## Environment (`.env` at repo root; never committed)
| Variable | Source / value | Required for |
|---|---|---|
| `PUBLIC_BASE_URL` | Tunnel or deploy URL (`https://…`) | Any real call, webhooks |
| `DASHBOARD_TOKEN` | Generated; Vite proxy sends it | Opens your own dashboard on your computer without signing in. Everyone else signs in with their phone |
| `SIGNUPS` (`open`), `MAX_USERS` (100), `USER_DAILY_TASKS` (50), `USER_DAILY_CALLS` (15), `TREG_DAILY_TOTAL_USD` (5) | Optional | Who can join and what one person can use in a day. Set `SIGNUPS=closed` to stop new accounts |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` | Copied from the heckle project (full account, `+1 740 721 6471`, voice+SMS) | Calls, SMS, signature checks |
| `TWILIO_VERIFY_SERVICE_SID` | Optional, for phone verification via Verify | Onboarding (planned) |
| `OWNER_PHONE_NUMBER`, `OWNER_NAME` | **You fill in** (your mobile in E.164, your first name) | Approvals go only here |
| `OWNER_EMAIL` | Optional; your email | Email-to-task |
| `AGENTMAIL_API_KEY` | From `my.txt` | Email |
| `AGENTMAIL_OUTBOUND_INBOX_ID` | Existing inbox `amit-ksh@agentmail.to` | Sending |
| `AGENTMAIL_INTAKE_INBOX_ID` | Optional second inbox (free tier: 3) | Email intake |
| `AGENTMAIL_WEBHOOK_SECRET` | Printed by `pnpm agentmail:setup` | Inbound mail |
| `CONTEXT_DEV_API_KEY` | From `my.txt` | Worker research |
| `COMPOSIO_API_KEY` | From `my.txt` (`COMPOSIO_AP_KEY`) | Connected apps; connect each app on the Connect screen |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_FAST_MODEL`, `LLM_SMART_MODEL`, `LLM_EXTRA_BODY` | Nebius Token Factory (key from `my.txt`, models from heckle) | Voice + worker |
| `LLM_FAST`, `LLM_SMART`, `LLM_FALLBACK` (optional) | `provider:model`, e.g. `anthropic:claude-opus-5-5` or `bedrock:anthropic.claude-opus-5-5`; overrides the lines above per tier | Switch provider without code changes |
| `MESSAGE_CHANNEL` (`whatsapp`), `TWILIO_WHATSAPP_FROM` (`+14155238886`) | Messages to the user. Join the Twilio WhatsApp sandbox once from your phone: Twilio console → Messaging → Try it out → Send a WhatsApp message | Codes, receipts, sign-in links |
| `ANTHROPIC_API_KEY` or `ant auth login`; `AWS_REGION` | Only when a route uses `anthropic` or `bedrock` (Bedrock uses the ECS task's IAM role) | Claude routes |
| `TTS_PROVIDER`, `TTS_VOICE` | Default ElevenLabs + Twilio default voice | Voice tuning |
| `DATABASE_URL` | `file:./data/pah.db` (relative to `apps/server`) | |
| `JWT_SIGNING_KEY`, `ENCRYPTION_KEY`, `WEBHOOK_SIGNING_SECRET`, `API_KEY_PEPPER` | Generated random 32-byte hex | Security |

## Making the first real call
1. Put your mobile number in `OWNER_PHONE_NUMBER` and your name in `OWNER_NAME`.
2. `pnpm tunnel` → copy the `https://….trycloudflare.com` URL into `PUBLIC_BASE_URL`; restart `pnpm dev`.
3. `pnpm --filter @pah/server twilio:configure` → points the number's voice/SMS webhooks at the tunnel.
   *Note: this changes the number's inbound webhooks. The heckle project only places outbound calls from this number and has no voice URL set, so it is not affected; buy a second number if both projects need inbound.*
4. Dashboard → Safety & settings → **Call me now (test)**. Answer, say "approve".
5. Call the assistant number from your mobile and give a task.
6. `pnpm --filter @pah/server agentmail:setup` → add the printed secret as `AGENTMAIL_WEBHOOK_SECRET` (inbound replies).

Quick-tunnel URLs change on every restart; re-run step 2-3 each time, or create a named Cloudflare tunnel.

## Creating an agent key (for MCP/REST testing)
Dashboard → Agents & keys → New agent (the key and MCP config are shown once). Then:
```bash
curl -s -X POST $PUBLIC_BASE_URL/v1/approvals -H "Authorization: Bearer $PAH_KEY" -H "content-type: application/json" \
  -d '{"summary":"Email my test inbox","action":{"type":"send_email","payload":{"to":["you@example.com"],"subject":"Hello","body":"Test from kerr"}}}'
```
Your phone rings; approve; the email is sent from the agent inbox.

## Hosting for the demo (week 4)
Requirements: public HTTPS + WSS on port 443, long-lived WebSockets, a persistent disk for SQLite, one always-on instance.
- **Recommended: Render web service** (Docker or Node), 1 instance, 1 GB disk mounted at `/data`, `DATABASE_URL=file:/data/pah.db`, build `pnpm install && pnpm build`, start `pnpm --filter @pah/server start` (serves `apps/web/dist`).
- Alternative: Fly.io machine with a volume.
- Set `NODE_ENV=production`, a real `DASHBOARD_TOKEN`, and re-run `twilio:configure` / `agentmail:setup` against the deployed URL.
- Keep separate Twilio numbers/keys for dev and the judged demo if possible.

## Useful commands
| Command | What |
|---|---|
| `pnpm dev` | Server + web with reload |
| `pnpm test` / `pnpm typecheck` | All packages |
| `pnpm check:creds` | Live read-only integration check |
| `pnpm tunnel` | cloudflared quick tunnel to :8080 |
| `pnpm --filter @pah/server twilio:configure` | Point the number at `PUBLIC_BASE_URL` |
| `pnpm --filter @pah/server agentmail:setup` | Register inbound email webhook |

**Port note (this machine):** another local web server (Apache) already listens on `127.0.0.1:8080`, so run kerr with `PORT=8787 pnpm dev` (and point the tunnel at 8787: `cloudflared tunnel --url http://localhost:8787`).

## Paid plans (Paddle)
Set `PADDLE_API_KEY` and `PADDLE_CLIENT_TOKEN` (both from Paddle > Developer tools) and restart; without them plans are off and the free plan's app and monthly limits don't apply. The product and price are sent with each checkout, so nothing has to be created in Paddle, but its default payment link must be set (Checkout > Checkout settings). `PADDLE_ENV=sandbox` is test mode: pay with 4242 4242 4242 4242, any future date, code 100.

Until January the test keys are borrowed from the klarity project's Paddle account, so its name shows on the payment page. Before taking real money: an account for kerr, live keys, `PADDLE_ENV=production`, and the domain approved in Paddle. With a fixed address, also point a notification for `subscription.*` at `/webhooks/paddle` and set `PADDLE_WEBHOOK_SECRET`; without it kerr asks Paddle after a checkout, when the plan page opens, and once a day.
