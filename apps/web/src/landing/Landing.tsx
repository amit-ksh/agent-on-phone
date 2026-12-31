import { useRef, useState } from 'react';
import {
  Accordion, AppLogo, LogoMark, Button, CallScene, CountUp, Dialog, Hatch, IconDot, Logo, Orb, Reveal, SplitWords, Stagger, StaggerItem,
  Sheet, StepNum, Tag, TierBadge, Tilt, motion, useScroll, useTransform, type CallLine,
} from '@pah/ui';
import { BellRing, Check, Fingerprint, KeyRound, Link2, Menu, MessageSquareText, Play, ShieldCheck, Sparkles, Zap } from 'lucide-react';
import { useStart, type Start } from './start.ts';

const APPS: Array<[string, string]> = [
  ['gmail', 'Gmail'], ['googlecalendar', 'Calendar'], ['slack', 'Slack'], ['github', 'GitHub'], ['notion', 'Notion'], ['linear', 'Linear'],
  ['outlook', 'Outlook'], ['googledrive', 'Drive'], ['googlesheets', 'Sheets'], ['jira', 'Jira'], ['stripe', 'Stripe'], ['zoom', 'Zoom'],
  ['discord', 'Discord'], ['todoist', 'Todoist'], ['trello', 'Trello'], ['hubspot', 'HubSpot'], ['calendly', 'Calendly'], ['googledocs', 'Docs'],
];

const NAV = [['#how', 'How it works'], ['#apps', 'Apps'], ['#safety', 'Safety'], ['#pricing', 'Pricing'], ['#faq', 'Questions']] as const;

const WORKS_WITH: Array<[string, string]> = [['gmail', 'Gmail'], ['googlecalendar', 'Calendar'], ['outlook', 'Outlook'], ['googledrive', 'Drive'], ['notion', 'Notion'], ['todoist', 'Todoist']];

/** An everyday call: it says what it will do, takes a change, and asks again before doing it. */
const CALL: CallLine[] = [
  { who: 'ai', text: "Hi Sam, it's Agent-O-Phone, your AI assistant. I'd like to email the clinic to move your Friday visit to Monday at 10. Okay?" },
  { who: 'me', text: 'Make it 11.' },
  { who: 'ai', text: 'Changed to Monday at 11. Shall I send it?' },
  { who: 'me', text: 'Yes, approve.' },
  { who: 'ai', text: "Sent. I'll message you when they answer." },
];

/** Where the main button leads, everywhere on the page. */
const to = (s: Start) => ({ href: s.href, ...(s.outside ? { target: '_blank', rel: 'noreferrer' } : {}) });

function Hero({ onDemo, start }: { onDemo: () => void; start: Start }) {
  const ref = useRef<HTMLElement>(null);
  // Parallax only moves composited layers (transform), never layout.
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start start', 'end start'] });
  const orbY = useTransform(scrollYProgress, [0, 1], [0, -60]);
  const ease = [0.2, 0.8, 0.2, 1] as const;
  return (
    <header ref={ref} className="hero">
      <div className="hero-bg" aria-hidden="true" />
      <motion.div className="hero-orb" style={{ y: orbY }} aria-hidden="true"><Orb size="xl" /></motion.div>
      <div className="container">
        <nav className="topnav on-brand" aria-label="Main">
          <a href="/" aria-label="Agent-O-Phone home"><Logo onBrand /></a>
          <div className="links">{NAV.map(([h, t]) => <a key={h} href={h}>{t}</a>)}</div>
          <Button variant="glass" size="sm" arrow asChild className="desktop-cta"><a href="/app">Sign in</a></Button>
          <Sheet side="bottom" title="Menu" trigger={<Button variant="glass" size="sm" icon className="only-mobile" aria-label="Open menu"><Menu /></Button>}>
            <nav className="mobile-nav" aria-label="Mobile">{NAV.map(([h, t]) => <a key={h} href={h}>{t}</a>)}<Button variant="primary" arrow block asChild><a {...to(start)}>{start.label}</a></Button><Button variant="secondary" block asChild><a href="/app">Sign in</a></Button></nav>
          </Sheet>
        </nav>
        <div className="hero-grid">
          <div className="hero-copy">
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease }}>
              <Tag glass><Sparkles aria-hidden="true" /> Your AI assistant, by message or phone</Tag>
            </motion.div>
            <h1 className="display hero-title"><SplitWords text="The assistant that asks before it acts." /></h1>
            <motion.p className="hero-sub" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.35, duration: 0.6, ease }}>
              Tell Agent-O-Phone what you need, in a message or on a call. It writes the email, remembers the bill and rings the restaurant. Nothing is sent, booked or paid until you say yes.
            </motion.p>
            <motion.div className="row hero-ctas" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.45, duration: 0.6, ease }}>
              <Button variant="secondary" size="lg" arrow asChild><a {...to(start)}>{start.label}</a></Button>
              <Button variant="glass" size="lg" onClick={onDemo}><Play aria-hidden="true" /> Hear a call</Button>
            </motion.div>
            {start.outside && start.call && <p className="hero-call">or call <a href={start.call.href}>{start.call.number}</a> and say “show me” to hear what it does. No app to install, no form to fill in.</p>}
            <motion.div className="hero-proof" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6, duration: 0.6 }}>
              <span className="hero-proof-label">Works with Gmail, Calendar and 250+ apps</span>
              <ul className="hero-logos" aria-label="Some of the apps Agent-O-Phone works with">
                {WORKS_WITH.map(([slug, name]) => <li key={slug} title={name}><AppLogo slug={slug} name={name} size={30} /><span className="sr-only">{name}</span></li>)}
              </ul>
            </motion.div>
          </div>
          <div className="hero-visual">
            <motion.div className="phone-wrap" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15, duration: 0.8, ease }}>
              <Tilt className="phone" max={4}>
                <span className="phone-btn vol-up" aria-hidden="true" /><span className="phone-btn vol-down" aria-hidden="true" /><span className="phone-btn power" aria-hidden="true" />
                <div className="phone-screen">
                  <div className="phone-status" aria-hidden="true">
                    <span>9:41</span><span className="phone-island" />
                    <span className="phone-icons">
                      <svg viewBox="0 0 18 12" width="17" height="11"><rect x="0" y="8" width="3" height="4" rx="1" /><rect x="5" y="5.5" width="3" height="6.5" rx="1" /><rect x="10" y="3" width="3" height="9" rx="1" /><rect x="15" y="0" width="3" height="12" rx="1" /></svg>
                      <svg viewBox="0 0 16 12" width="15" height="11"><path d="M8 11.5l2.2-2.6a3.2 3.2 0 0 0-4.4 0zM3.6 6.4a6.4 6.4 0 0 1 8.8 0l1.5-1.7a8.7 8.7 0 0 0-11.8 0zM.6 3.1a10.9 10.9 0 0 1 14.8 0L16.9 1.4A13.2 13.2 0 0 0 -.9 1.4z" /></svg>
                      <svg viewBox="0 0 27 13" width="25" height="12"><rect x=".5" y=".5" width="22" height="12" rx="3.5" fill="none" stroke="currentColor" opacity=".4" /><rect x="2" y="2" width="16" height="9" rx="2" /><path d="M24.5 4.5v4a2 2 0 0 0 0-4z" opacity=".4" /></svg>
                    </span>
                  </div>
                  <CallScene className="phone-call" tone="light" script={CALL} />
                  <span className="phone-glass" aria-hidden="true" />
                  <span className="phone-home" aria-hidden="true" />
                </div>
              </Tilt>
            </motion.div>
            <motion.div className="hero-float card" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.9, duration: 0.6, ease }}>
              <span className="row" style={{ ['--gap' as string]: '8px' }}><AppLogo slug="gmail" name="Gmail" size={28} /><span className="overline muted">Just now</span></span>
              <p className="h4">Email to the clinic sent</p>
              <span className="badge ok"><Check aria-hidden="true" /> You said yes</span>
            </motion.div>
          </div>
        </div>
      </div>
      <div className="hero-notch" aria-hidden="true">
        <svg viewBox="0 0 240 72" preserveAspectRatio="none"><path d="M0 72C36 72 50 70 63 51C80 25 98 8 120 8C142 8 160 25 177 51C190 70 204 72 240 72Z" /></svg>
        <span className="notch-mark"><LogoMark size={50} /></span>
      </div>
    </header>
  );
}

function Stats() {
  return (
    <section className="container stats" aria-label="Agent-O-Phone in numbers">
      <Stagger className="stat-row">
        <StaggerItem className="stat"><span className="value num"><CountUp to={250} /><sup>+</sup></span><span className="label">apps it can work with</span></StaggerItem>
        <StaggerItem className="stat"><span className="value num"><CountUp to={3} /><sup>ways</sup></span><span className="label">to reach it: chat, text or call</span></StaggerItem>
        <StaggerItem className="stat"><span className="value num"><CountUp to={1} /><sup>yes</sup></span><span className="label">from you before anything is sent</span></StaggerItem>
        <StaggerItem className="stat"><span className="value num"><CountUp to={0} /></span><span className="label">apps to install</span></StaggerItem>
      </Stagger>
    </section>
  );
}

function Intro() {
  return (
    <section className="container section" aria-labelledby="intro-h">
      <div className="bento-intro">
        <Reveal className="card intro-main">
          <div className="row-between"><span className="progress-dots" aria-hidden="true"><i /><i className="on" /><i /></span><span className="caption">Everyday help</span></div>
          <div className="stack" style={{ ['--gap' as string]: '14px' }}>
            <p className="overline">Most assistants forget, or act without asking.</p>
            <h2 className="h1" id="intro-h">Meet one that remembers, and waits for your yes <span className="inline-orb"><Orb size="sm" spin /></span></h2>
          </div>
        </Reveal>
        <Reveal className="card warm stack intro-side" delay={0.1}>
          <IconDot><BellRing /></IconDot>
          <h3 className="h3">It keeps your promises</h3>
          <p className="caption">Bills, birthdays, medicine, the thing you said you'd do on Sunday. Tell it once.</p>
        </Reveal>
        <Reveal className="card blush stack" delay={0.15}>
          <IconDot><MessageSquareText /></IconDot>
          <h3 className="h3">It talks like a person</h3>
          <p className="caption">Write or speak the way you do to a friend, in your own language. No commands to learn.</p>
        </Reveal>
        <Reveal delay={0.2}><Hatch className="hatch-fill" /></Reveal>
        <Reveal className="card intro-wide" delay={0.05}>
          <p className="overline">Works on the phone you have</p>
          <p className="h2" style={{ marginTop: 'auto' }}>It writes, finds, reminds and calls for you, <span className="muted">and it's free to start.</span></p>
          <div className="row-between" style={{ marginTop: 24 }}>
            <Orb size="xs" /><p className="caption" style={{ maxWidth: '44ch', textAlign: 'right' }}>Send a message or a voice note, forward it an email, or let it ring you. It needs no new app and no password.</p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

function Features() {
  return (
    <section className="container section-tight" aria-label="What makes it work">
      <Stagger className="feature-row">
        <StaggerItem className="card feature">
          <div className="feature-art art-iso" aria-hidden="true"><span className="iso-card"><Orb size="sm" /></span><span className="iso-shadow" /></div>
          <h3 className="h4">It follows up, so you don't</h3>
          <p className="caption">No answer to your email? It notices, and offers to write again.</p>
        </StaggerItem>
        <StaggerItem><Hatch className="hatch-fill" /></StaggerItem>
        <StaggerItem className="card feature">
          <div className="feature-art art-warm" aria-hidden="true">
            <ul className="mini-list"><li><Fingerprint /> Only your phone can say yes</li><li><KeyRound /> A code when money is involved</li><li><Zap /> Never done twice</li></ul>
          </div>
          <h3 className="h4">Your rules, always kept</h3>
          <p className="caption">Set a spending limit, quiet hours, and people it must never contact.</p>
        </StaggerItem>
        <StaggerItem><Hatch className="hatch-fill" /></StaggerItem>
      </Stagger>
    </section>
  );
}

function Banner() {
  return (
    <section className="container section-tight" aria-labelledby="banner-h">
      <Reveal className="banner">
        <div className="banner-art" aria-hidden="true"><div className="banner-orb anim-float"><Orb size="xl" spin /></div><div className="banner-ring" /><div className="banner-ring r2" /></div>
        <div className="banner-copy">
          <span className="progress-dots" aria-hidden="true"><i /><i className="on" /><i /></span>
          <h2 className="h1" id="banner-h">Like a quick call with a friend who gets things done.</h2>
          <div className="row"><Tag><ShieldCheck aria-hidden="true" /> Never acts without you</Tag><Tag><Zap aria-hidden="true" /> Answers in seconds</Tag></div>
          <p className="banner-foot">It always tells you it's an AI, and it never decides for you.</p>
        </div>
        <span className="banner-word" aria-hidden="true">yes</span>
      </Reveal>
    </section>
  );
}

const STEPS = [
  { t: 'Tell it what you need', d: 'Send a message or a voice note, or call. "Move my dentist visit to Monday." "Remind me about the rent." "Find a plumber who can come today."', art: 'ask' },
  { t: 'It checks with you', d: "Before it sends, books or pays, it tells you exactly what will happen. Reply yes, no, or say what to change. It only rings you when something can't wait.", art: 'check' },
  { t: 'Done, and it tells you', d: "It does what you approved once, tells you how it went, and keeps an eye on the answer.", art: 'done' },
] as const;

function How() {
  return (
    <section id="how" className="container section" aria-labelledby="how-h">
      <Reveal className="section-head">
        <h2 className="h1" id="how-h">How it works</h2>
        <p className="lede">Like someone you trust with your phone: it asks first, then gets on with it.</p>
      </Reveal>
      <ol className="how">
        {STEPS.map((s, i) => (
          <li key={s.t} className="how-row">
            <Reveal className="card step how-text" delay={0.05}>
              <StepNum n={i + 1} />
              <h3 className="h3">{s.t}</h3>
              <p className="caption">{s.d}</p>
            </Reveal>
            <Reveal className="how-art" delay={0.15}>
              {s.art === 'ask' && (
                <div className="art-panel art-sky">
                  <div className="sms" role="img" aria-label="You write: Can you move my dentist visit to Monday? Agent-O-Phone answers: On it. I'll check with you before I send anything.">
                    <p className="me">Can you move my dentist visit to Monday?</p>
                    <span className="sms-from">Agent-O-Phone</span>
                    <p>On it. I'll check with you before I send anything.</p>
                  </div>
                </div>
              )}
              {s.art === 'check' && (
                <div className="art-panel art-meadow">
                  <div className="card glass-card prompt">
                    <p className="small" style={{ color: 'var(--ink)', fontWeight: 500 }}>Email City Dental: "Could I come on Monday at 11 instead of Friday?" Should I do this?</p>
                    <p className="caption">Nothing is sent until you answer.</p>
                    <div className="row" style={{ justifyContent: 'flex-end' }} aria-hidden="true"><Tag>Change</Tag><Tag>No</Tag><Tag><Check /> Yes</Tag></div>
                  </div>
                </div>
              )}
              {s.art === 'done' && (
                <div className="art-panel art-sun">
                  <div className="sms" role="img" aria-label="Agent-O-Phone writes: Sent to City Dental. I'll tell you when they answer. Later: They said yes. Monday at 11 is in your calendar.">
                    <span className="sms-from">Agent-O-Phone</span>
                    <p>✓ Sent to City Dental. I'll tell you when they answer.</p>
                    <p>They said yes. Shall I put Monday at 11 in your calendar?</p>
                  </div>
                </div>
              )}
            </Reveal>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Apps() {
  const row = (list: typeof APPS, reverse?: boolean) => (
    <div className="marquee"><div className="track" style={reverse ? { animationDirection: 'reverse' } : undefined}>
      {[...list, ...list].map(([slug, name], i) => <span key={i} className="app-chip" aria-hidden={i >= list.length}><AppLogo slug={slug} name={name} size={28} />{name}</span>)}
    </div></div>
  );
  return (
    <section id="apps" className="section apps" aria-labelledby="apps-h">
      <div className="container"><Reveal className="section-head">
        <h2 className="h1" id="apps-h">It works with the apps <span className="muted">you already use.</span></h2>
        <p className="lede">One free account you already have, like Gmail or Outlook, is enough. Lists, notes and reminders need no app at all. Agent-O-Phone never sees your password.</p>
      </Reveal></div>
      <div className="apps-rows">{row(APPS.slice(0, 9))}{row(APPS.slice(9), true)}</div>
      <div className="container">
        <Stagger className="connect-steps">
          {[[<MessageSquareText key="a" />, 'Ask for something', '"What did the school write this week?"'], [<Link2 key="b" />, 'Get a sign-in link', 'It comes to your phone and works once.'], [<Check key="c" />, 'Sign in once', 'Agent-O-Phone carries on where it stopped.']].map(([icon, t, d], i) => (
            <StaggerItem key={i} className="card tight row" ><IconDot>{icon}</IconDot><div><p className="h4">{t}</p><p className="caption">{d}</p></div></StaggerItem>
          ))}
        </Stagger>
      </div>
    </section>
  );
}

function Safety() {
  return (
    <section id="safety" className="container section" aria-labelledby="safety-h">
      <Reveal className="section-head">
        <h2 className="h1" id="safety-h">Safe by design</h2>
        <p className="lede">Looking things up is harmless, so it just does it. For anything else, it needs you.</p>
      </Reveal>
      <div className="safety-grid">
        <Stagger className="tiers">
          {([['low', 'Runs on its own', 'Finding an email, checking your calendar, looking up a price.'], ['medium', 'Needs your yes', 'Sending an email, booking a table, filling in a form. Answer in the chat, on a call or in your dashboard.'], ['high', 'Needs a call and a code', 'Paying, ordering and deleting. One slip of the thumb is not enough.']] as const).map(([t, h, d]) => (
            <StaggerItem key={t} className="card tier-card"><TierBadge tier={t} /><h3 className="h3">{h}</h3><p className="caption">{d}</p></StaggerItem>
          ))}
        </Stagger>
        <Reveal className="card night proof" delay={0.1}>
          <div className="proof-top">
            <ul className="proof-list"><li><IconDot night><Fingerprint /></IconDot>A yes covers one exact thing</li><li><IconDot night><ShieldCheck /></IconDot>Only your own number counts</li><li><IconDot night><KeyRound /></IconDot>It never saves passwords or cards</li></ul>
            <div className="proof-num"><span className="mega grad-text num"><CountUp to={0} /></span><p className="caption" style={{ color: 'var(--on-night-2)' }}>things sent, booked or paid without your yes</p></div>
          </div>
          <div className="band">No answer means no. An old request expires and is never done.</div>
        </Reveal>
      </div>
    </section>
  );
}

function Statement({ start }: { start: Start }) {
  return (
    <section className="container section" aria-labelledby="statement-h">
      <Reveal>
        <p className="overline">One less thing to keep in your head.</p>
        <h2 className="statement" id="statement-h">
          You say it <span className="inline-orb"><Orb size="sm" spin /></span> once. It gets done, <span className="inline-orb"><Orb size="sm" /></span> always with <span className="grad-text">your yes</span>.
        </h2>
        <div className="row" style={{ marginTop: 32 }}>
          <Button variant="primary" size="lg" arrow asChild><a {...to(start)}>{start.label}</a></Button>
          <Button variant="ghost" size="lg" asChild><a href="#how">See how it works <Play aria-hidden="true" /></a></Button>
        </div>
      </Reveal>
    </section>
  );
}

function Pricing({ start }: { start: Start }) {
  const plans = [
    { n: 'Free', p: '$0', d: 'For everyday things.', f: ['50 calls a month', '3 connected apps, with all of Google as one', 'WhatsApp, texts and calls', 'Reminders, lists and memory', 'Check-in calls to one person'], cta: 'Start free' },
    { n: 'Pro', p: '$12', d: 'For people who use it all day.', f: ['500 calls a month', 'All 250+ apps', 'Four times more tasks a day', 'Check-in calls to 5 people', '14 days free', 'Cancel any time'], cta: 'Start free, upgrade later', featured: true },
  ];
  return (
    <section id="pricing" className="container section" aria-labelledby="pricing-h">
      <Reveal className="section-head"><h2 className="h1" id="pricing-h">Simple pricing</h2><p className="lede">Start free. Get Pro in your dashboard if you need more.</p></Reveal>
      <Stagger className="pricing">
        {plans.map((pl) => (
          <StaggerItem key={pl.n} className={`card price ${pl.featured ? 'featured' : ''}`}>
            <div className="row-between"><h3 className="h3">{pl.n}</h3></div>
            <p className="amount">{pl.p}{pl.p.startsWith('$') && <small> / month</small>}</p>
            <p className="caption" style={pl.featured ? { color: 'var(--on-night-2)' } : undefined}>{pl.d}</p>
            <ul>{pl.f.map((x) => <li key={x}>{x}</li>)}</ul>
            <Button variant={pl.featured ? 'primary' : 'secondary'} arrow={pl.featured} block asChild><a {...to(start)}>{pl.cta}</a></Button>
          </StaggerItem>
        ))}
      </Stagger>
    </section>
  );
}

function Developers() {
  return (
    <section id="developers" className="container section" aria-labelledby="dev-h">
      <div className="how-row">
        <Reveal className="card step how-text">
          <p className="overline">For developers</p>
          <h2 className="h3" id="dev-h">Your AI agents can ask for your yes too</h2>
          <p className="caption">Connect Claude, Cursor or your own agent through MCP or one REST call. The risk is worked out from the action itself, never from what the agent says about it, and every yes comes with a signed receipt.</p>
          <Button variant="secondary" size="sm" arrow asChild style={{ justifySelf: 'start' }}><a href="/app/agents">Create a key</a></Button>
        </Reveal>
        <Reveal className="how-art" delay={0.1}>
          <div className="art-panel art-sky">
            <pre className="code art-code" tabIndex={0} aria-label="Example request">{`use_app({
  tool: "GMAIL_SEND_EMAIL",
  arguments: { to: "priya@…", subject: "Q3" },
  summary: "Email Priya the Q3 report"
})`}</pre>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

function Faq() {
  return (
    <section id="faq" className="container section faq" aria-labelledby="faq-h">
      <Reveal><h2 className="h1" id="faq-h">Questions</h2></Reveal>
      <Accordion items={[
        { q: 'How do I start?', a: 'Send Agent-O-Phone "hi" on WhatsApp, or call it. It asks your name, tells you what it keeps, and you say yes. That is the whole sign-up. Not sure yet? Call and say "show me": two minutes, with nothing to sign up for.' },
        { q: 'Can it do things without asking me?', a: 'It looks things up on its own. It never sends, books, pays or deletes anything without your yes, and the AI never decides that yes for you: only your own words count, from your own number.' },
        { q: 'What if I miss its message or call?', a: 'Then nothing happens. The request waits a while, expires, and is never done. You can ask for it again at any time.' },
        { q: 'Will it keep calling me?', a: 'No. It sends one message for everything that needs you, and only rings when something is urgent or needs a code. You can set quiet hours, or turn calls off.' },
        { q: 'What does it keep about me?', a: 'What you ask it to remember, your requests and what came of them, and files you send. The words of calls and emails are removed after 30 days. You can download or delete everything in your dashboard. It never keeps passwords, card numbers or identity numbers.' },
        { q: 'Does it speak my language?', a: 'Write in your own language and it answers in it. Calls work in English, Spanish, French, German, Portuguese, Italian, Hindi and several other Indian languages.' },
        { q: 'I use AI agents like Claude or Cursor. Can they use it?', a: 'Yes. Give them a key, and they have to ask you through Agent-O-Phone before they do something risky. See "For developers" above.' },
      ]} />
    </section>
  );
}

function Footer({ start }: { start: Start }) {
  return (
    <footer className="footer">
      <div className="container footer-grid">
        <Reveal className="footer-title"><h2 className="h1">For a calmer day.</h2></Reveal>
        <Reveal className="card footer-card" delay={0.1}>
          <h3 className="h3">Say hi</h3>
          <p className="caption">It takes a minute, and it's free.</p>
          <Button variant="primary" arrow asChild><a {...to(start)}>{start.label}</a></Button>
        </Reveal>
        <nav className="footer-links" aria-label="Footer">
          <ul>{NAV.map(([h, t]) => <li key={h}><a href={h}>{t}</a></li>)}</ul>
          <ul><li><a href="/app">Sign in</a></li><li><a href="#developers">For developers</a></li><li><a href="/privacy">Privacy</a></li><li><a href="/terms">Terms</a></li></ul>
        </nav>
      </div>
      <div className="container footer-base"><Logo onBrand /><span>Built for the Twilio Voice AI Hackathon</span></div>
      <span className="footer-word" aria-hidden="true">Agent-O-Phone</span>
    </footer>
  );
}

export function Landing() {
  const [demo, setDemo] = useState(false);
  const start = useStart();
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <Hero onDemo={() => setDemo(true)} start={start} />
      <main id="main">
        <Stats /><Intro /><Features /><Banner /><How /><Apps /><Safety /><Statement start={start} /><Pricing start={start} /><Developers /><Faq />
      </main>
      <Footer start={start} />
      <Dialog open={demo} onOpenChange={setDemo} title="What a call is like" description="Agent-O-Phone rings when something can't wait. This one plays on its own.">
        <CallScene script={CALL} />
      </Dialog>
    </>
  );
}
