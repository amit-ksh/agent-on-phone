/**
 * Gets a copy of the database back from the storage in BACKUP_S3_URL and checks it. It never touches the database in
 * use: it writes a new file and says how to put it in place.
 *   pnpm --filter @pah/server backup:restore            the newest copy
 *   pnpm --filter @pah/server backup:restore monday     that day's copy
 */
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../src/config.ts';
import { fetchOffsite, listOffsite, offsiteOn, unlockCopy } from '../src/jobs/offsite.ts';

if (!offsiteOn()) { console.error('Set BACKUP_S3_URL, BACKUP_S3_KEY, BACKUP_S3_SECRET and BACKUP_PASSWORD first.'); process.exit(1); }
const day = process.argv[2]?.toLowerCase();
const copies = await listOffsite();
for (const c of copies) console.log(`  ${c.name}  ${c.at.toISOString()}`);
const pick = day ? copies.find((c) => c.name === `agent-o-phone-${day}.db.gz.enc`) : copies[0];
if (!pick) { console.error(day ? `No copy from ${day}.` : 'There are no copies yet.'); process.exit(1); }

const to = `agent-o-phone-restored-${pick.at.toISOString().slice(0, 10)}.db`, sealed = `${to}.enc`;
try {
  await fetchOffsite(pick.name, sealed);
  await unlockCopy(sealed, to, config.BACKUP_PASSWORD!);
} catch (e) { console.error((e as Error).message); process.exit(1); } finally { rmSync(sealed, { force: true }); }
const db = new DatabaseSync(to, { readOnly: true });
const ok = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check;
const { n } = db.prepare('SELECT COUNT(*) n FROM users').get() as { n: number };
db.close();
console.log(`\n${pick.name} is now ${to}: ${ok === 'ok' ? 'undamaged' : `DAMAGED (${ok})`}, ${n} people.`);
console.log(`To use it: stop the server, put this file in place of the database (${config.DATABASE_URL}), delete the -wal and -shm files next to it, and start.`);
