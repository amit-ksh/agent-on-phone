import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, isProd } from './config.ts';
import { ensureOwner } from './core/users.ts';
import { registerJobHandlers } from './jobs/handlers.ts';
import { startQueue, stopQueue } from './jobs/queue.ts';
import { voiceRoutes } from './voice/routes.ts';
import { handleRelaySocket } from './voice/relay.ts';
import { restRoutes } from './gateway/rest.ts';
import { mcpRoutes } from './gateway/mcp.ts';
import { dashboardRoutes } from './routes/dashboard.ts';
import { registerEmailJobs, webhookRoutes } from './routes/webhooks.ts';
import { connectRoutes, registerConnectJobs } from './integrations/connect.ts';
import { registerGoalJobs } from './goals/index.ts';
import { registerVoiceNoteJobs } from './goals/inbound.ts';
import { registerRecipeJobs } from './recipes/index.ts';
import { registerSignupJobs } from './signup/index.ts';
import { emailRoutes } from './core/email.ts';
import { billingRoutes, registerBillingJobs } from './billing/index.ts';
import { registerAccountJobs } from './core/account.ts';
import { harden, trustProxy } from './core/harden.ts';
import { legalRoutes } from './core/legal.ts';
import { preflight } from './core/preflight.ts';
import { db, one } from './db/index.ts';
import { recoverInterrupted } from './executors/index.ts';
import { backupsLate, registerHousekeeping } from './jobs/housekeeping.ts';
import { shoppingRoutes } from './stores/catalog.ts';

export async function buildApp() {
  const app = Fastify({ logger: { level: config.NODE_ENV === 'test' ? 'silent' : 'info' }, trustProxy, forceCloseConnections: true });
  await harden(app);
  await app.register(cors, { origin: [config.WEB_ORIGIN], credentials: true });
  await app.register(formbody);
  await app.register(websocket);

  app.get('/health', async () => ({ ok: true }));
  /** For whatever watches this server: the database answers, work isn't piling up, and backups are made. */
  app.get('/ready', async (_req, reply) => {
    const late = one<{ n: number }>('SELECT COUNT(*) n FROM jobs WHERE done_at IS NULL AND attempts = 0 AND run_at < ?', new Date(Date.now() - 5 * 60_000).toISOString())!.n;
    const ok = late <= 20 && !backupsLate();
    return reply.code(ok ? 200 : 503).send({ ok, late_jobs: late, backups: backupsLate() ? 'late' : 'ok' });
  });
  app.register(async (ws) => ws.get('/relay', { websocket: true }, (socket) => handleRelaySocket(socket)));
  await app.register(voiceRoutes);
  await app.register(restRoutes);
  await app.register(mcpRoutes);
  await app.register(dashboardRoutes);
  await app.register(webhookRoutes);
  await app.register(connectRoutes);
  await app.register(emailRoutes);
  await app.register(billingRoutes);
  await app.register(legalRoutes);
  await app.register(shoppingRoutes);

  // In production the built dashboard is served from the same origin.
  const web = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(web)) {
    await app.register(fastifyStatic, { root: web, wildcard: false, cacheControl: false,
      // Files under assets/ carry a hash of their contents in their name; everything else can change with a release.
      setHeaders: (reply, path) => { void reply.header('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache'); } });
    // Three pages: landing (/), dashboard (/app/*), design system (/design-system).
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0]!;
      if (req.method !== 'GET' || path.startsWith('/v1') || path.startsWith('/api') || path.startsWith('/assets/')) return reply.code(404).send({ error: 'not found' });
      if (path === '/app' || path.startsWith('/app/')) return reply.sendFile('app.html');
      if (path === '/design-system') return reply.sendFile('design-system.html');
      return reply.code(404).sendFile('index.html');
    });
  }
  return app;
}

if (process.env.NODE_ENV !== 'test') {
  const { stop, warn } = preflight(config);
  if (isProd) {
    for (const w of warn) console.warn(`[setup] ${w}`);
    for (const s of stop) console.error(`[setup] MUST FIX: ${s}`);
    if (stop.length) process.exit(1);
  }
  const owner = ensureOwner();
  registerJobHandlers();
  registerConnectJobs();
  registerGoalJobs(); registerVoiceNoteJobs(); registerRecipeJobs(); registerSignupJobs(); registerBillingJobs();
  registerEmailJobs(); registerAccountJobs(); registerHousekeeping();
  await recoverInterrupted();
  startQueue();
  const app = await buildApp();
  await app.listen({ port: config.PORT, host: '0.0.0.0' });
  app.log.info(`Agent-O-Phone on :${config.PORT}  public=${config.PUBLIC_BASE_URL ?? '(none: run pnpm tunnel)'}  owner phone=${owner.phone ? 'set' : 'NOT SET (OWNER_PHONE_NUMBER)'}`);

  /** A new release or a restart: finish what is being done, then go. Work that takes longer is picked up again after. */
  let leaving = false;
  const leave = async (why: string, code = 0) => {
    if (leaving) return;
    leaving = true;
    app.log.info(`${why}: finishing up`);
    setTimeout(() => process.exit(code || 1), 28_000).unref(); // hosts usually wait 30 seconds before they force it
    const left = await stopQueue(20_000);
    if (left) app.log.warn(`${left} jobs will go on after the restart`);
    await app.close().catch(() => {});
    db.close();
    process.exit(code);
  };
  process.on('SIGTERM', () => void leave('SIGTERM'));
  process.on('SIGINT', () => void leave('SIGINT'));
  // One forgotten promise must not end everyone's calls; a broken process should end, and be started again.
  process.on('unhandledRejection', (e) => console.error('[unhandled]', e));
  process.on('uncaughtException', (e) => { console.error('[crash]', e); void leave('crash', 1); });
}
