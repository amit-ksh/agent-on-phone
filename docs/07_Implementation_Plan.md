# 07 · Implementation plan

Deadline **Mon Jan 25, 2027, 5:00 PM PST**. Record on **Jan 23**; Jan 24-25 are buffer only. ✅ done · 🔜 next · ⬜ planned.

## Week 0-1 · Dec 21-27 · Spike
| Item | Status | Acceptance |
|---|---|---|
| Monorepo (pnpm, TS strict), server, web, core package | ✅ | `pnpm typecheck` and `pnpm test` green (25 tests) |
| Credentials wired (Twilio, AgentMail, context.dev, Nebius) | ✅ | `pnpm check:creds` all ✔ |
| Schema, job queue, audit log | ✅ | Tests: append-only audit |
| Action hash, risk tiers, receipts, approval engine | ✅ | Tests: hash/edit/receipt/high-risk |
| ConversationRelay TwiML + relay state machine | ✅ (untested on a real call) | |
| REST `/v1` + MCP `/mcp` | ✅ | Test: MCP `tools/list` |
| Dashboard in reference style | ✅ | Screens in [03](03_Design_System.md) |
| Set `OWNER_PHONE_NUMBER`, start tunnel, `pnpm twilio:configure` | 🔜 | Inbound call reaches the relay |
| First real **test call** (dashboard → phone rings → "approve") | ✅ Dec 23 | Outcome `test_passed` in calls table |
| Hardcoded approval call end-to-end + AgentMail test send | 🔜 | Email lands in a Gmail inbox |
| Voice adapter decision (ConversationRelay vs Agent Connect) | 🔜 | ADR-001 confirmed after first calls |
| Twilio number/messaging registration check (A2P 10DLC for US SMS) | 🔜 | Know whether SMS to the demo phone delivers |

## Connected apps · every action type (pulled forward, Dec 21) · see [12](12_Connected_Apps_and_Scaling.md)
| Item | Status | Acceptance |
|---|---|---|
| `tool_call` action + risk rules (slug verbs + provider hints, stricter wins) | ✅ | Core tests: lying hints can't lower risk; unknown → high |
| Composio provider (tool metadata cache, execute, connect links, connections) | ✅ | Live: connect link returned; unknown tool / missing argument rejected |
| Validation before any call (tool exists, toolkit, arguments, connected, `allowed_toolkits`) | ✅ | Tests: 422/409/403 |
| Run-once executor (receipt re-check, atomic claim, no auto-retry of failures) | ✅ | Test: 3 concurrent executions → 1 side effect |
| Spoken templates for ~30 tools + generic fallback; edits re-classify risk | ✅ | Tests |
| REST `/v1/apps*`, MCP `list_apps`/`find_app_tools`/`use_app`; worker `use_app` | ✅ | Test: MCP tools/list |
| "Your apps" on the Connect screen | ✅ | Screenshot in [12](12_Connected_Apps_and_Scaling.md) |
| Connect Gmail, Calendar, GitHub for the demo account and run one approval per app on a real call | 🔜 | Needs the first real call |
| Scaling: Postgres + BullMQ/Redis, split api/relay/worker, load test 500 tasks | ⬜ Jan 4-10 | p95 < 2 s to call enqueued; 0 duplicate executions |
| AI phones a business (third-party outbound call) | ✅ built, 🔜 real call | Books a table at a test number |
| Coding-agent hook + `agent-o-phone` CLI | ✅ | Force-push blocked until approved |
| Payments demo | ✅ | Paddle test mode, see below |

## Frontend redesign (Dec 21) · see [03](03_Design_System.md)
| Item | Status | Done when |
|---|---|---|
| `@pah/ui` design system: tokens, Radix-based components, Motion helpers, `/design-system` page | ✅ | Every component shown working, axe 0 violations |
| Landing page with motion (hero, live call scene, how it works, apps, safety, pricing, FAQ) | ✅ | Desktop + 390 px screenshots checked |
| Dashboard: Home, Approvals, Activity (virtual list), Apps (connect by link), Agents & keys, Account & billing, Safety | ✅ (mock data) | Keyboard checks 10/10 |
| Mobile app as PWA (bottom tabs, new-task sheet, manifest) | ✅ (no service worker yet) | Installable from the browser |
| HTTP `DataSource` replacing the mock; server routes for plans, usage, invoices | ✅ | Same screens on real data |
| Connect an app from a call: intent on the call → one-use link by SMS/WhatsApp → task resumes | ⬜ | Say "connect my Gmail", tap link, task continues |
| Server-side cache/proxy for Composio app logos | ⬜ | No third-party image requests from the page |
| Playwright + axe in CI; service worker + push | ⬜ | Green in CI |
| Name (Agent-O-Phone) and logo with loading animation; favicon, app icons, splash | ✅ | Shown on /design-system#brand |
| LLM adapter: OpenAI-compatible, Anthropic, Bedrock, mock; per-tier routes and fallback | ✅ | 7 offline tests; live on Nebius |
| AWS deploy per [aws-architecture.html](aws-architecture.html): ROLE split (api, relay, worker), Postgres, BullMQ on Redis, CDK, CI | ⬜ Jan 4-10 | Stage 1 live at about $85/month, load test passes |

## Draft implementation (Dec 21) · order: implementation → testing → billing (later) → deployment + domain (later) → demo
| Item | Status | Done when |
|---|---|---|
| Messages to the user on WhatsApp (Twilio sandbox), email fallback; SMS optional (`MESSAGE_CHANNEL`) | ✅ | Codes, receipts, recaps, links all go through `notify/` |
| Reports and things made for the user emailed via AgentMail; emails to others sent from the user's own Gmail/Outlook (Composio) | ✅ | send_email runs `GMAIL_SEND_EMAIL` / `OUTLOOK_SEND_EMAIL` exactly as approved |
| Connect an app by link: refused-before-call, one-use link on WhatsApp, watcher, task resumes | ✅ | 5 tests; live Composio link checked |
| "Connect my Gmail" on an intake call | ✅ (needs a real call to try) | Relay sends the link and says so |
| Dashboard on real data (`/api` endpoints, HTTP data source; `?mock` keeps the demo data) | ✅ | Real task run end to end on Nebius |
| Twilio number from heckle for calls; WhatsApp sandbox join; first real call | 🔜 testing | Needs your phone number, a tunnel, and the sandbox join |
| Long-running goals: the agent plans each goal (questions, apps, cadence, steps, limits), asks on WhatsApp, reads files (PDF), sends sign-in links, runs on schedule, remembers what it did | ✅ | 4 tests; live plan on Nebius |
| One review call per goal run: prepared approvals wait and are read one after another (approve, skip, edit) | ✅ (needs a real call to try) | No per-item calls in tests |
| Message commands: STOP, PAUSE, RESUME, STATUS, LATER, CALL ME (never approve anything) | ✅ | |
| Goals page in the dashboard (create, pause, resume, run now, stop) | ✅ | Axe 0 issues |
| Research tools on context.dev: sourced answers, news, reading a site by topic; search results now include their summaries | ✅ | Checked live |
| Files from the user by WhatsApp or email: PDF, Word, Excel, PowerPoint, photos and scans (OCR) | ✅ (email needs a real message to try) | Tests; OCR checked live |
| Page watches: a goal can watch a page or search and run early when it changes | ✅ | 4 tests; monitors created and removed live |
| Live lookups through treg: 31 checked read-only tools for jobs, travel, places, shopping, markets; spending caps | ✅ | 6 tests; task run live on Nebius |
| Website forms: read the page, prepare answers, ask for a yes, send exactly that | ✅ (single-step forms) | 9 tests with a real browser; a real job form read correctly |
| Attach the user's files to emails and forms; keep files sent on WhatsApp or added in the dashboard | ✅ | 7 tests; live upload checked |
| Phone number changes only with codes from the old and new phone | ✅ (real codes still to try) | 3 tests |
| Tasks can ask one question on WhatsApp and carry on with the answer | ✅ | Tested with the real model |
| WhatsApp templates for messages after 24 hours, with the real message held until a reply | ✅ code, 🔜 WhatsApp approval | `pnpm --filter @pah/server whatsapp:templates --submit` |
| Quiet hours in the user's own time zone | ✅ | 2 tests |
| Agent-O-Phone phones a business after a yes, and reports back | ✅ (needs a real call to try) | 2 tests |
| Voice messages on WhatsApp, written down on this computer or by a hosted Whisper (`STT_API_KEY`) | ✅ (a real voice message still to try) | Real English and Hindi clips; local Hindi is rough |
| The user's own language in messages and calls; automatic or chosen in settings | ✅ (a real call still to try) | 9 tests; Hindi, Hinglish and Tamil checked with the real model |
| A task that needs an app that isn't connected sends the sign-in link at once | ✅ | 1 test; checked with the real model |
| Coding agents ask before risky commands: `packages/cli` (`agent-o-phone ask`, `agent-o-phone run`, Claude Code hook) | ✅ | 5 tests |
| Goal dialog with everything about a goal; steps hidden on tasks; loading and error states on every page | ✅ | All pages checked in 3 states |
| Phone field with a searchable country picker (flags, number check, paste a full number) | ✅ | Keyboard and 375 px checked |
| Decide in the dashboard: approve (code from the phone), edit, cancel, or call me now; high risk stays on calls | ✅ | 5 tests; one real code still to try |
| Orchestrator: one WhatsApp message for everything that needs a yes (YES / NO / SHOW / CHANGE), calls only when urgent, high risk or asked for, grouped results, quiet goal runs | ✅ | 13 tests; first real WhatsApp yes on Dec 23 |
| Plain summaries everywhere: raw fields never reach the user on calls or in messages | ✅ | Tested with raw and failing model output |
| Outgoing mail checks: guessed addresses and missing attachments go back to the agent | ✅ | 1 test |
| Name your assistant: used in greetings, messages and when you address it; names that can't be spoken are refused | ✅ | Name rules and greeting tested |
| Better conversations (Dec 26): follow-ups, buttons, "typing…", hello with things to try | ✅ | `test/talk.test.ts`; follow-ups checked with the real model. Buttons still to be seen on a phone |
| Better calls (Dec 26): waits for finished sentences, several tasks in one call, answers on the call, "anything else?", silence | ✅ | Conversation checked with the real model; still to be tried on a real call |
| Forwarded messages, and a reminder when an email isn't answered (Dec 26) | ✅ | Bill, invite and scam checked with the real model |
| Billing: Agent-O-Phone Pro with Paddle (Dec 26) | ✅ test mode | Paid with the test card, seen as Pro after 6 s, cancelled, back to Free. Live mode needs Agent-O-Phone's own Paddle account |
| Paying for Pro during a call (Dec 26): the link goes to their phone, Agent-O-Phone stays on the line and says when Paddle confirms it; card numbers are refused | ✅ test mode, 🔜 on a real phone | `test/billing.test.ts`, and acted out in `simulate billing` |
| Deployment (AWS standard plan) and domain | ⬜ later | |

## Ready for real people (Dec 26)
| Item | Status | Done when |
|---|---|---|
| Long work is never started twice; a restart finishes or hands over what is running | ✅ | Tests; the server stopped cleanly from a clean install |
| Someone whose task breaks is always told, with "Try again" | ✅ | Test |
| An action cut off by a restart is reported as "please check", never repeated | ✅ | Test |
| Refuses to start in production with unsafe settings; says what is half done | ✅ | `core/preflight.ts`, tried |
| Security headers, page policy, request limits, no inner details in errors; a caller hears a sentence instead of an error | ✅ | Tests; no policy errors on any page in a browser |
| Daily backup (7 kept), old words removed (calls and emails 30 days, chat 7) | ✅ | Tests |
| Download my data; delete my account with a phone code | ✅ | Tests; every table checked for leftovers |
| Privacy and terms pages in plain words, linked from sign-up | ✅ text, 🔜 legal review | `core/legal.ts` |
| Email tasks only from a proven sender | ✅ | Test; a real email still to try |
| Dashboard describes a request from the action itself, never from the agent's words; exact details one tap away | ✅ | Test |
| Pausing one agent works; revoking cancels its requests | ✅ | Test |
| Home for everyday people: first steps, what is coming up, no developer words; landing page the same | ✅ | Desktop and 390 px checked |
| A tab left open over a release loads the new version by itself; missing pages and files answer "not found" | ✅ | Acted out in a browser |
| Notifications on phones and computers when something needs a yes | ✅ | Tests; one really delivered through Google's service to Chrome. 🔜 iPhone and Android by hand |
| What Agent-O-Phone is doing is shown live on Home and Jobs, and by STATUS; the page reconnects after a release | ✅ | Tests; Chrome on desktop and 390 px |
| Finding things to buy, with a link to the shop's checkout | ✅ off by default, 🔜 Shopify id | Tests; a real search for the US and India, two checkouts opened |
| Locked backups away from the server, and a command to get them back | ✅, 🔜 a bucket | Tests against a stand-in for S3, restore included |
| Dockerfile, CI, Render blueprint, Fly settings | ✅, 🔜 first deploy | Built and run here on Jan 1: refuses unsafe settings, serves every page, keeps its data over a restart |
| 250 people at the same moment on one server | ✅ | `load`: nothing twice, nothing lost |
| A spoken yes is recognised by fixed rules only | ✅ | Test, and the scenes |
| Demo video from the real app, with ElevenLabs voices | ✅, 🔜 a scene on a real phone | `demo:film` |
| Devpost text | ✅ draft | [13](13_Devpost_Submission.md) |
| Whole product acted out: 39 scenes of calls, chats, emails and dashboard with the real AI model (`simulate`), or played by hand (`simulate --play`) | ✅, 🔜 the same on a real phone | All scenes pass; see [docs/10](10_Testing_and_Demo.md#acting-it-out-calls-and-chats-without-a-phone) |

## Week 2 · Dec 28-Jan 3 · Intake and worker
- ✅ Intake call polish: several tasks, answers on the call, silence handling.
- ⬜ Worker on real tasks: Acme-style cancellation (build a small "Acme" demo site with a terms page + support email we control), flight search report.
- ✅ Task progress in dashboard (SSE) with numbered tool steps.
- ⬜ SMS intake end-to-end.
- **Exit**: call in a task, hang up, see the worker's steps live, get a draft approval created.

## Week 3 · Jan 4-10 · Callback and approval engine
- ⬜ Full approval call on real phone: interrupt, details, edit by voice, keypad, high-risk SMS code.
- ⬜ Retries, voicemail, "not now", expiry, SMS fallback verified on real calls.
- ⬜ AgentMail send + reply webhook → task facts (`pnpm agentmail:setup`).
- ✅ Streamed intake replies: the first sentence is spoken while the rest is written.
- ⬜ Stripe test-mode `payment` executor for the high-risk demo (or a "demo invoice" executor).
- **Exit**: the 3-minute demo works start to finish once.

## Week 4 · Jan 11-17 · Gateway and extras
- ⬜ Deploy to Render/Fly with persistent disk (`render.yaml` and `Dockerfile` are ready); real domain; point Twilio + AgentMail at it.
- ⬜ Claude custom connector against `/mcp`; OAuth if the connector requires it (fallback: Bearer header).
- ⬜ Webhook delivery tested with a request bin; signature verification example.
- ⬜ `pah` CLI + Claude Code hook example in `examples/`.
- ⬜ Dashboard: onboarding flow and live transcript on real calls (live call card and audit page are built on mock data).
- ✅ Inbound email tasks with SPF/DKIM check (a real email still to try).

## Week 5 · Jan 18-22 · Hardening
- ⬜ Test matrix in [10](10_Testing_and_Demo.md) on real calls (noise, accents, interruptions, silence).
- ⬜ Latency measurement and tuning (voice, `speechTimeout`, model choice).
- ✅ Rate limits, retention job, delete-my-account. ⬜ Email caps.
- ⬜ README, architecture diagram image. ✅ MIT license visible, `.env.example` complete.

## Jan 23 · Record and submit
- ⬜ Record demo (< 3 min) to script; upload public to YouTube.
- ⬜ Devpost: description, Twilio usage, repo link, phone number for judges + "call me" link, credentials if any.

## Risks to watch
| Risk | Mitigation |
|---|---|
| US SMS deliverability (10DLC registration takes days) | Check in week 1; fallback: read the code by voice-call-to-second-number, or use Twilio Verify for codes |
| ConversationRelay voice/latency not good enough | Try Google/Amazon TTS, Deepgram flux; Agent Connect as plan B |
| LLM tool-calling quality on Qwen | Swap `LLM_SMART_MODEL` (env only); keep tools few and schemas tight |
| Claude connector auth requirements | Ship OAuth early in week 4; webhook/REST fallback in demo |
| Demo depends on live web pages | Own demo "Acme" site |
| One system for any job: abilities list, tasks and goals as one kind of job with several steps, exact-time and event triggers, memory, rules, recipes, "nothing fits" steps | ✅ | 25 tests; 34 everyday requests tried on the real model with sending off (`pnpm --filter @pah/server try:requests`) |
| Jobs page (replaces Goals and Activity), "What Agent-O-Phone knows", and Rules in settings | ✅ | Axe 0 on desktop and phone; main actions clicked through |
| Ordering from a store: approval type, spending limit, price check before placing | ✅ with a test store, 🔜 a real store | Waiting for a store that allows outside assistants (Swiggy Instamart first) |
| Joining by WhatsApp, SMS or a call, with no form: name, yes, and a call back for numbers that can be faked | ✅ | 9 tests; not yet tried on a real phone |
| Many people on one number: sign-in with a phone code, everything per user, ownership checked by the database, daily limits, fair queue | ✅ | 12 tests; two people signed in and out in a real browser, axe 0 |
| Emails, posts and forms signed with only the user's name | ✅ | 1 test; 3 emails with the real model |
| Regular calls to family ("call Mum every day at 9 and ask if she took her medicine"): one yes for up to 30 days, Mum presses 1 to agree, one more try after 15 minutes, then the user is told | ✅ | 23 tests; 3 scenes acted out with the real model, one in Hindi; not yet tried on a real phone |
| Asking for as few apps as possible: uses what is connected, guesses the free one they have, offers both if unsure, "I use Outlook" switches | ✅ | 9 tests; 2 scenes with the real model |
| Faster answers on calls: speaks after the first sentence, and records how long people waited | ✅ | 21 pairs with the real model: 0.55 s instead of 0.88 s; not yet measured on a real line |
| One conversation over calls, WhatsApp, texts and email: carries on from the chat, typing during a call, hanging up halfway, answers where they wrote | ✅ | 15 tests; 4 scenes with the real model; not yet tried on a real phone |
| "Show me what you can do": a two-minute demo on the phone without an account | ✅ | 4 tests; 2 scenes with the real model |
| All of Google counts as one app on the Free plan | ✅ | 1 test |
