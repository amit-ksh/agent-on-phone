# 01 · Product overview

## One line
**Agent-O-Phone is a phone line for AI agents.** Give an agent a task by phone, hang up, and get a call back when the work is done or a decision is needed. Any other agent (Claude, ChatGPT, Zapier, a coding agent) can use it as the approval step before it sends, pays or deletes anything.

## Problem
- Agents stall waiting for approvals buried in an app or inbox nobody is looking at.
- Giving agents direct permission to send email or spend money is risky.
- Long-running tasks have no natural way to reach a person who is driving, in a meeting or away from a screen.

## Users
| Persona | Need | Entry point |
|---|---|---|
| Busy individual ("Sam") | Offload errands (cancel a trial, find a flight, chase a landlord) without opening an app | Calls/texts the assistant number |
| Agent power user | Let Claude/ChatGPT act, but only with a real yes | Remote MCP connector |
| Developer / automation builder | Human-in-the-loop gate for scripts, Zapier, coding agents | REST API, webhooks, CLI |

## The loop
1. **Intake**: the user calls (or texts, or emails) a task. The assistant confirms it in one sentence and says they can hang up.
2. **Background work**: the worker agent researches with context.dev and drafts the action.
3. **Callback**: Twilio calls the user with a 20-30 second summary; they say approve, edit or cancel (or press 1/2/3).
4. **Execution**: only after approval, the action runs (email via AgentMail) and a recap goes out by SMS.

## Hackathon scope
**Must have (judged demo path)**
- Voice intake on an inbound call (ConversationRelay) and outbound "call me" intake from the dashboard.
- Worker with context.dev tools (search, read page, extract).
- Outbound approval call: interrupt, details, voice edit, keypad fallback.
- Server-side risk tiers; SMS code for high risk.
- Action-hash binding and signed receipts; append-only audit log.
- AgentMail send after approval; replies attach to the task.
- MCP server + REST API + signed webhooks for external agents.
- Retries, voicemail handling, expiry, SMS fallback.
- Dashboard (mobile-first) in the reference visual style.

**Nice to have**: batching several approvals into one call, "call me later" rescheduling with a time, page monitors, OAuth for MCP, receipt verification helper/CLI (`pah ask`), Stripe test-mode payment executor.

**Cut**: billing. (Accounts, sign-up by phone, WhatsApp and the user's own mailbox were first cut, then built.)

## How this scores (Track 1)
The Devpost page returned 403 to our fetcher, so **verify judging criteria by hand** at https://twilio.devpost.com/. Based on the brief, plan for:
- **Twilio usage depth**: ConversationRelay (voice agent), Programmable Voice (outbound calls, AMD, status callbacks), Messaging (SMS codes, recaps, SMS intake). Optional: Verify for phone verification.
- **Working voice agent** that a judge can dial (the account is a full, upgraded account, so unverified numbers can be called and can call in).
- **Real problem, clear demo**: show a live call in the first 15 seconds (script in [10](10_Testing_and_Demo.md)).
- **Safety story**: consent cannot be produced by the model; approvals are bound to a hash and only happen from the user's own phone: on outbound calls, by WhatsApp answer, or in the dashboard with a code.

## Success metrics for the demo
- End of user speech → start of assistant reply under 1.5 s on the approval call (deterministic replies are instant; LLM classification ~0.4-1.3 s on Nebius today).
- Intake-to-callback for the Acme demo task under 2 minutes.
- Zero ways to approve without the outbound call (+ SMS code for high risk), shown by tests.
