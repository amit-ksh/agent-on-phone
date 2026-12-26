import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.ts';
import { ensureOwner } from './core/users.ts';
import { registerJobHandlers } from './jobs/handlers.ts';
import { startQueue } from './jobs/queue.ts';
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

export async function buildApp() {
  const app = Fastify({ logger: { level: config.NODE_ENV === 'test' ? 'silent' : 'info' }, trustProxy: true });
  await app.register(cors, { origin: [config.WEB_ORIGIN], credentials: true });
  await app.register(formbody);
  await app.register(websocket);

  app.get('/health', async () => ({ ok: true, public_url: config.PUBLIC_BASE_URL ?? null }));
  app.register(async (ws) => ws.get('/relay', { websocket: true }, (socket) => handleRelaySocket(socket)));
  await app.register(voiceRoutes);
  await app.register(restRoutes);
  await app.register(mcpRoutes);
  await app.register(dashboardRoutes);
  await app.register(webhookRoutes);
  await app.register(connectRoutes);
  await app.register(emailRoutes);
  await app.register(billingRoutes);

  // In production the built dashboard is served from the same origin.
  const web = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(web)) {
    await app.register(fastifyStatic, { root: web, wildcard: false });
    // Three pages: landing (/), dashboard (/app/*), design system (/design-system).
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0]!;
      if (req.method !== 'GET' || path.startsWith('/v1') || path.startsWith('/api')) return reply.code(404).send({ error: 'not found' });
      if (path === '/app' || path.startsWith('/app/')) return reply.sendFile('app.html');
      if (path === '/design-system') return reply.sendFile('design-system.html');
      return reply.sendFile('index.html');
    });
  }
  return app;
}

if (process.env.NODE_ENV !== 'test') {
  const owner = ensureOwner();
  registerJobHandlers();
  registerConnectJobs();
  registerGoalJobs(); registerVoiceNoteJobs(); registerRecipeJobs(); registerSignupJobs(); registerBillingJobs();
  registerEmailJobs();
  startQueue();
  const app = await buildApp();
  await app.listen({ port: config.PORT, host: '0.0.0.0' });
  app.log.info(`kerr on :${config.PORT}  public=${config.PUBLIC_BASE_URL ?? '(none: run pnpm tunnel)'}  owner phone=${owner.phone ? 'set' : 'NOT SET (OWNER_PHONE_NUMBER)'}`);
}
