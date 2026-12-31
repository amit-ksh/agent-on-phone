# Say-So

**Say it, and it's done. On your say-so.** A personal agent that takes voice notes, in English, Hindi or a mix. It works out what you want, prepares it, and then Elio, the voice of [Agent-O-Phone](../../README.md), asks you for a yes by WhatsApp or phone. Only then does anything leave.

Built for Fly.io's [Hack-mas](https://fly.io/hackmas/) (December 26, 2026 to January 1, 2027). It runs on a Fly Sprite and is new; Agent-O-Phone, the service that asks for the yes, was started a few days earlier for another hackathon and is used here like any other service.

**[Try it, no sign-in](https://say-so-b7zk.sprites.app/#try)**: talk or type, and say yes or no yourself. It is the same agent with the real Deepgram and the real AI, in a world of its own (`src/try.ts`): it can reach none of the owner's notes, files, mail or phone, and nothing is ever sent.

## Two locks
- **The agent has no keys.** Every service is reached through a Sprites connector: Fly holds the key and adds it on the way out. There is none in this code, on the Sprite or in its settings.
- **The agent has no say.** It can prepare an email or a call, never send or dial. Agent-O-Phone asks the person, reads their answer with fixed rules instead of AI, runs exactly what was agreed, once, and returns a signed receipt.

```
voice note ─▶ Sprite: Say-So ──connectors──▶ Deepgram · Fireworks · Pinecone · Box · Tigris · AgentMail · Sentry
                     │
                     └──────connector──────▶ Agent-O-Phone ──WhatsApp or call──▶ you: "yes" ──▶ sent, with a receipt
```

| Connector | What it does here | Without it |
|---|---|---|
| Deepgram | Hears notes, reads answers aloud | Notes can only be typed |
| Fireworks or OpenRouter | Works out what to do | Nothing works |
| Agent-O-Phone (Custom API) | Emails, calls, reminders, lists, each after a yes; also sends the sign-in code | Notes are only kept, and it says so |
| Pinecone | Finds earlier notes: "what did the plumber say?" | It doesn't look back |
| Box | Files each note with its recording and receipts, in a folder of its own | They stay on the Sprite |
| Tigris | A second copy of the recordings | One copy |
| AgentMail | Takes notes by email, only from the owner's proven address | By page only |
| Sentry | "Is anything broken?" | It isn't offered |

A connector that is added later is found within a minute, without a restart.

## What it won't do
- Use an address or number that you never gave. One that the AI made up, or read in an error message, is refused in code.
- Promise what it didn't hand over. "Elio will ask you" is only accepted if he really was asked.
- Believe a callback. It only means "look now"; the answer is always fetched from Agent-O-Phone.
- Let anybody else in. Signing in is Agent-O-Phone's own code to your phone, and only your number counts.

## Run it
```bash
bash scripts/deploy.sh                                              # makes the Sprite and starts it, private
fly sprites config update -s say-so --url-auth public               # when it should be reachable
```
In Agent-O-Phone, make a key under Agents & keys, and add it in Fly as a Custom API connector named **Agent-O-Phone** with the address of your server. `pnpm test` needs no internet; `scripts/together.ts` runs it against the real Agent-O-Phone server.
