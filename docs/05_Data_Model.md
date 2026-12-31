# 05 · Data model

SQLite (`apps/server/src/db/schema.sql`), WAL mode, foreign keys on. IDs are prefixed (`usr_`, `agt_`, `key_`, `tsk_`, `apr_`, `call_`, `msg_`). Timestamps are ISO-8601 UTC.

## Tables
| Table | Key columns | Notes |
|---|---|---|
| `users` | `phone`, `phone_verified_at`, `safety_preset`, `consent_json`, `quiet_hours_json`, `paused_until`, `sms_only`, `inbox_id` | Hackathon: one row, `usr_owner`, seeded from `OWNER_PHONE_NUMBER`/`OWNER_NAME` |
| `agents` | `user_id`, `name`, `policy_json {max_amount_cents, allowed_actions[], allowed_recipients[]}`, `status`, `first_request_at` | One per connection ("Claude, work") |
| `api_keys` | `agent_id`, `key_hash` (HMAC), `prefix`, `scopes`, `last_used_at`, `revoked_at` | Plain key never stored |
| `tasks` | `source` (voice/sms/email/api/mcp/dashboard), `prompt`, `deliver`, `status`, `result_json` | |
| `task_events` | `task_id`, `kind` (note/tool/error/result), `message`, `data_json` | Progress feed for dashboard + API |
| `approvals` | `summary`, `action_json`, `edited_action_json`, `action_hash` (of the current action), `tier`, `risk_reasons_json`, `status`, `confirmed_via_json`, `receipt`, `execution_json`, `callback_url`, `idempotency_key`, `sms_code_hash`, `sms_code_expires_at`, `sms_code_attempts`, `expires_at`, `decided_at` | `UNIQUE(agent_id, idempotency_key)` |
| `calls` | `direction`, `call_sid`, `purpose` (intake/approval/test/report), `status`, `answered_by`, `outcome`, `duration_s`, `attempt`, `transcript_json` | Transcript is text only; no audio recording |
| `messages` | `channel` (sms/email), `direction`, `provider_message_id`, `provider_thread_id`, `counterparty`, `subject`, `body` | Outbound email rows also drive "known recipients" for risk |
| `jobs` | `kind`, `payload_json`, `run_at`, `attempts`, `max_attempts`, `locked_until`, `last_error`, `done_at` | Durable queue |
| `audit_log` | `approval_id`, `action_hash`, `event`, `actor`, `channel`, `detail_json` | **Append-only**: UPDATE/DELETE triggers abort |
| `files` | `name`, `mime`, `size`, `sha256`, `text`, `bytes`, `source` | The user's own files, to attach to emails and forms |
| `held_messages` | `text` | WhatsApp messages kept until the user writes again (24-hour rule) |
| `goals` / `goal_links` | `plan_json` (when, what each run does, limits), `answers_json`, `memory_json`, `status`, `next_run_at` | Jobs that run later, repeat or wait for something; each run is a task |
| `records` / `record_events` | `kind`, `name`, `amount_cents`, `due_on`, `repeats`, `on_list` / `what`, `on_day`, `amount_cents` | What Agent-O-Phone knows, and what happened to it |
| `recipes` / `gaps` | `title`, `use_for`, `steps` / `missing` | How a kind of job was done; what Agent-O-Phone couldn't do yet |
| `kv` | `key`, `value` | Receipt signing keys |

## Approval state machine (`packages/core/src/status.ts`)
```mermaid
stateDiagram-v2
  [*] --> pending: created (medium/high)
  [*] --> approved: created (low tier, by policy)
  pending --> calling: outbound call starts
  calling --> pending: hang-up / not now / no answer
  calling --> approved: "approve" (+ SMS code if high)
  calling --> edited: edited then approved
  calling --> cancelled: "cancel" / 3
  pending --> cancelled
  pending --> expired: deadline passed
  calling --> expired
  pending --> failed
  calling --> failed
  approved --> [*]
  edited --> [*]
  cancelled --> [*]
  expired --> [*]
```
Transitions outside this table throw `409`. Terminal states never move.

## Invariants (enforced in code, covered by tests)
1. An approval reaches `approved`/`edited` only through `engine.decide()`, called only from the outbound call relay from `approvals/dashboard.ts` (after a code sent to the user's phone), and from `orchestrator/` (a WhatsApp answer to the exact versions listed in `asks`).
2. `decide('approve')` on a `high` tier requires `'sms'` in `via` (verified code).
3. Every edit recomputes `action_hash` and clears any pending SMS code; consent given before the edit does not carry over.
4. The executor runs only if `approval.action_hash` equals the hash in the job and the receipt verifies against it.
5. Expired approvals are never executed (expiry job + executor status check).
6. `audit_log` rows cannot be changed or deleted.
7. Every dashboard and API query is scoped by `user_id` and triggers (`db/ownership.ts`) refuse a row that points at another user's. `signups` holds people who haven't finished joining (forgotten after a day), `sessions` who is signed in to the dashboard.

## Task lifecycle
`queued → running → (waiting_approval → done|cancelled) | done | failed`. Cancelling a task does not cancel an approval already decided.

## Retention (planned, week 5)
Transcripts and email bodies: 30 days; audit log: 1 year; delete-my-data wipes everything except anonymised audit rows.
