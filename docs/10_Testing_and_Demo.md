# 10 · Testing and demo

## Automated tests (run `pnpm test`, no internet needed)
| Suite | Covers |
|---|---|
| `packages/core/src/core.test.ts` (5) | Canonical JSON, hash stability and change on edit, strict payloads, risk tiers, terminal transitions |
| `apps/server/test/api.test.ts` (10) | Auth 401, create/get approval + call job, 400/403 policy, idempotency 409, edit → new hash → receipt bound to final hash, high risk needs SMS, append-only audit, unknown caller refused, ConversationRelay TwiML, MCP `tools/list` |

`signed.test.ts` sends requests with real signatures, as a live server gets them.

Planned: relay state-machine tests with a fake WebSocket (approve, edit-then-approve, cancel, not now, unclear ×3, SMS code wrong/expired/locked, hang-up mid-call → pending); executor tests with a fake AgentMail; worker tests with a fake LLM.

## Acting it out: calls and chats without a phone
`pnpm --filter @pah/server simulate` starts the real server on a pretend database and plays 46 scenes against it in one to two minutes: people call and write, agents ask for things, phones ring, and the real AI model answers. Only the model's settings are read from `.env`. Twilio, Gmail, Calendar and AgentMail are played by `scripts/simulate/stage.ts`, and every other connection is refused, so nothing is really called, sent or bought. It costs a little AI usage.

| Command | What it does |
|---|---|
| `simulate` | Every scene, with the whole conversation written out |
| `simulate high,review` | Only scenes whose name has one of these words |
| `simulate --play` | You are the one on the phone: type to write or speak, `/call`, `/answer`, `/press 1`, `/agent`, `/pay`, `/paid`. The dashboard is at http://localhost:8791/app |

Scenes: joining by call and by WhatsApp; several tasks in one call; pauses and silence; approving, changing, cancelling, "not now", mumbling, hanging up; voicemail, busy, no answer; payments with right and wrong codes; paying for Pro during a call; three requests in one call; SHOW, CHANGE and old buttons; Hindi; voice notes; a reminder that really comes; Agent-O-Phone phoning a bakery; signing in and approving in the dashboard; forged requests and faked callers; undelivered messages; going from the chat to a call and typing during it; hanging up halfway; email answered by email; ringing back after a missed call; the demo for someone new. At the end it says how long people waited for answers on calls.

Run it after changing calls, messages or anything the AI is told. The AI answers a little differently each time, so read the conversations too. What it can't show: how the voices sound, how well speech is understood, delays on a real line, and real delivery by WhatsApp and Gmail.

## How much one server can do
`pnpm --filter @pah/server load` lets 250 people write within ten seconds, half of them asking for an email that needs a yes, with stand-ins for Twilio, the apps and the AI (which takes 0.6 to 1.5 s, like the real one). `load 100` for fewer people, `TASKS_AT_ONCE=40` for more tasks at a time.

| Jan 1, one process on a laptop | 5 tasks at a time (before) | 40 at a time, before quick writes | 40 at a time, now |
|---|---|---|---|
| Accepting a message, typical | not comparable | 169 ms | 5 ms |
| A question answered, typical | 142 s | 14 s | 13 s |
| Longest standstill | not comparable | 798 ms | 91 ms |
| Emails sent twice, or to the wrong contact | 0 of 250 | 0 of 250 | 0 of 250 |

The first column ran next to another test, so only its waiting times, which come from the limit of 5, mean anything. The default is 20; raise it as far as the AI provider's limits allow. With 1000 people the test itself runs out of connections, so nothing is known beyond that.

## The demo video
1. `pnpm --filter @pah/web build`, then `demo:capture`: the real server and AI play one day of a user, and the conversation and the dashboard are kept.
2. `demo:film`: ElevenLabs (`ELEVENLABS_API_KEY`) speaks what was said, and the film is drawn from it, with captions (`.srt`) next to it. Voices are kept, so changing pictures costs nothing. `demo:film --at 12,40` only draws those seconds.

Both are in `apps/server`, results in `scripts/demo-video/out/`. It says on screen that the phone line is simulated.

## Manual test matrix (real calls, week 5)
| Area | Cases |
|---|---|
| Intake | Clear speech, accent, background noise, interrupting the greeting, silence, a vague task (expects ≤2 questions) |
| Callback | Answered, rejected, voicemail, "not now", keypad only, hang-up mid-summary |
| Approval | Approve, edit then approve, cancel, ask for details, expiry, hash changed after edit |
| High risk | Wrong code, expired code, correct code, code by keypad |
| Email | Send, bounce, reply received, malicious reply (injection text), reply from spoofed sender |
| Agents | MCP request from Claude, REST request, webhook result verified, revoked key, policy limit exceeded |
| Latency | End of user speech → first assistant audio, 20 samples, with `calls:speed` for our part and a stopwatch for the whole |

## Demo script (under 3 minutes)
| Time | Shot |
|---|---|
| 0:00-0:15 | Phone on speaker, dashboard visible. Call the number: "Cancel my Acme trial before it bills me." Assistant confirms; hang up. |
| 0:15-0:40 | Dashboard: task thread shows numbered steps (search → reading Acme terms → found support email, bill date Dec 28). |
| 0:40-1:30 | Phone rings. "Is now okay?" "Yes." Summary plays; interrupt: "mention order 1234". Updated summary; "approve". SMS recap arrives; email visible in the inbox. |
| 1:30-2:20 | High risk: pay a demo invoice. Approve by voice → SMS code → read code → approved; receipt JWT shown. |
| 2:20-2:45 | Claude (custom connector, no email access) asks to send an email → phone rings → approve → email sent; Acme's auto-reply appears in the task. |
| 2:45-3:00 | Architecture slide, repo URL, MIT license. |

Rules: live call in the first 15 seconds, scripted, no dead air; record phone audio via speaker + screen capture.

## Submission checklist
- [ ] Working voice agent on ConversationRelay (Twilio Voice + Messaging used)
- [ ] Text description: what, who, how it uses Twilio
- [ ] Public repo, MIT license visible at the top
- [ ] Demo video < 3 min, public on YouTube
- [ ] Tell judges they can call and say "show me": two minutes, no account, app or WhatsApp needed
- [ ] Phone number judges can dial + hosted "call me" trigger; any login details
- [ ] Architecture write-up (adapt docs/02)
- [ ] Re-check judging criteria and rules on https://twilio.devpost.com/ (our fetcher got 403)
