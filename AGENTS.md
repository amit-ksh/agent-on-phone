# Agent rules for kerr

## Product truths (never violate)
- Approvals happen only on outbound calls to the user's verified number, or in the dashboard after a code sent to that phone (`approvals/dashboard.ts`). Reaching the dashboard API is never enough: agents on the same computer can. High-risk actions are approved only on calls. Inbound calls, WhatsApp/SMS and email create tasks, never approvals.
- Messages to the user go through `notify/` (`messageUser`: WhatsApp or SMS, falling back to email; `emailUser`: AgentMail to the user's own inbox). Emails to anyone else are sent from the user's own Gmail/Outlook via Composio, exactly as approved; kerr's AgentMail inbox never emails third parties.
- Long-running goals (`goals/`): the agent plans them; each run is an ordinary task, so every risky action still needs a yes on a call. A goal's approvals are created with `deferCall` and read out together on one review call. Message commands (STOP, PAUSE, RESUME, STATUS, LATER, CALL ME) control goals and calls but never approve anything.
- If an action needs an app that isn't connected, it's refused before any call and the user gets a one-use sign-in link (`integrations/connect.ts`); the waiting task resumes when the app connects.
- Only `approvals/engine.ts → decide()` can approve; only the voice relay and `approvals/dashboard.ts` call it. The LLM never decides consent.
- The voice relay only accepts a call's one-use pass (`issueRelayPass`), which is handed out only in reply to a signed Twilio request. Never accept a call id there.
- High-risk actions need voice approval plus the SMS code.
- An approval is bound to the action hash; any edit makes a new hash. Executors re-verify the receipt against the hash.
- The user names their assistant (`assistant_name`). Every name goes through `checkAssistantName` (`@pah/core/names`), which only accepts names that can be said and heard on a call; greetings always still say it's an AI from kerr.
- Risk tiers are computed by the server, never accepted from an agent.
- Spoken summaries are built from the action itself, never from an agent's `summary`. Long messages get a one-sentence summary that kerr writes from the exact text to be sent, and the user can always say "read it" to hear all of it.
- Connected-app tools (`tool_call`) are low risk only when the slug verb is a read AND the provider says readOnlyHint; executors claim the row so an action runs at most once.
- treg lookups (`agent/lookups.ts`) run only from the hand-checked list in `LOOKUPS`: pure reads, no people or contact data, with a per-call and daily spending cap. treg's own labels are not trusted (its browser agent is labelled "data"). Anything that acts on a website or person must become an approval instead.
- Expired approvals are never executed. `audit_log` is append-only.
- Every query is scoped by `user_id`.

## Conventions
- Node 24, TypeScript strict, pnpm workspaces. Server runs with `tsx` (no build step); imports use `.ts` extensions.
- LLM calls only through `apps/server/src/llm` (`chat`, `chatJson`, `streamText` with a `fast` or `smart` tier) using its neutral `Msg`/`ToolDef` types; never import a provider SDK elsewhere or hardcode a model or provider URL. New providers are a file in `src/llm/providers/`.
- Tests must not need the internet: `pnpm test`. Keep `pnpm typecheck` green.
- Web: shared UI lives in `packages/ui` (`@pah/ui`); values come from `packages/ui/src/tokens.css`; no raw hex in components; status never by colour alone.
- Interactive components are built on Radix (`radix-ui`) so they work by keyboard; animate with Motion (`motion/react`) inside `MotionProvider`, which honours reduced motion.
- Dashboard screens read data only through the `DataSource` in `apps/web/src/app/data` (mock today, HTTP later); never call `fetch` from a page.
- Docs live in `docs/`; update the plan status in `docs/07_Implementation_Plan.md` when finishing an item.
- No secrets in git (`.env` is ignored; update `.env.example` when adding variables).
