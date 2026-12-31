import type { FastifyInstance } from 'fastify';
import { config, publicUrl } from '../config.ts';
import { PRO } from '../billing/plan.ts';
import { offsiteOn } from '../jobs/offsite.ts';
import { shoppingOn } from '../stores/catalog.ts';

/**
 * Privacy and terms, in the same plain words Agent-O-Phone uses everywhere. They describe what the code really does: how long
 * things stay comes from jobs/housekeeping.ts, what deleting removes from core/account.ts. Change them together, and
 * change the date, which is kept with each person's yes (signup/index.ts).
 */
export const TERMS = '2026-12-26';
export const legalUrl = (page: 'privacy' | 'terms') => (config.PUBLIC_BASE_URL ? publicUrl(`/${page}`) : `http://localhost:${config.PORT}/${page}`);

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
const who = () => esc(config.LEGAL_NAME ?? 'the people who run this Agent-O-Phone server');
const write = () => (config.SUPPORT_EMAIL ? `write to <a href="mailto:${esc(config.SUPPORT_EMAIL)}">${esc(config.SUPPORT_EMAIL)}</a>` : 'send Agent-O-Phone a message');
const list = (items: string[]) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;

const doc = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Agent-O-Phone</title><link rel="icon" href="/orb.svg">
<style>body{margin:0;background:#fbfaf8;color:#24222c;font:17px/1.65 system-ui,sans-serif}main{max-width:680px;margin:0 auto;padding:40px 20px 80px}h1{font-size:34px;font-weight:500;line-height:1.2;margin:28px 0 4px}h2{font-size:20px;font-weight:600;margin:36px 0 6px}p,ul{margin:8px 0}ul{padding-left:22px}li{margin:6px 0}a{color:inherit}.d{color:#5d5968;font-size:15px}nav a{margin-right:18px}</style></head>
<body><main><nav aria-label="Pages"><a href="/">Agent-O-Phone</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></nav><h1>${title}</h1><p class="d">Last changed ${new Date(`${TERMS}T00:00:00Z`).toLocaleDateString('en', { dateStyle: 'long', timeZone: 'UTC' })}</p>${body}</main></body></html>`;

const privacy = () => doc('Privacy', `
<p>Agent-O-Phone is an AI assistant you talk to by message or phone. To do things for you it has to remember some of what you tell it. This page says what it keeps, who else sees it, and how to get rid of it. It is run by ${who()}.</p>
<h2>What Agent-O-Phone keeps</h2>
${list([
  'Your name, phone number, time zone and language, and your email address if you add one.',
  'What you ask for and what came of it, and what you ask it to remember: lists, bills, dates, people.',
  'Files you send it, until you delete them.',
  'What you said yes or no to, and exactly what was sent.',
  'What was said on calls, as text. Calls are not recorded as audio. If you have Agent-O-Phone phone someone regularly, that includes what they say, and a short summary stays with that job until you delete it.',
])}
<p>It refuses to save passwords, card numbers and identity numbers.</p>
<h2>How long</h2>
${list([
  'The words of a call and the text of emails: 30 days.',
  'The recent chat, which lets Agent-O-Phone understand a follow-up: 7 days.',
  'Everything else: until you delete it or your account.',
  'If you start signing up and don\'t finish: one day.',
  'Backups of the database: replaced after 7 days.',
])}
<h2>Who else sees it</h2>
<p>Nobody buys your data and there are no ads. Other people who use Agent-O-Phone never see it. To work, Agent-O-Phone passes what is needed for each job to:</p>
${list([
  'Twilio, which carries the calls and messages, and WhatsApp if you use it.',
  'An AI provider, which reads your request to work on it, and may write down voice messages.',
  'Composio, which keeps the sign-in to the apps you connect. Agent-O-Phone never sees those passwords.',
  'AgentMail, which delivers email from Agent-O-Phone to you.',
  'Services that search and read public web pages.',
  ...(shoppingOn() ? ['Shopify, which searches online shops when you want to buy something. It gets what you are looking for and your country, not who you are. The shop you choose then sees what you enter there.'] : []),
  'The maker of your browser (Google, Apple, Mozilla or Microsoft), which delivers notifications if you turn them on. They are locked, so it can\'t read them.',
  ...(offsiteOn() ? ['A storage company that holds copies of the database in case the server is lost. They are locked, so it can\'t read them.'] : []),
  'Paddle, if you pay for Pro. It takes the payment, and Agent-O-Phone never sees your card.',
  'The people and businesses you tell Agent-O-Phone to contact. They get what you approved, nothing more. Someone Agent-O-Phone phones regularly hears that it is an AI calling for you, has to press 1 to agree, and can stop the calls at any time; we then keep their number only to never call it again.',
])}
<p>These companies keep their own records under their own rules.</p>
<h2>Your choices</h2>
${list([
  'See and correct what Agent-O-Phone knows, in your dashboard under "What it knows".',
  'Download a copy of everything, or delete your account, under Account, "Your data". Deleting happens at once. A log of when things were approved stays, under a random number instead of your name.',
  'Disconnect any app, at any time.',
  'Send STOP during sign-up, or press 2 on the first call, and Agent-O-Phone won\'t contact that number again.',
])}
<h2>Questions</h2><p>To ask something about your data, ${write()}.</p>`);

const terms = () => doc('Terms', `
<p>These are the rules for using Agent-O-Phone, run by ${who()}. By replying YES when you sign up, you agree to them.</p>
<h2>What Agent-O-Phone does</h2>
<p>Agent-O-Phone is an AI, not a person. It looks things up, reminds you, and writes, books and calls for you. Before it sends, spends or signs up for anything, it asks you. What you approve is done in your name, so check it first.</p>
<h2>It can be wrong</h2>
<p>Agent-O-Phone makes mistakes, and calls and messages can fail or arrive late. Don't rely on it alone for anything where that would do harm, such as medicine, legal deadlines or emergencies. Regular calls to someone you care about tell you what they said, not whether they are well. Agent-O-Phone can't call emergency services. It doesn't give medical, legal or financial advice.</p>
<h2>Your part</h2>
${list([
  'Use a phone number that is yours, and keep the codes Agent-O-Phone sends you to yourself.',
  'Be old enough to agree to this where you live.',
  'Don\'t use Agent-O-Phone to break the law, to bother or deceive people, or to send bulk messages.',
  'Don\'t try to get into other people\'s accounts or to overload the service.',
])}
<p>If someone does these things, their account can be closed.</p>
<h2>Paying</h2>
<p>Agent-O-Phone is free up to the limits shown on the pricing page. Pro is ${PRO.price} a month, after ${PRO.trialDays} days free the first time. It renews every month until you cancel, which you can do at any time in your dashboard; you keep Pro until the paid month ends. Our payments are handled by Paddle, the seller of record, which also handles refunds and taxes under its own <a href="https://www.paddle.com/legal/checkout-buyer-terms" rel="noreferrer">buyer terms</a>.</p>
<h2>Leaving</h2>
<p>You can delete your account at any time in your dashboard. That also ends Pro at once.</p>
<h2>What we promise</h2>
<p>We work to keep Agent-O-Phone running and your data safe, but it is offered as it is, without a guarantee that it is always available or free of errors. Rights that the law where you live gives you as a customer stay yours.</p>
<h2>Changes and questions</h2>
<p>If these rules change in a way that matters to you, Agent-O-Phone will tell you first. For questions, ${write()}.</p>`);

export async function legalRoutes(app: FastifyInstance) {
  app.get('/privacy', async (_req, reply) => reply.type('text/html').send(privacy()));
  app.get('/terms', async (_req, reply) => reply.type('text/html').send(terms()));
}
