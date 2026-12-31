# 06 · Voice and call design

## ConversationRelay wiring
TwiML returned by `/voice/inbound` and `/voice/outbound` (`voice/twilio.ts`):
```xml
<Response>
  <Connect action="{PUBLIC_BASE_URL}/voice/connect-action">
    <ConversationRelay url="wss://{host}/relay" welcomeGreeting="Hi Sam, this is your AI assistant…"
        ttsProvider="ElevenLabs" dtmfDetection="true" interruptible="any"
        reportInputDuringAgentSpeech="speech" hints="approve,cancel,edit,not now">
      <Parameter name="callId" value="call_…"/>
    </ConversationRelay>
  </Connect>
</Response>
```
- The greeting is spoken by Twilio immediately (no LLM latency) and always says "AI assistant" first.
- `callId` links the WebSocket session to our `calls` row (purpose, approval, user).

WebSocket messages handled (`voice/relay.ts`):
| From Twilio | Our handling |
|---|---|
| `setup` | Load call by `customParameters.callId`; choose state from purpose; set approval → `calling` |
| `prompt` (`last: true`) | Append transcript; intake → LLM turn; approval → classify → state machine |
| `dtmf` | 1 approve · 2 edit · 3 cancel; 6 digits in `sms_code` state |
| `interrupt` | Twilio already stops TTS; we keep state (barge-in is free) |
| `error` | Log |

| To Twilio | Use |
|---|---|
| `text {token, last}` | Everything spoken |
| `end {handoffData}` | After the closing line (4.5 s delay so TTS finishes) |

## Approval call state machine
```mermaid
stateDiagram-v2
  [*] --> confirm_time: greeting "Is now okay for thirty seconds?"
  confirm_time --> decision: yes / any key except 3 → summary
  confirm_time --> [*]: not now / no / 3 → back to pending, asked by WhatsApp instead
  decision --> decision: details / question (answer from structured action)
  decision --> edit_collect: "edit" without instruction / 2
  decision --> decision: "edit: mention order 1234" → rewrite → new hash → new summary
  edit_collect --> decision: instruction → rewrite → new hash
  decision --> sms_code: approve (high tier) → SMS code sent
  decision --> talking: approve (medium) → decide(voice) → recap
  decision --> talking: cancel / 3
  sms_code --> talking: correct code → decide(voice+sms)
  talking --> [*]: nothing else / goodbye / silence
  sms_code --> sms_code: wrong (≤3) / expired → resend
  decision --> [*]: unclear ×3 → SMS fallback
```
- **Classification**: a regex fast path catches "approve", "cancel", "yes", "not now", "details" with zero latency; everything else goes to the fast LLM in JSON mode. The LLM output only picks a branch: it cannot approve on its own, because `approve` requires a clear intent and high risk also needs the code.
- **Hang-up mid-call**: socket close returns the approval to `pending` (never approved by default).
- **Edits**: the smart model rewrites the action JSON; it must keep the same `type` and pass strict schema validation, otherwise "Sorry, I couldn't apply that change."

## Talking (`voice/relay.ts`, `turns.ts`, `live.ts`)
Fast model, one JSON reply per turn. It starts with what kind of turn it is, then what to say, then the work: tasks (up to five at once), a question to look up, an app to connect, the plan, call me back, or done.
- **Speaking early**: small talk, answers Agent-O-Phone knows and things to do are spoken sentence by sentence while the reply is still being written. What was promised aloud is done even if they hang up or talk on. Anything about approvals, plans or apps waits for the whole reply.
- **When have they finished?** Twilio's turn detection listens for a finished sentence (`turnDetection`, at least 0.6 s of quiet, at most 3 s). If they still go on after a pause, the parts are joined and nothing is done with the half. "Remind me to…" gets 2 more seconds.
- **Quick answers**: the shopping list, dates, plans and what is waiting are answered at once. Anything else is looked up by the ordinary worker while they wait; after 40 seconds the answer is sent instead.
- **Privacy**: caller ID can be faked, so on calls the user places, answers go to their phone as a message, unless the network vouches for the number (`StirVerstat` A). "Call me back" makes Agent-O-Phone ring them.
- **Ending**: after a task, an answer or an approval Agent-O-Phone asks "Is there anything else?". Silence is asked about once, then Agent-O-Phone says goodbye.
- **Thinking again**: if they say something more after the goodbye, the call goes on.
- Inbound callers must match a verified phone; others are offered an account. Inbound calls can never approve.

## One conversation (`core/chat.ts`, `voice/live.ts`, `notify/index.ts`)
Calls, WhatsApp, texts and email are one talk, so nobody has to repeat themselves.
- **Chat, then call**: on a call that can be trusted Agent-O-Phone knows the last ten lines, its own open question, files sent today and what it is working on. If they were writing in the last half hour it says "I've got our messages here, so we can just carry on."
- **During a call**: what they type or send on WhatsApp is part of the talk ("I'll text you the address"), and results of what they asked for in the chat are said too. YES, NO, STOP and buttons work as always.
- **Hung up**: a finished request is done. Half a sentence is asked about in writing, and the reply completes it. A question they didn't answer is sent in writing.
- **Missed call**: if they ring back, Agent-O-Phone says what they can do about it and offers to call them. It never says what it is about, since a caller ID can be faked.
- **Email and texts**: the answer goes back where they wrote: a reply in the same email conversation, to the user's own address only, or a text. Requests for a yes, codes and sign-in links still go to their usual channel, and Agent-O-Phone tells them so where they wrote.

## "Show me what you can do" (`voice/demo.ts`)
Two minutes for anyone, also without an account: the caller plays Sam's mum on a check-in call, hears the message Sam gets, then plays Sam and approves, changes or cancels an email by voice or with 1, 2 and 3. It is all talk: nothing is sent and no approval is made. The steps and the yes are fixed rules. A new caller is offered an account afterwards; a yes said in the demo is never a yes to that.

## Languages and accents (`core/language.ts`)
A call uses the user's language with a native voice for it (Hindi `hi-IN`, Tamil `ta-IN`, ...). English follows the country of the user's number: Indian English for +91, British for +44. Lines are written in English and translated as they are spoken; `approve`, `edit` and `cancel` stay as they are and 1, 2 and 3 always work. If a voice can't start, the same call goes on in English.

## Calls to a business (`voice/business.ts`)
After a yes to the exact number, reason and shareable facts, Agent-O-Phone dials the business. It opens with "Hi there! I'm Elio, Sam's AI assistant. Is this Luigi's?", keeps to one or two sentences, can press menu keys, repeats the key details, and ends. Voicemail gets no message. The user gets one line back, such as "Luigi's booked your table for 2 on Friday at 7 pm."

## Regular calls to family (`goals/checkins.ts`, `voice/checkin.ts`)
"Call Mum every day at 9 and ask if she took her medicine" becomes a job that phones her. The user says yes once, on a call and with the code, to the person, number, times and words; that lasts 30 days at most, and Agent-O-Phone asks again three days before it ends.

1. **First call**: "Hello! I'm Elio, Arjun's AI assistant. Arjun asked me to give you a little call every day at 9:00 AM, to ask: ... Would you like that? Press 1 for yes, or 2 for no, and I won't call again." Nothing is asked before the 1.
2. **Every call after**: "Hello again! ... How are you today?", a little chat, then the approved questions, in her language and at her local time. She can say "stop calling me" or press 2 whenever she likes.
3. **Nobody answers**: once more after 15 minutes, then the user is told. If she rings back, Agent-O-Phone hangs up and calls her.
4. **Afterwards**: one short message, "Mum says she took her medicine". Never "she is fine". If she says she needs help, Agent-O-Phone tells her to call the emergency number, and rings the user at once.

## Scripts (from structured fields only, `voice/speech.ts`)
- **Intake**: "Hi Sam, it's Elio, your AI assistant from Agent-O-Phone! What can I do for you?"
- **Callback**: "Hi Sam, it's Elio, your AI assistant from Agent-O-Phone. I'm ringing about an email that needs your okay. Have you got half a minute?"
- **Summary**: "{Agent} wants to send an email to support@acme.com with the subject "Cancel my trial". In short, it asks them to cancel your trial before it renews. It's about 90 words. Say "read it" to hear the whole message. Say approve, edit or cancel, or press 1, 2 or 3." Messages of 40 words or fewer are read in full. Agent-O-Phone writes the summary from the exact text; the agent's own summary is never spoken.
- **High risk**: "Thanks. I've sent a six-digit code by text. Please read it to me."
- **Voicemail** (AMD): "Hi, it's Elio, the AI assistant from Agent-O-Phone. I've got an update for you, so have a look at your messages when you can." (no details)
- **Test call**: "…This is a test call. Say approve, or press 1."

## Failure paths
| Situation | Behaviour |
|---|---|
| No answer / busy / failed | Retry after 2 min, then 10 min, then neutral SMS with a link |
| Voicemail | Neutral message, same retry schedule |
| "Not now" | Back to `pending`; one WhatsApp message asks instead, no repeat call |
| Speech not understood twice | Keypad prompt; third time → SMS fallback, end call |
| Paused / SMS-only user | Skip the call, send neutral SMS |
| Approval expires | `expired`, not executed, webhook + task update |
| Worker cannot finish | Honest report call: "I couldn't finish… here's what I found" |
| Server error mid-call | "Something went wrong on my side. Nothing has been approved." |

## Tuning backlog (week 5)
- Pick a voice (`TTS_VOICE`) and test with Deepgram `nova-3` vs default; try `turnDetection` / `speechTimeout`.
- `hints` for names/emails in the current action.
- Batch several pending approvals into one call.
- Measure end-of-speech → first audio on 20 real calls; target < 1.5 s.
