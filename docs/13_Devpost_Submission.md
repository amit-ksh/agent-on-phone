# 13 · Devpost submission

Ready to paste. Fill in what is in **[brackets]**, and check the rules on https://twilio.devpost.com/ once more before sending. Everything claimed here is built; leave out anything that hasn't worked on a real phone by then.

**Name:** Agent-O-Phone
**Tagline:** A phone line for AI agents: they do the work, and nothing happens until you say yes.
**Track:** 1, The Voice AI Agent
**Built with:** twilio, conversationrelay, programmable-voice, whatsapp, elevenlabs, node.js, typescript, fastify, react, sqlite, mcp, composio, agentmail, context.dev, nebius, paddle
**Links:** [live address] · https://github.com/amit-ksh/agent-on-phone (make it public) · [YouTube link]
**Try it:** call [number] and say "show me". Two minutes, no account, no app.

## Inspiration
AI agents can already write the email, book the table and pay the bill. What they can't do is get a trustworthy yes. Either they run on their own and you hope, or you sit at a screen clicking "allow". But everybody already carries something that rings when it matters, works while cooking or driving, and needs no app.

## What it does
You call Elio, the voice of Agent-O-Phone, and say what you need: "Email City Dental, ask them to move my Friday visit to Monday at ten. Call me when it's ready." Then you hang up.

Elio does the work, stops before anything leaves, and rings you back. It says in one sentence what it wants to do. You can interrupt, ask, or change it ("say that Tuesday morning is fine too"), and it reads the new version. Only a clear "approve" sends it. Payments and deletions also need a code from your WhatsApp.

- **Not only its own work.** Claude, Cursor or your own agent can ask through MCP, REST or a command-line hook. They wait until you answer.
- **Calls only when it matters.** Small things are one WhatsApp message with buttons.
- **Everyday things.** Shopping lists, reminders, bills, long jobs that keep going, calls to a business, and a daily call to a parent who agreed to it.
- **Any phone.** Signing up is a call or a message. No app, form or password.

## How we built it
- **Twilio ConversationRelay** carries every call. Our server only sees text over a WebSocket, so interruptions, turn-taking and speech come from Twilio, and we stream the first sentence while the rest is still being written.
- **Programmable Voice** places the calls, detects voicemail and takes key presses. **WhatsApp and SMS** carry codes, buttons, receipts and sign-in links. Every webhook is checked for Twilio's signature.
- **The approval engine** is the heart. The server, not the agent, rates the risk. A yes is bound to a fingerprint of exactly what was read out, so any change needs a new yes. The action then runs at most once and leaves a signed receipt.
- **The AI can never approve.** It understands requests and writes summaries, but a yes counts only when fixed rules find it in your own words.
- **One TypeScript server** with SQLite, a React dashboard, and an adapter for any AI provider (Qwen on Nebius today).

## Challenges we ran into
- **Consent is harder than speech.** While acting out hundreds of calls we caught the AI taking "that's all, thanks" for a yes. Now its reading of a sentence can only make Elio ask again.
- **Nobody likes being interrupted or left waiting.** Elio waits for a finished sentence, joins two halves, starts talking after its first sentence, and asks the AI a second time if it is slow to start.
- **Caller ID can be faked.** Your own things are only said aloud on calls we place, or on calls the phone network vouches for.

## Accomplishments we're proud of
- 45 scenes of calls, chats and emails that we act out against the real server and the real AI after changes to calls or messages.
- In those, 9 in 10 answers start within one second (our part, without the phone line).
- 250 people writing in the same ten seconds on one small server: all 250 approved emails went out, none twice.

## What we learned
The safest place for AI is around the decision, not in it: let it listen, explain and draft, and keep the yes in plain code.

## What's next
Ordering from shops that allow assistants, more languages tested by native speakers, and family accounts.

## Say this about the video
The film is acted out on the real app with its real AI. The phone line is simulated, and the voices, narration included, are made with ElevenLabs. It says so on screen. If the rules ask for a live call, replace the first scene with one filmed on a real phone.

## Before pressing submit
- [ ] The number answers, and "show me" works from a phone that never called before
- [ ] Repository public, no secrets in its history
- [ ] Video on YouTube, public, under 3 minutes
- [ ] Judging rules read once more (our tools get a 403 there)
