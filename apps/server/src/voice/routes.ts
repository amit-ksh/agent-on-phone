import type { FastifyInstance, FastifyRequest } from 'fastify';
import { effectiveAction, getApproval } from '../approvals/engine.ts';
import { userByPhone, getUser } from '../core/users.ts';
import { enqueue } from '../jobs/queue.ts';
import { getCall, getCallBySid, issueRelayPass, recordCall, updateCall, type CallRow } from './calls.ts';
import { callTopic, greeting } from './speech.ts';
import { conversationRelayTwiml, sayTwiml, validTwilioSignature } from './twilio.ts';
import { messageFailed, messageUser } from '../notify/index.ts';
import { handleUserMessage, MAX_FILES, readTwilioMedia } from '../goals/inbound.ts';
import { afterMissedCall, heardOnWhatsApp, waitingApprovals } from '../orchestrator/index.ts';
import type { InboundFile } from '../agent/files.ts';

type TwilioReq = FastifyRequest<{ Body: Record<string, string>; Querystring: Record<string, string> }>;

function verified(req: TwilioReq) {
  return validTwilioSignature(req.headers['x-twilio-signature'] as string | undefined, req.url, req.body ?? {});
}

/** An unanswered call becomes a message; kerr doesn't keep ringing. */
function missed(call: CallRow) {
  if (!call.user_id || call.direction !== 'outbound') return;
  if (call.purpose === 'approval' || call.purpose === 'review') afterMissedCall(call.user_id, call.approval_id);
  if (call.purpose === 'report' && call.task_id) enqueue('report.message', { taskId: call.task_id });
}

const topicOf = (approvalId: string | null) => {
  const a = approvalId ? getApproval(approvalId) : undefined;
  return a ? callTopic(effectiveAction(a)) : 'your request';
};

export async function voiceRoutes(app: FastifyInstance) {
  const xml = (reply: any, body: string) => reply.type('text/xml').send(body);

  /** Inbound call to the assistant number. Known numbers can give a task; nobody can approve on an inbound call. */
  app.post('/voice/inbound', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const user = userByPhone((req.body.From ?? '').replace(/^whatsapp:/, ''));
    if (!user) return xml(reply, sayTwiml(greeting.stranger));
    const callId = recordCall({ direction: 'inbound', purpose: 'intake', userId: user.id, callSid: req.body.CallSid });
    return xml(reply, conversationRelayTwiml({ greeting: greeting.intake(user.name, user.assistant_name), assistant: user.assistant_name, params: { pass: issueRelayPass(callId) } }));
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
      missed(call);
      return xml(reply, sayTwiml(greeting.voicemail));
    }
    const { name, assistant_name: as } = getUser(call.user_id!)!;
    const g = call.purpose === 'review' ? greeting.review(name, as, waitingApprovals(call.user_id ?? '').length)
      : call.purpose === 'test' ? greeting.test(name, as)
      : call.purpose === 'intake' ? greeting.intake(name, as)
      : call.purpose === 'report' ? greeting.report(name, as, 'your task')
      : greeting.approval(name, as, topicOf(call.approval_id));
    return xml(reply, conversationRelayTwiml({ greeting: g, assistant: as, params: { pass: issueRelayPass(call.id) } }));
  });

  app.post('/voice/status', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const call = getCall(req.query.call ?? '') ?? getCallBySid(req.body.CallSid ?? '');
    if (call) {
      const status = req.body.CallStatus ?? 'unknown';
      updateCall(call.id, { status, ...(req.body.CallDuration ? { duration_s: Number(req.body.CallDuration) } : {}) });
      if (['no-answer', 'busy', 'failed', 'canceled'].includes(status)) missed(call);
    }
    return reply.code(204).send();
  });

  app.post('/voice/connect-action', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    return xml(reply, '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
  });

  /** Delivery reports for messages kerr sent. Twilio accepts a message first and may only fail it a moment later. */
  app.post('/sms/status', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    if (['failed', 'undelivered'].includes(req.body.MessageStatus ?? '')) await messageFailed(req.query.user ?? '', req.body.MessageSid ?? '');
    return reply.code(204).send();
  });

  /** Inbound WhatsApp or SMS: commands, answers and tasks. Only WhatsApp can answer an approval; an SMS sender can be faked. */
  app.post('/sms/inbound', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const from = req.body.From ?? '';
    const user = userByPhone(from.replace(/^whatsapp:/, ''));
    if (user) {
      if (from.startsWith('whatsapp:')) heardOnWhatsApp(user.id);
      const files: InboundFile[] = [];
      for (let i = 0; i < Math.min(Number(req.body.NumMedia ?? 0), MAX_FILES); i++) {
        const f = await readTwilioMedia(req.body[`MediaUrl${i}`] ?? '', req.body[`MediaContentType${i}`] ?? '', `attachment ${i + 1}`).catch(() => null);
        if (f?.text) files.push(f);
      }
      const answer = await handleUserMessage(user.id, (req.body.Body ?? '').trim(), files, from.startsWith('whatsapp:') ? 'whatsapp' : 'sms');
      if (answer) await messageUser(user.id, answer).catch(() => {});
    }
    return xml(reply, '<?xml version="1.0" encoding="UTF-8"?><Response/>');
  });
}
