import { DEFAULT_ASSISTANT_NAME } from '@pah/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { effectiveAction, getApproval } from '../approvals/engine.ts';
import { callCode, callLanguage, localize } from '../core/language.ts';
import { userByPhone, getUser, type User } from '../core/users.ts';
import { run } from '../db/index.ts';
import { enqueue } from '../jobs/queue.ts';
import { appendTranscript, getCall, getCallBySid, issueRelayPass, recordCall, triedToReach, updateCall, type CallRow } from './calls.ts';
import { justChatting } from '../core/chat.ts';
import { demoLeft } from './demo.ts';
import { callTopic, greeting } from './speech.ts';
import { askKeyTwiml, conversationRelayTwiml, messageTwiml, sayTwiml, showTyping, validTwilioSignature } from './twilio.ts';
import { beginSignup, block, handleStranger, provenByCall, saveSignup, signupOf, signupOnCall } from '../signup/index.ts';
import { demoGreeting, signupGreeting } from './signup.ts';
import { messageFailed, messageUser } from '../notify/index.ts';
import { heardOnWhatsApp, isJustOpening, takeHeld, whatsAppOpen } from '../notify/whatsapp.ts';
import { businessGreeting, finishBusinessCall } from './business.ts';
import { checkInGreeting } from './checkin.ts';
import { finishCheckIn, returnCall } from '../goals/checkins.ts';
import { answerMessage, MAX_FILES, readTwilioMedia } from '../goals/inbound.ts';
import { afterMissedCall, showAgain, waitingApprovals } from '../orchestrator/index.ts';
import type { InboundFile } from '../agent/files.ts';

type TwilioReq = FastifyRequest<{ Body: Record<string, string>; Querystring: Record<string, string> }>;

function verified(req: TwilioReq) {
  return validTwilioSignature(req.headers['x-twilio-signature'] as string | undefined, req.url, req.body ?? {});
}

/** An unanswered call becomes a message; Agent-O-Phone doesn't keep ringing. */
function missed(call: CallRow, why: string) {
  if (call.purpose === 'business') return void finishBusinessCall(call.id, why);
  if (call.purpose === 'check_in') return void finishCheckIn(call.id, why);
  if (!call.user_id || call.direction !== 'outbound') return;
  if (call.purpose === 'approval' || call.purpose === 'review') afterMissedCall(call.user_id, call.approval_id);
  if (call.purpose === 'report' && call.task_id) enqueue('report.message', { taskId: call.task_id });
}

const topicOf = (approvalId: string | null) => {
  const a = approvalId ? getApproval(approvalId) : undefined;
  return a ? callTopic(effectiveAction(a)) : 'your request';
};

/** The first line of a call we placed, in English. */
function greetingFor(call: CallRow): string {
  const { name, assistant_name: as } = getUser(call.user_id!)!;
  const action = call.purpose === 'business' && call.approval_id ? effectiveAction(getApproval(call.approval_id)!) : undefined;
  if (action?.type === 'phone_call') return businessGreeting(call.user_id!, action.payload.name);
  return call.purpose === 'review' ? greeting.review(name, as, waitingApprovals(call.user_id ?? '').length)
    : call.purpose === 'test' ? greeting.test(name, as)
    : call.purpose === 'intake' ? (justChatting(call.user_id!) ? greeting.carryOn : greeting.intake)(name, as)
    : call.purpose === 'report' ? greeting.report(name, as, 'your task')
    : greeting.approval(name, as, topicOf(call.approval_id));
}

/** Greets in the user's language; English if that would take too long. */
const inTheirs = (user: User, text: string) => localize(text, callLanguage(user), { spoken: true, timeoutMs: 4000 });

/** Someone without an account called: they can get one on this call (voice/signup.ts). */
async function strangerCalls(phone: string, callSid?: string): Promise<string> {
  if (signupOf(phone)?.step === 'blocked') return sayTwiml("Hi, it's Elio, the AI assistant from Agent-O-Phone. This number asked me not to contact it. If you've changed your mind, send me START on WhatsApp. Goodbye!");
  const back = returnCall(phone);
  if (back) return sayTwiml(await localize(back.text, callLanguage(back), { spoken: true, timeoutMs: 4000 }), callCode({ ...back, phone }));
  if (!beginSignup(phone, 'voice')) {
    // No account for this number, but anyone may hear what Agent-O-Phone does (voice/demo.ts).
    if (!demoLeft(phone)) return sayTwiml(greeting.stranger);
    const only = recordCall({ direction: 'inbound', purpose: 'signup', callSid });
    return conversationRelayTwiml({ greeting: demoGreeting, assistant: DEFAULT_ASSISTANT_NAME, code: callCode({ language: 'en', phone }), params: { pass: issueRelayPass(only) } });
  }
  const callId = recordCall({ direction: 'inbound', purpose: 'signup', callSid });
  saveSignup(phone, { call_id: callId });
  return conversationRelayTwiml({ greeting: signupGreeting, assistant: DEFAULT_ASSISTANT_NAME, code: callCode({ language: 'en', phone }), params: { pass: issueRelayPass(callId) } });
}

export async function voiceRoutes(app: FastifyInstance) {
  const xml = (reply: any, body: string) => reply.type('text/xml').send(body);

  /** Inbound call to the assistant number. Known numbers can give a task; nobody can approve on an inbound call. */
  app.post('/voice/inbound', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const user = userByPhone((req.body.From ?? '').replace(/^whatsapp:/, ''));
    if (!user) return xml(reply, await strangerCalls((req.body.From ?? '').replace(/^whatsapp:/, ''), req.body.CallSid));
    const callId = recordCall({ direction: 'inbound', purpose: 'intake', userId: user.id, callSid: req.body.CallSid });
    // The phone network itself vouches for the number (US and Canada), so it isn't a faked caller ID.
    const vouched = req.body.StirVerstat === 'TN-Validation-Passed-A';
    if (vouched) run('INSERT INTO kv (key, value) VALUES (?, ?)', `trusted-call:${callId}`, '1');
    const hello = (triedToReach(user.id) && waitingApprovals(user.id).length ? greeting.returned : vouched && justChatting(user.id) ? greeting.carryOn : greeting.intake)(user.name, user.assistant_name);
    appendTranscript(callId, 'assistant', hello);
    return xml(reply, conversationRelayTwiml({ greeting: await inTheirs(user, hello), assistant: user.assistant_name, code: callCode(user), params: { pass: issueRelayPass(callId) } }));
  });

  /** TwiML for calls we placed. Machines get a neutral message with no details (docs/06). */
  app.post('/voice/outbound', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const call = getCall(req.query.call ?? '');
    if (!call) return xml(reply, sayTwiml('Goodbye.'));
    const answeredBy = req.body.AnsweredBy ?? 'unknown';
    updateCall(call.id, { answered_by: answeredBy, status: 'answered' });
    if (answeredBy.startsWith('machine') || answeredBy === 'fax') {
      if (call.purpose !== 'check_in') updateCall(call.id, { outcome: 'voicemail' });
      missed(call, 'voicemail');
      return xml(reply, ['business', 'check_in'].includes(call.purpose) ? '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>' : sayTwiml(greeting.voicemail));
    }
    if (call.purpose === 'business') return xml(reply, conversationRelayTwiml({ greeting: greetingFor(call), assistant: DEFAULT_ASSISTANT_NAME, params: { pass: issueRelayPass(call.id) } }));
    if (call.purpose === 'check_in') {
      const hello = await checkInGreeting(call);
      return xml(reply, hello ? conversationRelayTwiml({ ...hello, assistant: DEFAULT_ASSISTANT_NAME, params: { pass: issueRelayPass(call.id) } }) : sayTwiml('Goodbye.'));
    }
    const user = getUser(call.user_id!)!, first = greetingFor(call);
    appendTranscript(call.id, 'assistant', first);
    return xml(reply, conversationRelayTwiml({ greeting: await inTheirs(user, first), assistant: user.assistant_name, code: callCode(user), params: { pass: issueRelayPass(call.id) } }));
  });

  /** The call that proves a new number belongs to the person who asked for an account. It says nothing they typed. */
  app.post('/voice/signup', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const call = getCall(req.query.call ?? '');
    if (!call || signupOnCall(call.id)?.step !== 'verify') return xml(reply, sayTwiml('Goodbye.'));
    updateCall(call.id, { status: 'answered' });
    return xml(reply, askKeyTwiml('Hi, it\'s Elio, the AI assistant from Agent-O-Phone. Someone just asked me to set up an account for this number. If that was you, press 1. If not, press 2, and I won\'t bother you again.', `/voice/signup/key?call=${call.id}`, 'Nothing was set up. Goodbye.'));
  });
  app.post('/voice/signup/key', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const call = getCall(req.query.call ?? '');
    const s = call && signupOnCall(call.id);
    if (!call || s?.step !== 'verify') return xml(reply, sayTwiml('Goodbye.'));
    if (req.body.Digits === '2') { block(s.phone, s.channel); updateCall(call.id, { outcome: 'signup_blocked' }); return xml(reply, sayTwiml("Okay. Nothing was set up, and I won't contact you again. Goodbye.")); }
    const done = req.body.Digits === '1' ? provenByCall(call.id) : undefined;
    if (!done) return xml(reply, sayTwiml('Nothing was set up. Goodbye.'));
    const { user, started } = done;
    const hello = `You're all set, ${user.name}.${started ? " I'm on what you asked." : ''} One tip: send me "hi" on WhatsApp at this same number, so I can message you there. ${started ? 'What else' : 'Now, what'} can I do for you?`;
    appendTranscript(call.id, 'assistant', hello);
    return xml(reply, conversationRelayTwiml({ greeting: await inTheirs(user, hello), assistant: user.assistant_name, code: callCode(user), params: { pass: issueRelayPass(call.id) } }));
  });

  app.post('/voice/status', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    const call = getCall(req.query.call ?? '') ?? getCallBySid(req.body.CallSid ?? '');
    if (call) {
      const status = req.body.CallStatus ?? 'unknown';
      updateCall(call.id, { status, ...(req.body.CallDuration ? { duration_s: Number(req.body.CallDuration) } : {}) });
      if (['no-answer', 'busy', 'failed', 'canceled'].includes(status)) missed(call, status);
      else if (status === 'completed' && call.purpose === 'check_in') setTimeout(() => void finishCheckIn(call.id), 3000).unref();
      else if (status === 'completed' && call.purpose === 'business') setTimeout(() => void finishBusinessCall(call.id), 3000).unref(); // normally the relay has already reported
    }
    return reply.code(204).send();
  });

  app.post('/voice/connect-action', async (req: TwilioReq, reply) => {
    if (!verified(req)) return reply.code(403).send('bad signature');
    // If a voice or language couldn't start, the call goes on in plain English instead of dropping. Once per call.
    const call = getCallBySid(req.body.CallSid ?? '');
    // Twilio reports the call as in progress as soon as it is picked up, so what counts is whether anyone has said anything.
    const over = ['completed', 'no-answer', 'busy', 'failed', 'canceled'];
    if (call?.user_id && req.body.SessionStatus === 'failed' && !over.includes(call.status) && !(JSON.parse(call.transcript_json) as { role: string }[]).some((l) => l.role === 'user')) {
      const first = run('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)', `call-retry:${call.id}`, req.body.ErrorCode ?? '').changes === 1;
      console.error(`[voice] relay failed (${req.body.ErrorCode ?? 'no code'})${first ? '; continuing in English' : ''}`);
      if (first) return xml(reply, conversationRelayTwiml({ plain: true, greeting: (call.purpose === 'check_in' && (await checkInGreeting(call, true))?.greeting) || greetingFor(call), assistant: getUser(call.user_id!)!.assistant_name, params: { pass: issueRelayPass(call.id) } }));
    }
    // The call ends here. Twilio's own report may come later or never, and until then Agent-O-Phone would think they are still talking and not ring.
    if (call && !over.includes(call.status)) updateCall(call.id, { status: 'completed' });
    return xml(reply, '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
  });

  /** Delivery reports for messages Agent-O-Phone sent. Twilio accepts a message first and may only fail it a moment later. */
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
      if (from.startsWith('whatsapp:')) {
        // They are back after a while: first what was kept for them. A bare "yes" answers the notice, not something unseen.
        const wasQuiet = !whatsAppOpen(user.id);
        heardOnWhatsApp(user.id);
        const held = takeHeld(user.id);
        if (held.length) await messageUser(user.id, held.join('\n\n').slice(0, 1500)).catch(() => {});
        if (wasQuiet && showAgain(user.id, req.body.Body ?? '')) return xml(reply, '<?xml version="1.0" encoding="UTF-8"?><Response/>');
        if (held.length && isJustOpening(req.body.Body ?? '')) return xml(reply, '<?xml version="1.0" encoding="UTF-8"?><Response/>');
      }
      // Voice messages take longer than Twilio waits, so they are handled in the background.
      const type = req.body.MediaContentType0 ?? '';
      if (from.startsWith('whatsapp:') && type.startsWith('audio/') && req.body.MediaUrl0) {
        enqueue('voice.note', { userId: user.id, url: req.body.MediaUrl0, type, caption: (req.body.Body ?? '').trim() }, { maxAttempts: 1 });
        return xml(reply, '<?xml version="1.0" encoding="UTF-8"?><Response/>');
      }
      const files: InboundFile[] = [];
      for (let i = 0; i < Math.min(Number(req.body.NumMedia ?? 0), MAX_FILES); i++) {
        const f = await readTwilioMedia(req.body[`MediaUrl${i}`] ?? '', req.body[`MediaContentType${i}`] ?? '', `attachment ${i + 1}`).catch(() => null);
        if (f) files.push(f);
      }
      const onWhatsApp = from.startsWith('whatsapp:');
      if (onWhatsApp) void showTyping(req.body.MessageSid);
      await answerMessage(onWhatsApp ? undefined : { by: 'sms' }, user.id, (req.body.Body ?? '').trim(), files, onWhatsApp ? 'whatsapp' : 'sms',
        { button: onWhatsApp ? req.body.ButtonPayload : undefined, forwarded: req.body.Forwarded === 'true' || req.body.FrequentlyForwarded === 'true' });
      return xml(reply, messageTwiml());
    }
    // Someone new. The reply goes back in the answer to Twilio, on the channel they used.
    const channel = from.startsWith('whatsapp:') ? 'whatsapp' as const : 'sms' as const;
    return xml(reply, messageTwiml(await handleStranger({ phone: from.replace(/^whatsapp:/, ''), text: req.body.Body ?? '', channel, profileName: channel === 'whatsapp' ? req.body.ProfileName : undefined })));
  });
}
