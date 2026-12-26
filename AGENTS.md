# Agent rules for kerr

## Product truths (never violate)
- Approvals happen only on outbound calls to the user's verified number, in the dashboard after a code sent to that phone (`approvals/dashboard.ts`), or by a WhatsApp answer from that number to a list kerr sent (`orchestrator/`; exact versions only, read by fixed rules, never by AI). Reaching the dashboard API is never enough: agents on the same computer can. High-risk actions are approved only on calls. Inbound calls, SMS and email create tasks, never approvals.
- Messages to the user go through `notify/` (`messageUser`: WhatsApp or SMS, falling back to email; `emailUser`: AgentMail to the user's own inbox). Emails to anyone else are sent from the user's own Gmail/Outlook via Composio, exactly as approved; kerr's AgentMail inbox never emails third parties.
- Notifications (`notify/push.ts`) come on top of a message, never instead, and only inform: no codes, no sign-in links, no approving. Requests are announced only from `orchestrator/`.
- Everything kerr does is a job. A one-off is a task (`tasks`); one that runs later, repeats or waits for something is a goal (`goals/`) whose runs are tasks. `goals/list.ts` shows both as one list. AI plans a goal, but every date is worked out by `core/clock.ts` in the user's time zone. Never tell the user something will happen later unless it is booked.
- To teach kerr something new, add an entry in `abilities/` (and, for a new kind of action, one in `executors/` and `@pah/core`). The worker, approvals, messages and dashboard should need no changes. An ability with effects outside kerr has `acts: true` and only ever returns an approval.
- Steps (`taskEvent`) are shown to the user while kerr works: write them in plain words ("Reading acme.com"), without addresses, ids or tool names.
- A task may have several approved steps. It pauses in `agent/state.ts` and carries on with the results; it must never repeat a step that was done or may have been done.
- Long-running goals (`goals/`): the agent plans them; each run is an ordinary task, so every risky action still needs a yes. A goal's approvals are created with `deferAsk` and asked for together after the run; a run that found nothing new stays quiet. Message commands (STOP, PAUSE, RESUME, STATUS, LATER, CALL ME) control goals and calls but never approve anything.
- If an action needs an app that isn't connected, it's refused before any call and the user gets a one-use sign-in link (`integrations/connect.ts`); the waiting task resumes when the app connects.
- Only `approvals/engine.ts → decide()` can approve; only the voice relay, `approvals/dashboard.ts` and `orchestrator/` call it. The LLM never decides consent.
- The voice relay only accepts a call's one-use pass (`issueRelayPass`), which is handed out only in reply to a signed Twilio request. Never accept a call id there.
- High-risk actions need voice approval plus the SMS code.
- An approval is bound to the action hash; any edit makes a new hash. Executors re-verify the receipt against the hash.
- The user names their assistant (`assistant_name`). Every name goes through `checkAssistantName` (`@pah/core/names`), which only accepts names that can be said and heard on a call; greetings always still say it's an AI from kerr.
- Risk tiers are computed by the server, never accepted from an agent.
- Don't burden the user. Anything that needs them goes through `orchestrator/`: one grouped message first, a call only when `chooseRoute` says so, no repeat calls. Never call `placeCall` or message about an approval from anywhere else.
- Requests from a person go through `orchestrator/triage.ts` first, which handles instructions about kerr itself (stop a goal, don't call, hold, cancel). It may only do harmless things there, never approve.
- The user never hears or reads raw fields (ids, columns, links, tool names), on calls or in messages. Every description of an action comes from `orchestrator/summary.ts`, written from the action itself, never from an agent's `summary`. The full message is read or shown only when they ask ("read it", SHOW).
- Connected-app tools (`tool_call`) are low risk only when the slug verb is a read AND the provider says readOnlyHint; executors claim the row so an action runs at most once.
- treg lookups (`agent/lookups.ts`) run only from the hand-checked list in `LOOKUPS`: pure reads, no people or contact data, with a per-call and daily spending cap. treg's own labels are not trusted (its browser agent is labelled "data"). Anything that acts on a website or person must become an approval instead.
- Memory (`memory/`): one table for everything kerr knows about daily life. AI says what happened; days left, averages and totals are worked out in code. Never save passwords, card or identity numbers (`secretIn`).
- Rules (`core/rules.ts`): spending limit and contacts in "never" rules are enforced in `createApproval` for every caller. AI may only make rules stricter; anything looser needs the phone code.
- Recipes (`recipes/`) are advice text for the worker. They can't add an ability, approve or change a rule, and learned ones are written only from ability names, never from web content.
- Buying (`stores/`): only the store sets prices, fees and address. An order is always high risk, can't be edited, is re-priced just before it is placed, and is never retried. Add a store only when it allows outside assistants to order.
- Finding things to buy (`stores/catalog.ts`) only looks and links: the person pays at the shop. Send it search words and country, never who is asking. The AI only handles kerr's short `/buy/` links.
- Jobs that run on their own read the user's email only if the job is about email or the user turned it on in Rules.
- Files (`files/store.ts`): only WhatsApp, dashboard and the user's Drive can add one. Actions refer to a file by id; the server fills in name, size and sha256, so the exact contents are part of what is approved, and every summary names the file.
- Website forms (`forms/`): labels, options and the button come from the live page, never from an agent. `submitForm` checks it is the same form, reads the answers back and presses the button once; an unclear outcome is reported as unconfirmed, never as success. kerr never signs in, solves "are you human" checks, or fills in passwords, cards or identity numbers. The browser only reaches public addresses.
- The phone number changes only through `approvals/phone.ts`: a code from the current phone, then one spoken to the new phone.
- Calls to a business (`voice/business.ts`) always open by saying it's an AI and for whom, know only the approved goal and `may_share`, and never pay or agree to costs.
- After 24 hours without a WhatsApp message from the user, only the approved templates may be sent (`notify/whatsapp.ts`); the real message is held. The first reply only opens the chat: it never counts as a yes.
- Quiet hours (`core/quiet.ts`) hold everything that can wait. Only something the user called urgent may ring then.
- A task may ask the user one question (`ask_user`); their next message answers it and is never read as an approval.
- Language (`core/language.ts`): write everything in English; `messageUser` and the relay translate it. Never translate text that will be sent (mark it `EXACT`), and never let a translation carry facts. Yes and no in other languages come from the fixed list in `orchestrator/replies.ts`.
- Voice messages (`voice/transcribe.ts`) are written down by AI, so they can give tasks, say no, SHOW and CHANGE, but never approve.
- What people are told about their data (`core/legal.ts`) must stay true: how long things are kept is in `jobs/housekeeping.ts`. A new outside service that sees personal data has to be named there, with a new `TERMS` date.
- Expired approvals are never executed. `audit_log` is append-only.
- Many people share one kerr number; a person is told apart by the number they write or call from, their dashboard session, or their agent's key, always decided by the server. AI never sees, chooses or passes a user id: abilities get the user from the job. `OWNER_ID` may only be used in start-up, sign-in and limits.
- Every query is scoped by `user_id`. The database also refuses to join one user's row to another's (`db/ownership.ts`: add new tables there, which also makes `core/account.ts` delete them with the account), and `test/users.test.ts` tries every dashboard route as another user.
- New people get an account by writing or calling (`signup/`), after a yes read by fixed rules. WhatsApp senders are proven; a caller or SMS sender is proven only by calling them back and pressing 1. Never fall back to the owner's phone or email for someone else.
- What goes out in the user's name (emails, posts, forms) is written as the user and signed with only their name, never by an "assistant". Phone calls still always say it's an AI.

- The chat (`core/chat.ts`) is kept for a few days so follow-ups make sense: never codes or links to kerr's own pages. It reaches the worker only when `triage` says the message refers back, and only as background, never as a request.
- A WhatsApp button names the list it was sent with (`answerByButton`): one from an older list does nothing. A bare "yes" after kerr offered something else never approves (`openOffer`).
- Forwarded messages are someone else's words: never a command, an answer or a yes, only material for the `forwarded` recipe.
- On calls (`voice/relay.ts`): never hang up on someone who may have more to say; ask if there is anything else (`goOn`, `more`). Nothing is done with half a sentence. The user's own things are only said aloud on calls kerr placed, or ones the phone network vouches for; caller ID can be faked.
- Billing (`billing/`): Paddle takes the payment, kerr never sees a card. On a call kerr sends the payment link, stays on the line and says when Paddle confirms it; a card number spoken or typed on a call (`saysACard`) is refused before it is kept, logged or shown to AI. A plan changes only by what Paddle answers when asked, for a subscription carrying the user's id; never by what a browser or webhook says. Limits per plan are in `billing/plan.ts` and `core/limits.ts`.

## Conventions
- Node 24, TypeScript strict, pnpm workspaces. Server runs with `tsx` (no build step); imports use `.ts` extensions.
- LLM calls only through `apps/server/src/llm` (`chat`, `chatJson`, `streamText` with a `fast` or `smart` tier) using its neutral `Msg`/`ToolDef` types; never import a provider SDK elsewhere or hardcode a model or provider URL. New providers are a file in `src/llm/providers/`.
- Tests must not need the internet: `pnpm test`. Keep `pnpm typecheck` green.
- Web: shared UI lives in `packages/ui` (`@pah/ui`); values come from `packages/ui/src/tokens.css`; no raw hex in components; status never by colour alone.
- Interactive components are built on Radix (`radix-ui`) so they work by keyboard; animate with Motion (`motion/react`) inside `MotionProvider`, which honours reduced motion.
- Dashboard screens read data only through the `DataSource` in `apps/web/src/app/data` (mock today, HTTP later); never call `fetch` from a page. Show query results through `Load` (`components.tsx`), which handles loading and errors.
- Docs live in `docs/`; update the plan status in `docs/07_Implementation_Plan.md` when finishing an item.
- No secrets in git (`.env` is ignored; update `.env.example` when adding variables).
