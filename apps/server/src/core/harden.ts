import type { FastifyInstance, FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { config, isProd } from '../config.ts';
import { messageTwiml, sayTwiml } from '../voice/twilio.ts';
import { authenticateKey } from './apikeys.ts';
import { whoIs } from './session.ts';

/** What a page may load. Everything is our own, except app logos and Paddle's payment window. */
export const csp = (nonce?: string) => [
  "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'", "form-action 'self'",
  `script-src 'self' https://cdn.paddle.com${nonce ? ` 'nonce-${nonce}'` : ''}`, "style-src 'self' 'unsafe-inline' https://cdn.paddle.com",
  "img-src 'self' data: https://logos.composio.dev https://*.paddle.com", "font-src 'self' data:", "connect-src 'self' https://*.paddle.com", 'frame-src https://*.paddle.com',
].join('; ');

/** Signed by the sender or only static files; Twilio's requests all come from the same few addresses. */
const NOT_COUNTED = /^\/(voice|sms|webhooks|relay|health|ready|assets)(\/|\?|$)/;
const PER_MINUTE = { agent: 120, user: 600, anyone: 120 };

/** Counts by agent key or signed-in person when it's a real one, so people behind one address don't share a limit. */
const known = new WeakMap<FastifyRequest, Who>();
interface Who { key: string; max: number }
const whoFor = (req: FastifyRequest): Who => { let w = known.get(req); if (!w) known.set(req, w = find(req)); return w; };
function find(req: FastifyRequest): Who {
  const agent = req.headers.authorization ? authenticateKey(req.headers.authorization) : null;
  if (agent) return { key: `agent:${agent.agentId}`, max: PER_MINUTE.agent };
  const user = req.url.startsWith('/api/') ? whoIs(req) : undefined;
  return user ? { key: `user:${user}`, max: PER_MINUTE.user } : { key: `ip:${req.ip}`, max: PER_MINUTE.anyone };
}

const SORRY = 'Something went wrong on our side. Please try again in a minute.';

/** Security headers, request limits and errors that never show how the server works inside. */
export async function harden(app: FastifyInstance) {
  app.addHook('onSend', async (req, reply, payload) => {
    const set = (name: string, value: string) => { if (!reply.hasHeader(name)) void reply.header(name, value); };
    set('x-content-type-options', 'nosniff');
    set('x-frame-options', 'DENY');
    set('referrer-policy', 'strict-origin-when-cross-origin');
    set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (isProd) set('strict-transport-security', 'max-age=31536000; includeSubDomains');
    if (String(reply.getHeader('content-type') ?? '').includes('text/html')) set('content-security-policy', csp());
    // Personal answers must not stay in a shared computer's cache.
    if (/^\/(api|v1|mcp)(\/|\?|$)/.test(req.url)) set('cache-control', 'no-store');
    return payload;
  });

  app.setErrorHandler((e: Error & { statusCode?: number; code?: string }, req, reply) => {
    const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
    if (status === 500) console.error(`[http] ${req.method} ${req.url.split('?')[0]} failed:`, e.stack ?? e.message);
    // Someone on the phone or in a chat hears a sentence, not Twilio's "application error" or nothing at all.
    if (status === 500 && req.url.startsWith('/voice/') && !/status/.test(req.url)) return reply.code(200).type('text/xml').send(sayTwiml('Sorry, something went wrong on my side. Please call again in a minute.'));
    if (status === 500 && req.url.startsWith('/sms/inbound')) return reply.code(200).type('text/xml').send(messageTwiml('Sorry, something went wrong on my side. Please send that again in a minute.'));
    const message = status === 500 ? SORRY : e.message, code = status === 500 ? 'internal' : status === 429 ? 'too_many_requests' : 'invalid_request';
    return reply.code(status).send(req.url.startsWith('/v1') ? { error: { code, message } } : { error: message, code });
  });

  await app.register(rateLimit, {
    global: true, timeWindow: 60_000, max: (req) => whoFor(req).max, keyGenerator: (req) => whoFor(req).key, allowList: (req) => NOT_COUNTED.test(req.url),
    errorResponseBuilder: () => Object.assign(new Error('Too many requests at once. Wait a minute and try again.'), { statusCode: 429 }),
  });
}

/** How many proxies stand in front; their word is taken for who is calling and whether it was https. */
export const trustProxy = (_address: string, hop: number) => hop < config.TRUST_PROXY;
