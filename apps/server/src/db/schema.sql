-- Agent-O-Phone schema (SQLite). Timestamps are ISO-8601 UTC strings. JSON columns hold canonical JSON text.
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  assistant_name TEXT NOT NULL DEFAULT 'Agent-O-Phone', -- what the user calls their assistant; checked by checkAssistantName
  email TEXT UNIQUE,
  phone TEXT,                       -- verified E.164; the only number approvals go to
  phone_verified_at TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  language TEXT NOT NULL DEFAULT 'en-US',   -- what Agent-O-Phone writes and speaks (core/language.ts)
  language_auto INTEGER NOT NULL DEFAULT 1, -- follow the language the user writes in
  safety_preset TEXT NOT NULL DEFAULT 'balanced' CHECK (safety_preset IN ('cautious','balanced','custom')),
  consent_json TEXT NOT NULL DEFAULT '{}',
  quiet_hours_json TEXT,
  paused_until TEXT,
  sms_only INTEGER NOT NULL DEFAULT 0,      -- never call
  channel TEXT CHECK (channel IN ('whatsapp','sms')), -- where their messages go; empty means the server's default
  always_call INTEGER NOT NULL DEFAULT 0,   -- call for every approval instead of messaging first
  inbox_id TEXT,                    -- AgentMail inbox for this user
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  rules_json TEXT NOT NULL DEFAULT '{}' -- spending limit, what never to do... (core/rules.ts)
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  policy_json TEXT NOT NULL DEFAULT '{}',   -- {max_amount_cents, allowed_actions[], allowed_recipients[]}
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  first_request_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL UNIQUE,    -- HMAC-SHA256(pepper, key); the key itself is shown once
  prefix TEXT NOT NULL,             -- first chars for display, e.g. pah_live_ab12
  scopes TEXT NOT NULL DEFAULT 'approvals:write tasks:write',
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_id TEXT REFERENCES agents(id),
  source TEXT NOT NULL CHECK (source IN ('voice','sms','whatsapp','email','api','mcp','dashboard','goal')),
  prompt TEXT NOT NULL,
  deliver TEXT NOT NULL DEFAULT 'sms' CHECK (deliver IN ('call','sms','email')),
  status TEXT NOT NULL DEFAULT 'queued',
  result_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  urgent INTEGER NOT NULL DEFAULT 0, -- the user said it can't wait, so Agent-O-Phone may call
  state_json TEXT -- where the work paused, so it carries on after a yes, an answer or a sign-in (agent/state.ts)
);

CREATE TABLE IF NOT EXISTS task_events (   -- progress notes streamed to the dashboard
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,               -- note | tool | error | result
  message TEXT NOT NULL,
  data_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id),
  agent_id TEXT REFERENCES agents(id),
  parent_id TEXT REFERENCES approvals(id),  -- set when an edit supersedes an earlier version
  summary TEXT NOT NULL,
  action_json TEXT NOT NULL,
  action_hash TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('low','medium','high')),
  risk_reasons_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  options_json TEXT NOT NULL DEFAULT '["approve","edit","cancel"]',
  context_urls_json TEXT NOT NULL DEFAULT '[]',
  confirmed_via_json TEXT NOT NULL DEFAULT '[]',
  edited_action_json TEXT,
  receipt TEXT,
  execution_json TEXT,
  callback_url TEXT,
  idempotency_key TEXT,
  sms_code_hash TEXT,
  sms_code_expires_at TEXT,
  sms_code_attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (agent_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS approvals_status ON approvals(status, expires_at);

CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  call_sid TEXT UNIQUE,
  approval_id TEXT REFERENCES approvals(id),
  task_id TEXT REFERENCES tasks(id),
  purpose TEXT NOT NULL,            -- intake | approval | test | report
  status TEXT NOT NULL DEFAULT 'initiated',
  answered_by TEXT,
  outcome TEXT,
  duration_s INTEGER,
  attempt INTEGER NOT NULL DEFAULT 1,
  transcript_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  task_id TEXT REFERENCES tasks(id),
  approval_id TEXT REFERENCES approvals(id),
  channel TEXT NOT NULL CHECK (channel IN ('sms','email')),
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  provider_message_id TEXT,
  provider_thread_id TEXT,
  counterparty TEXT,
  subject TEXT,
  body TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS jobs (    -- durable job queue; survives restarts
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  run_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  locked_until TEXT,
  last_error TEXT,
  done_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_id TEXT                      -- whose work it is, so one busy person can't hold up the others
);
CREATE INDEX IF NOT EXISTS jobs_ready ON jobs(done_at, run_at);

CREATE TABLE IF NOT EXISTS audit_log (   -- append-only (enforced by triggers)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  approval_id TEXT,
  action_hash TEXT,
  event TEXT NOT NULL,              -- approval.created | approval.decided | action.executed | key.revoked ...
  actor TEXT NOT NULL,              -- user | agent:<id> | system
  channel TEXT,                     -- voice | sms | dtmf | dashboard | api
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

CREATE TABLE IF NOT EXISTS asks (   -- one message listing what needs a yes; a reply decides exactly these versions
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  items_json TEXT NOT NULL,         -- [{id, hash}] in the order they were numbered
  replaced INTEGER NOT NULL DEFAULT 0, -- 1 when it took the place of a list that was still open
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS outbox ( -- results waiting to go out together in one message
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS held_messages ( -- WhatsApp messages waiting for the user to write first (notify/whatsapp.ts)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS chat (    -- the last things said, so a follow-up makes sense (core/chat.ts); a few days, no codes or links
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  text TEXT NOT NULL,
  channel TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS chat_user ON chat(user_id, id);

CREATE TABLE IF NOT EXISTS files (   -- the user's own files, to attach to emails and forms (files/store.ts)
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',     -- what it says, for the worker to read
  bytes BLOB NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('whatsapp','dashboard','googledrive')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, sha256)
);

CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS connect_links (   -- one-use sign-in links sent to the user's phone
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  toolkit TEXT NOT NULL,
  task_id TEXT,
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','opened','connected','expired')),
  expires_at TEXT NOT NULL,
  connected_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS connect_links_user ON connect_links(user_id, toolkit, status);

CREATE TABLE IF NOT EXISTS goals (       -- jobs that run later, repeat, or react to something; each run is a task
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  request TEXT NOT NULL,                 -- the user's own words
  plan_json TEXT NOT NULL,               -- the agent's plan: cadence, what it needs, apps, what each run does, limits
  answers_json TEXT NOT NULL DEFAULT '{}',
  memory_json TEXT NOT NULL DEFAULT '[]', -- short notes of what was already done, so runs don't repeat
  status TEXT NOT NULL DEFAULT 'setting_up' CHECK (status IN ('setting_up','running','paused','stopped','done')),
  last_asked TEXT,                       -- what setup last asked for, so the user isn't asked twice
  next_run_at TEXT,
  last_run_at TEXT,
  runs INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS goal_links (  -- tasks (runs) and approvals made for a goal
  goal_id TEXT NOT NULL REFERENCES goals(id),
  kind TEXT NOT NULL CHECK (kind IN ('run','approval')),
  ref_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (kind, ref_id)
);
CREATE INDEX IF NOT EXISTS goal_links_goal ON goal_links(goal_id, kind);
CREATE TABLE IF NOT EXISTS goal_watches ( -- pages and searches a running goal keeps an eye on (context.dev monitors)
  monitor_id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id),
  label TEXT NOT NULL,
  seen_until TEXT NOT NULL,              -- changes up to here were already collected
  changes_json TEXT NOT NULL DEFAULT '[]' -- collected but not yet given to a run
);
CREATE INDEX IF NOT EXISTS goal_watches_goal ON goal_watches(goal_id);

CREATE TABLE IF NOT EXISTS records (     -- what Agent-O-Phone knows: items at home, bills, people, dates... (memory/index.ts)
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  key TEXT NOT NULL,                     -- the name in lower case, so "Milk" and "milk" are one thing
  amount_cents INTEGER,
  currency TEXT,
  due_on TEXT,                           -- YYYY-MM-DD: when it's due, renews, expires or happens
  repeats TEXT CHECK (repeats IN ('week','month','quarter','year')),
  on_list INTEGER NOT NULL DEFAULT 0,    -- on the shopping list
  details_json TEXT NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT 'you',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','done')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, kind, key)
);
CREATE TABLE IF NOT EXISTS record_events ( -- what happened to it: bought, paid, ran out, arrived
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  what TEXT NOT NULL,
  on_day TEXT NOT NULL,                  -- YYYY-MM-DD in the user's time zone
  amount_cents INTEGER,
  currency TEXT,
  qty REAL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS record_events_record ON record_events(record_id, on_day);

CREATE TABLE IF NOT EXISTS recipes (     -- how a kind of job was done before, learned from one that worked (recipes/index.ts)
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  use_for TEXT NOT NULL,
  steps TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS gaps (        -- what Agent-O-Phone couldn't do, so we know which ability to add next
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id TEXT,
  missing TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);


-- One phone number is one account, however many people use Agent-O-Phone's number.
CREATE UNIQUE INDEX IF NOT EXISTS users_phone ON users(phone) WHERE phone_verified_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS sessions (    -- signed in to the dashboard (core/session.ts)
  token_hash TEXT PRIMARY KEY,           -- SHA-256; the token itself is only in the browser's cookie
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS push_devices ( -- where someone turned notifications on (notify/push.ts)
  endpoint TEXT PRIMARY KEY,             -- the browser's own address at its push service
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,                  -- what is sent is locked with these, so only that browser can read it
  auth TEXT NOT NULL,
  session_hash TEXT,                     -- works only while that browser is signed in
  seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS subscriptions ( -- who pays for Agent-O-Phone Pro, as Paddle last told us (billing/index.ts)
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL,
  status TEXT NOT NULL,                  -- trialing | active | past_due | paused | canceled
  renews_at TEXT,                        -- the next payment, or the end of the trial
  ends_at TEXT,                          -- set once they have cancelled: Pro lasts until then
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS signups (     -- someone new who wrote or called, until their account exists (signup/index.ts)
  phone TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','sms','voice')),
  step TEXT NOT NULL CHECK (step IN ('name','agree','city','verify','blocked')),
  name TEXT,
  timezone TEXT,
  language TEXT NOT NULL DEFAULT 'en',
  request TEXT,                          -- what they asked for first, done once they have an account
  agreed_at TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  call_id TEXT,                          -- the call this sign-up is on
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
