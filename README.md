# Agent-O-Phone

**A phone line for AI agents.** Call Elio, say what you need, and hang up. The work gets done, and before anything is sent, booked or paid, your phone rings: *"I'd like to send an email to City Dental. Say approve, edit or cancel."* Nothing happens without your yes.

**☎ Call [+1 740 721 6471](tel:+17407216471) and say "show me"**: a two-minute demo, with no account and no app · **[Website](https://agent-o-phone.fly.dev)** · Built for the [Twilio Voice AI Hackathon](https://twilio.devpost.com/), Track 1: The Voice AI Agent

![How a call becomes an action](docs/images/architecture.png)

## Why
AI agents can write the email and pay the bill. What they can't get is a trustworthy yes: either they run on their own and you hope, or you sit at a screen clicking "allow". Everybody already carries something that rings when it matters, works while cooking or driving, and needs no app.

## What it does
- **You call it.** Several things in one sentence, pauses, interruptions, half sentences: it waits until you're done and starts answering after its own first sentence.
- **It calls you back** with what needs a yes. Ask, change it ("say that Tuesday is fine too"), or have it read out in full. Every change is read again and needs a new yes.
- **Your other agents can ask too**, through MCP, REST or a command-line hook, before they send, pay, delete or deploy.
- **Calls only when it matters.** Small things are one WhatsApp message with buttons.
- **It remembers** bills, dates and shopping lists, works on long jobs, phones a business for you, and can call a parent every day, if they agreed to it.

## How it uses Twilio
| | |
|---|---|
| **ConversationRelay** | Every call, in and out: speech to text, voices, turn-taking, interruptions, keypad. `voice/relay.ts` is the conversation, `voice/twilio.ts` the set-up |
| **Programmable Voice** | Placing calls, answering-machine detection, status reports, the call back that proves a new number |
| **WhatsApp and SMS** | Requests with buttons, six-digit codes for payments and deletions, sign-in codes, receipts |

Each request from Twilio is checked for its signature, and a call's WebSocket only opens with a one-use pass that was handed out for that call.

## Why you can trust the yes
- **AI never decides consent.** It understands requests and writes summaries. A yes counts only if fixed rules find it in the person's own words, without a "no", "but" or "wait".
- **The server rates the risk**, never the agent that asks.
- **The yes covers exactly what was read out**, by its fingerprint. The action runs once at most and leaves a signed receipt.
- **Caller ID can be faked**, so an incoming call can give tasks but never approve, and hears nothing private unless the network vouches for the number.

More in [docs/09](docs/09_Security_and_Threat_Model.md).

## Run it
```bash
pnpm install
cp .env.example .env    # what each setting is: docs/08
pnpm check:creds        # looks whether the keys work, changes nothing
pnpm test               # needs no internet
pnpm dev                # server on :8080, dashboard on :5173
```
For real calls: set `OWNER_PHONE_NUMBER`, run `pnpm tunnel`, put its address in `PUBLIC_BASE_URL`, then `pnpm --filter @pah/server twilio:configure`. To put it online there are a `Dockerfile`, `fly.toml` and `render.yaml`; see [docs/08](docs/08_Setup_and_Deployment.md).

No phone at hand? `pnpm --filter @pah/server simulate --play` lets you act out calls in the terminal against the real server and AI.

## What is where
```
apps/server     The server: calls, approvals, worker, MCP and REST
apps/web        Website and dashboard
apps/say-so     Say-So, a voice-note agent on a Fly Sprite that uses Agent-O-Phone for its yes
packages/core   Actions, fingerprints and risk, shared
packages/ui     The design system
packages/cli    The hook that makes coding agents ask first
docs/           How it was planned and built (start at docs/README.md)
```
Started on December 21, 2026, during the hackathon. In its first days it was called Phone-a-Human, then kerr.

## License
[MIT](LICENSE)
