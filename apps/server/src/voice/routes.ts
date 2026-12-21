import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createTask } from '../agent/tasks.ts';
import { getApproval } from '../approvals/engine.ts';
import { userByPhone, getUser } from '../core/users.ts';
import { enqueue } from '../jobs/queue.ts';
import { getCall, getCallBySid, recordCall, updateCall } from './calls.ts';
import { greeting } from './speech.ts';
import { conversationRelayTwiml, sayTwiml, validTwilioSignature } from './twilio.ts';
import { messageUser } from '../notify/index.ts';

type TwilioReq = FastifyRequest<{ Body: Record<string, string>; Querystring: Record<string, string> }>;

function verified(req: TwilioReq) {
  return validTwilioSignature(req.headers['x-twilio-signature'] as string | undefined, req.url, req.body ?? {});
}

const topicOf = (approvalId: string | null) => {
  const a = approvalId ? getApproval(approvalId) : undefined;
  return a ? a.summary.split(/[.!?]/)[0]!.slice(0, 80).toLowerCase() : 'your request';
};

export async function voiceRoutes(app: FastifyInstance) {
  const xml = (reply: any, body: string) => reply.type('text/xml').send(body);

  /** Inbound call to the assistant number. Known numbers can give a task; nobody can approve on an inbound call. */
  app.post('/voice/inbound', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const user = userByPhone((req.body.From ?? '').replace(/^whatsapp:/, ''));
    if (!user) return xml(reply, sayTwiml(greeting.stranger));
    const callId = recordCall({ direction: 'inbound', purpose: 'intake', userId: user.id, callSid: req.body.CallSid });
    return xml(reply, conversationRelayTwiml({ greeting: greeting.intake(user.name), params: { callId } }));
  });

  /** TwiML for calls we placed. Machines get a neutral message with no details (docs/06). */
  app.post('/voice/outbound', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const call = getCall(req.query.call ?? '');
    if (!call) return xml(reply, sayTwiml('Goodbye.'));
    const answeredBy = req.body.AnsweredBy ?? 'unknown';
    updateCall(call.id, { answered_by: answeredBy, status: 'answered' });
    if (answeredBy.startsWith('machine') || answeredBy === 'fax') {
      updateCall(call.id, { outcome: 'voicemail' });
      if (call.approval_id) enqueue('approval.retry', { approvalId: call.approval_id, attempt: call.attempt });
      return xml(reply, sayTwiml(greeting.voicemail));
    }
    const name = getUser(call.user_id!)?.name ?? 'there';
    const g = call.purpose === 'test' ? greeting.test(name)
      : call.purpose === 'intake' ? greeting.intake(name)
      : call.purpose === 'report' ? greeting.report(name, 'your task')
      : greeting.approval(name, topicOf(call.approval_id));
    return xml(reply, conversationRelayTwiml({ greeting: g, params: { callId: call.id } }));
  });

  app.post('/voice/status', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const call = getCall(req.query.call ?? '') ?? getCallBySid(req.body.CallSid ?? '');
    if (call) {
      const status = req.body.CallStatus ?? 'unknown';
      updateCall(call.id, { status, ...(req.body.CallDuration ? { duration_s: Number(req.body.CallDuration) } : {}) });
      if (['no-answer', 'busy', 'failed'].includes(status) && call.approval_id) enqueue('approval.retry', { approvalId: call.approval_id, attempt: call.attempt });
    }
    return reply.code(204).send();
  });

  app.post('/voice/connect-action', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    return xml(reply, '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
  });

  /** Inbound WhatsApp or SMS: tasks only, never approvals (sender can be spoofed). */
  app.post('/sms/inbound', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const user = userByPhone((req.body.From ?? '').replace(/^whatsapp:/, ''));
    const body = (req.body.Body ?? '').trim();
    if (user && body) {
      createTask({ userId: user.id, prompt: body, source: 'sms', deliver: 'call' });
      await messageUser(user.id, "Got it, I'm on it. I'll call you when it's ready or if I need a decision.").catch(() => {});
    }
    return xml(reply, '<?xml version="1.0" encoding="UTF-8"?><Response/>');
  });
}
