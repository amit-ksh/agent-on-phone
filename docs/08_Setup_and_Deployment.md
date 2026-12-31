# 08 · Setup and deployment

## Prerequisites
Node ≥ 24 (built-in `node:sqlite`), pnpm 10, `cloudflared` (or ngrok) for a public tunnel. All present on the dev machine.

## First run
```bash
pnpm install
cp .env.example .env        # already created locally from existing credentials
pnpm check:creds            # Twilio, AgentMail, context.dev, LLM: all should be ✔
pnpm test
pnpm dev                    # server :8080 + web :5173
```
Open http://localhost:5173.

## Environment (`.env` at repo root; never committed)
| Variable | Source / value | Required for |
|---|---|---|
| `PUBLIC_BASE_URL` | Tunnel or deploy URL (`https://…`) | Any real call, webhooks |
| `DASHBOARD_TOKEN` | Generated; Vite proxy sends it | Opens your own dashboard on your computer without signing in. Everyone else signs in with their phone |
| `SIGNUPS` (`open`), `MAX_USERS` (100), `USER_DAILY_TASKS` (50), `USER_DAILY_CALLS` (15), `TREG_DAILY_TOTAL_USD` (5) | Optional | Who can join and what one person can use in a day. Set `SIGNUPS=closed` to stop new accounts |
| `DEMO_CALLS` (`on`) | Optional | Whether a caller without an account can say "show me" and hear the demo. At most 5 a day for one number and 40 an hour in all |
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
| `BACKUP_DIR` | `./data/backups`; a daily copy in production, 7 kept | Backups |
| `BACKUP_S3_URL`, `BACKUP_S3_KEY`, `BACKUP_S3_SECRET`, `BACKUP_PASSWORD` | A bucket at AWS, Cloudflare R2, Backblaze or another S3-compatible storage; the password is one you make up (16+ characters) | A second, locked copy of each backup away from the server. `BACKUP_S3_REGION` only for other storage |
| `SHOPPING` (`off`), `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` | `on` means you accept Shopify's API terms; the id and secret come from its Dev Dashboard | Finding things to buy, see [12](12_Connected_Apps_and_Scaling.md) |
| `TRUST_PROXY` (1) | How many proxies stand in front of the server | Request limits per visitor |
| `LEGAL_NAME`, `SUPPORT_EMAIL` | **You fill in** | Shown on `/privacy` and `/terms` |
| `WEBHOOK_SIGNING_SECRET`, `API_KEY_PEPPER` | Generated random 32-byte hex. Changing the pepper ends every agent key | Security |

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
  -d '{"summary":"Email my test inbox","action":{"type":"send_email","payload":{"to":["you@example.com"],"subject":"Hello","body":"Test from Agent-O-Phone"}}}'
```
Your phone rings; approve; the email is sent from the agent inbox.

## Hosting for the demo (week 4)
Requirements: public HTTPS + WSS on port 443, long-lived WebSockets, a persistent disk for SQLite, one always-on instance.
- **Recommended: Render**, from the blueprint in `render.yaml`: New > Blueprint, pick the repo, fill in the empty values. It builds the `Dockerfile` and keeps everything in `/data`. One instance only: the database is a file.
- **Fly.io**: `fly.toml` has the settings. It gives an address (`<app>.fly.dev`), so it works before a domain is bought. The commands are at the top of that file.
- Anywhere else that runs a container with a disk: `docker build -t agent-o-phone .`, mount a disk at `/data`, pass the settings, send traffic to `PORT`. Allow 30 seconds to stop.
- Leave `DASHBOARD_TOKEN` empty there; you sign in with your phone like everyone else. Then re-run `twilio:configure` / `agentmail:setup` against the deployed URL.
- The server refuses to start with unsafe settings and prints `[setup]` lines for what is only half done. Read those first.
- `/health` says the process is up; `/ready` also checks the database, that work isn't piling up, and that daily backups are still made (locally and away). Point an uptime monitor at `/ready`.
- If people are told "too many requests" for no reason, `TRUST_PROXY` is too low for the host.
- A new release cuts calls that are going on, so release at a quiet time. Jobs carry on by themselves.
- Backups on the server's own disk help against mistakes, not against losing the disk. Set `BACKUP_S3_*` for a second copy elsewhere: seven files, one per weekday, each replaced a week later. Give the key only the right to read and write that bucket, and keep `BACKUP_PASSWORD` outside the server too.
- To get a copy back from there: `pnpm --filter @pah/server backup:restore` (the newest) or `backup:restore monday`. It writes and checks a new file, never the database in use. Try it once before you need it.
- To restore, stop the server, put a copy in place of the database, delete the `-wal` and `-shm` files next to it, and start.

### Before real people use it
Only you can do these:
1. A domain, set as `PUBLIC_BASE_URL`.
2. Your own WhatsApp sender instead of Twilio's sandbox, and the templates approved (`whatsapp:templates --submit`). In the sandbox, "Start on WhatsApp" only works for people who sent its join code first.
3. US carrier registration (A2P 10DLC) if you want to send text messages to US numbers.
4. A Paddle account for Agent-O-Phone with live keys, or leave the keys empty to run without paid plans.
5. `LEGAL_NAME`, `SUPPORT_EMAIL`, and someone who knows the law reading `/privacy` and `/terms`.
6. Real calls on a real phone: sign-up, an approval, a code, a voice message.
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

**Port note (this machine):** another local web server (Apache) already listens on `127.0.0.1:8080`, so run Agent-O-Phone with `PORT=8787 pnpm dev` (and point the tunnel at 8787: `cloudflared tunnel --url http://localhost:8787`).

## Paid plans (Paddle)
People start or manage Pro in the dashboard, by writing UPGRADE, or by saying "upgrade" on a call. On a call the card is entered on Paddle's page on their phone, never spoken.

Set `PADDLE_API_KEY` and `PADDLE_CLIENT_TOKEN` (both from Paddle > Developer tools) and restart; without them plans are off and the free plan's app and monthly limits don't apply. The product and price are sent with each checkout, so nothing has to be created in Paddle, but its default payment link must be set (Checkout > Checkout settings). `PADDLE_ENV=sandbox` is test mode: pay with 4242 4242 4242 4242, any future date, code 100.

Until January the test keys are borrowed from the klarity project's Paddle account, so its name shows on the payment page. Before taking real money: an account for Agent-O-Phone, live keys, `PADDLE_ENV=production`, and the domain approved in Paddle. With a fixed address, also point a notification for `subscription.*` at `/webhooks/paddle` and set `PADDLE_WEBHOOK_SECRET`; without it Agent-O-Phone asks Paddle after a checkout, when the plan page opens, and once a day.
