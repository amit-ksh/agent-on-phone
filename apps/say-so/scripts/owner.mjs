// The owner of Agent-O-Phone on this computer, as settings for Say-So: the number they proved, never one that was only
// typed somewhere. Used by deploy.sh, which passes it on without showing it.
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const file = process.env.AOP_DATABASE ?? fileURLToPath(new URL('../../server/data/pah.db', import.meta.url));
const u = new DatabaseSync(file, { readOnly: true }).prepare('SELECT name, phone, email FROM users WHERE phone IS NOT NULL AND phone_verified_at IS NOT NULL ORDER BY created_at LIMIT 1').get();
if (!u) { console.error('Agent-O-Phone on this computer has no owner with a proven number'); process.exit(1); }
const one = (s) => String(s ?? '').replace(/[^\p{L}\p{M}\d @.+_-]/gu, '').trim();
console.log(`OWNER_PHONE=${one(u.phone)}\nOWNER_NAME=${one(u.name === 'there' ? '' : u.name).split(' ')[0]}\nOWNER_EMAIL=${one(u.email)}`);
