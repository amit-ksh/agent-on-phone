import type { DatabaseSync } from 'node:sqlite';

/**
 * Everyone's data is in the same tables, so the database itself checks who owns what. The code always looks things up
 * by user; if a mistake ever joined one person's row to another's, the write fails here instead of leaking.
 */
const LINKS: Record<string, Record<string, string>> = {
  tasks: { agent_id: 'agents' },
  approvals: { task_id: 'tasks', agent_id: 'agents', parent_id: 'approvals' },
  calls: { task_id: 'tasks', approval_id: 'approvals' },
  messages: { task_id: 'tasks', approval_id: 'approvals' },
  record_events: { record_id: 'records' },
  connect_links: { task_id: 'tasks' },
  gaps: { task_id: 'tasks' },
};
/** Every table whose rows belong to one user. Deleting an account empties exactly these (core/account.ts). */
export const OWNED = ['agents', 'tasks', 'approvals', 'calls', 'messages', 'asks', 'outbox', 'held_messages', 'files', 'connect_links', 'goals', 'records', 'record_events', 'recipes', 'gaps', 'sessions', 'chat', 'subscriptions', 'push_devices'];

const STOP = "BEGIN SELECT RAISE(ABORT, 'belongs to another user'); END";

/** Triggers name other tables, so they have to be away while a migration rebuilds one. */
export function dropOwnership(db: DatabaseSync) {
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'own\\_%' ESCAPE '\\'").all() as { name: string }[]) db.exec(`DROP TRIGGER ${name}`);
}

export function addOwnership(db: DatabaseSync) {
  for (const [table, links] of Object.entries(LINKS)) {
    const wrong = Object.entries(links).map(([column, to]) => `(NEW.${column} IS NOT NULL AND (SELECT user_id FROM ${to} WHERE id = NEW.${column}) IS NOT NEW.user_id)`).join(' OR ');
    db.exec(`CREATE TRIGGER own_${table}_new BEFORE INSERT ON ${table} WHEN ${wrong} ${STOP}`);
    db.exec(`CREATE TRIGGER own_${table}_link BEFORE UPDATE OF ${Object.keys(links).join(', ')} ON ${table} WHEN ${wrong} ${STOP}`);
  }
  // Nothing ever changes hands. A sign-up call has no owner until the account exists.
  for (const table of OWNED) db.exec(`CREATE TRIGGER own_${table}_keep BEFORE UPDATE OF user_id ON ${table} WHEN OLD.user_id IS NOT NULL AND NEW.user_id IS NOT OLD.user_id ${STOP}`);
  db.exec(`CREATE TRIGGER own_goal_links_new BEFORE INSERT ON goal_links WHEN (SELECT user_id FROM goals WHERE id = NEW.goal_id) IS NOT
    (CASE NEW.kind WHEN 'run' THEN (SELECT user_id FROM tasks WHERE id = NEW.ref_id) ELSE (SELECT user_id FROM approvals WHERE id = NEW.ref_id) END) ${STOP}`);
}
