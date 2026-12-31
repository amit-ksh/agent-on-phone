# Agent-O-Phone: technical planning

Planning set for the Twilio Voice AI Hackathon (Track 1, The Voice AI Agent). Submission deadline: **January 25, 2027, 5:00 PM PST**.
The original product brief is [Phone-a-Human Application Documentation.pdf](./Phone-a-Human%20Application%20Documentation.pdf); these documents turn it into an engineering plan and record what is already built.

| # | Document | What it answers |
|---|---|---|
| 01 | [Product overview](01_Product_Overview.md) | What we build, for whom, scope for the hackathon, how it scores |
| 02 | [System architecture](02_System_Architecture.md) | Components, data flow, sequence diagrams, technology decisions |
| 03 | [Design system](03_Design_System.md) | Light gradient design, `@pah/ui` tokens and components, landing + dashboard + mobile screens, keyboard and accessibility |
| 04 | [API specification](04_API_Specification.md) | REST, MCP tools, webhooks, receipts, errors |
| 05 | [Data model](05_Data_Model.md) | Tables, state machines, invariants |
| 06 | [Voice and call design](06_Voice_and_Call_Design.md) | ConversationRelay protocol, call state machine, scripts, failure paths |
| 07 | [Implementation plan](07_Implementation_Plan.md) | Week-by-week plan with status and acceptance criteria |
| 08 | [Setup and deployment](08_Setup_and_Deployment.md) | Local setup, credentials, tunnel, Twilio/AgentMail config, hosting |
| 09 | [Security and threat model](09_Security_and_Threat_Model.md) | Threats, controls, compliance |
| 10 | [Testing and demo](10_Testing_and_Demo.md) | Test matrix, demo script, submission checklist |
| 11 | [Decisions and open questions](11_Decisions_and_Open_Questions.md) | Decision log (ADRs), risks, open items |
| 12 | [Connected apps and scaling](12_Connected_Apps_and_Scaling.md) | Every action type via Composio, difficulty per area, scaling design |
| 13 | [Devpost submission](13_Devpost_Submission.md) | The text to paste, and the last checks |
| — | [AWS architecture](aws-architecture.html) | ECS Fargate (api, relay, worker), Postgres + Redis/BullMQ, no orchestrator yet, failure handling, cost by stage, build plan |

**Status on Dec 21, 2026:** week-1 spike code is in place: monorepo, server (voice, approvals, worker, REST, MCP), dashboard, 15 passing tests, and all four integrations (Twilio, AgentMail, context.dev, Nebius LLM) checked with live credentials. **Update (Dec 21):** connected apps via Composio are built: `tool_call` actions, risk rules, run-once executor, spoken templates, REST/MCP `use_app`, and the "Your apps" screen; 25 tests pass. A real phone call has not been made yet: that needs `OWNER_PHONE_NUMBER`, a tunnel and `pnpm twilio:configure` (see [08](08_Setup_and_Deployment.md)).

**Update (Dec 21, later):** frontend redesign from the second reference: shared `@pah/ui` package (tokens, Radix-based accessible components, Motion animations), a new landing page, and a new dashboard (desktop + mobile PWA) running on mock data through one `DataSource` interface. Keyboard checks 10/10 and axe 0 violations on all pages. See [03](03_Design_System.md).

**Update (Dec 21, evening):** the product is now called **kerr** (renamed Agent-O-Phone on Dec 31; domain not bought yet; free .com options found: getkerr, usekerr, kerrapp, callkerr, askkerr). New logo: a Kerr black hole (dark horizon, photon ring, lensed arc, tilted accretion disk in the brand gradient): everything spirals into one point, your yes. Loading: light streaks orbit; done: a check forms in the core (`LogoMark`, `Loader`, `BootLoader` in `@pah/ui`). AWS architecture chosen: see [aws-architecture.html](aws-architecture.html).

**Update (Dec 31):** the product is now called **Agent-O-Phone** everywhere people see or hear it (ADR-015).

**Update (Dec 26, later):** notifications when something needs a yes, live progress, finding things to buy with a link to the shop's checkout (off until you accept Shopify's terms), and locked backups away from the server.

**Update (Dec 26):** ready to be put online: safe restarts, backups, clean-up of old data, download and delete my account, privacy and terms, request limits, a container and CI. What is left needs accounts and a real phone; see "Before real people use it" in [08](08_Setup_and_Deployment.md) and the plan in [07](07_Implementation_Plan.md).
