import { useRef, useState } from 'react';
import {
  Accordion, AppLogo, LogoMark, Button, CallScene, CountUp, Dialog, Hatch, IconDot, Logo, Orb, Reveal, SplitWords, Stagger, StaggerItem,
  Sheet, StepNum, Tag, TierBadge, Tilt, motion, useScroll, useTransform,
} from '@pah/ui';
import { BellRing, Check, Fingerprint, KeyRound, Link2, Menu, MessageSquareText, Play, ShieldCheck, Sparkles, Zap } from 'lucide-react';

const APPS: Array<[string, string]> = [
  ['gmail', 'Gmail'], ['googlecalendar', 'Calendar'], ['slack', 'Slack'], ['github', 'GitHub'], ['notion', 'Notion'], ['linear', 'Linear'],
  ['outlook', 'Outlook'], ['googledrive', 'Drive'], ['googlesheets', 'Sheets'], ['jira', 'Jira'], ['stripe', 'Stripe'], ['zoom', 'Zoom'],
  ['discord', 'Discord'], ['todoist', 'Todoist'], ['trello', 'Trello'], ['hubspot', 'HubSpot'], ['vercel', 'Vercel'], ['sentry', 'Sentry'],
];

const NAV = [['#how', 'How it works'], ['#apps', 'Apps'], ['#safety', 'Safety'], ['#pricing', 'Pricing'], ['#faq', 'FAQ']] as const;

const WORKS_WITH: Array<[string, string]> = [['gmail', 'Gmail'], ['slack', 'Slack'], ['github', 'GitHub'], ['googlecalendar', 'Calendar'], ['notion', 'Notion'], ['linear', 'Linear']];

function Hero({ onDemo }: { onDemo: () => void }) {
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
          <a href="/" aria-label="kerr home"><Logo onBrand /></a>
          <div className="links">{NAV.map(([h, t]) => <a key={h} href={h}>{t}</a>)}</div>
          <Button variant="glass" size="sm" arrow asChild className="desktop-cta"><a href="/app">Open app</a></Button>
          <Sheet side="bottom" title="Menu" trigger={<Button variant="glass" size="sm" icon className="only-mobile" aria-label="Open menu"><Menu /></Button>}>
            <nav className="mobile-nav" aria-label="Mobile">{NAV.map(([h, t]) => <a key={h} href={h}>{t}</a>)}<Button variant="primary" arrow block asChild><a href="/app">Open app</a></Button></nav>
          </Sheet>
        </nav>
        <div className="hero-grid">
          <div className="hero-copy">
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease }}>
              <Tag glass><Sparkles aria-hidden="true" /> The human in the loop, by phone</Tag>
            </motion.div>
            <h1 className="display hero-title"><SplitWords text="Your agents call you before they act." /></h1>
            <motion.p className="hero-sub" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.35, duration: 0.6, ease }}>
              Agents draft, book, send and merge. Before anything risky happens, kerr rings your phone, reads it to you in plain words, and runs it only after your yes.
            </motion.p>
            <motion.div className="row hero-ctas" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.45, duration: 0.6, ease }}>
              <Button variant="secondary" size="lg" arrow asChild><a href="/app">Try it free</a></Button>
              <Button variant="glass" size="lg" onClick={onDemo}><Play aria-hidden="true" /> Hear a call</Button>
            </motion.div>
            <motion.div className="hero-proof" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6, duration: 0.6 }}>
              <span className="hero-proof-label">Works with Claude, Cursor and 250+ apps</span>
              <ul className="hero-logos" aria-label="Some of the apps agents can use">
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
                  <CallScene className="phone-call" tone="light" />
                  <span className="phone-glass" aria-hidden="true" />
                  <span className="phone-home" aria-hidden="true" />
                </div>
              </Tilt>
            </motion.div>
            <motion.div className="hero-float card" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.9, duration: 0.6, ease }}>
              <span className="row" style={{ ['--gap' as string]: '8px' }}><AppLogo slug="gmail" name="Gmail" size={28} /><span className="overline muted">Just now</span></span>
              <p className="h4">Email to Priya sent</p>
              <span className="badge ok"><Check aria-hidden="true" /> Approved by voice</span>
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
    <section className="container stats" aria-label="kerr in numbers">
      <Stagger className="stat-row">
        <StaggerItem className="stat"><span className="value num"><CountUp to={250} /><sup>+</sup></span><span className="label">apps your agents can use</span></StaggerItem>
        <StaggerItem className="stat"><span className="value num"><CountUp to={1} /><sup>call</sup></span><span className="label">to approve, edit or decline</span></StaggerItem>
        <StaggerItem className="stat"><span className="value num"><CountUp to={3} /><sup>levels</sup></span><span className="label">of risk, set by the server</span></StaggerItem>
        <StaggerItem className="stat"><span className="value num"><CountUp to={0} /><sup>×</sup></span><span className="label">actions run twice in our tests</span></StaggerItem>
      </Stagger>
    </section>
  );
}

function Intro() {
  return (
    <section className="container section" aria-labelledby="intro-h">
      <div className="bento-intro">
        <Reveal className="card intro-main">
          <div className="row-between"><span className="progress-dots" aria-hidden="true"><i /><i className="on" /><i /></span><span className="caption">Voice approvals</span></div>
          <div className="stack" style={{ ['--gap' as string]: '14px' }}>
            <p className="overline">Most agents either ask too much, or not at all.</p>
            <h2 className="h1" id="intro-h">Meet the yes behind every agent <span className="inline-orb"><Orb size="sm" spin /></span></h2>
          </div>
        </Reveal>
        <Reveal className="card warm stack intro-side" delay={0.1}>
          <IconDot><BellRing /></IconDot>
          <h3 className="h3">Your agents, now accountable</h3>
          <p className="caption">Every send, booking, payment or delete waits for you. Reads run on their own.</p>
        </Reveal>
        <Reveal className="card blush stack" delay={0.15}>
          <IconDot><MessageSquareText /></IconDot>
          <h3 className="h3">Plain words, not JSON</h3>
          <p className="caption">"Email Priya the Q3 report." You hear exactly what will happen, from structured fields.</p>
        </Reveal>
        <Reveal delay={0.2}><Hatch className="hatch-fill" /></Reveal>
        <Reveal className="card intro-wide" delay={0.05}>
          <p className="overline">Works everywhere you are</p>
          <p className="h2" style={{ marginTop: 'auto' }}>An approval layer for every agent, <span className="muted">reliable and free to start.</span></p>
          <div className="row-between" style={{ marginTop: 24 }}>
            <Orb size="xs" /><p className="caption" style={{ maxWidth: '44ch', textAlign: 'right' }}>Plug it into Claude, Cursor or your own agent through MCP or a REST call. No app to install on your phone.</p>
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
          <h3 className="h4">Understands the action, instantly</h3>
          <p className="caption">Risk is computed from the action itself, never taken from the agent's word.</p>
        </StaggerItem>
        <StaggerItem><Hatch className="hatch-fill" /></StaggerItem>
        <StaggerItem className="card feature">
          <div className="feature-art art-warm" aria-hidden="true">
            <ul className="mini-list"><li><Fingerprint /> Bound to the exact action</li><li><KeyRound /> SMS code for high risk</li><li><Zap /> Runs exactly once</li></ul>
          </div>
          <h3 className="h4">Focuses on what matters</h3>
          <p className="caption">Change one word by voice and it makes a new approval. Nothing slips through on an old yes.</p>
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
          <h2 className="h1" id="banner-h">Approvals that feel like a quick call with a friend.</h2>
          <div className="row"><Tag><ShieldCheck aria-hidden="true" /> Never acts without you</Tag><Tag><Zap aria-hidden="true" /> Answers in seconds</Tag></div>
          <p className="banner-foot">Connects with the tools you already use, so agents feel native.</p>
        </div>
        <span className="banner-word" aria-hidden="true">yes</span>
      </Reveal>
    </section>
  );
}

const STEPS = [
  { t: 'Your agent asks', d: 'An agent proposes an action through MCP or the API: the tool, the fields, and a one-line summary.', art: 'code' },
  { t: 'We call you', d: 'Your phone rings. You hear what will happen and say yes, no, or "change 18 to 17". High risk also needs an SMS code.', art: 'call' },
  { t: 'It runs once, with a receipt', d: 'The approved action runs exactly once. You get a text receipt, and the agent gets the result.', art: 'receipt' },
] as const;

function How() {
  return (
    <section id="how" className="container section" aria-labelledby="how-h">
      <Reveal className="section-head">
        <h2 className="h1" id="how-h">How it works</h2>
        <p className="lede">Your approver works like someone you trust: it asks first, then gets out of the way.</p>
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
              {s.art === 'code' && (
                <div className="art-panel art-sky">
                  <div className="card glass-card">
                    <p className="overline">Connect to</p>
                    <ul className="square-list"><li>Claude Desktop (MCP)</li><li>Cursor &amp; Claude Code</li><li>Your own agent (REST)</li><li>250+ apps via Composio</li></ul>
                  </div>
                  <pre className="code art-code">{`use_app({
  tool: "GMAIL_SEND_EMAIL",
  arguments: { to: "priya@…", subject: "Q3" },
  summary: "Email Priya the Q3 report"
})`}</pre>
                </div>
              )}
              {s.art === 'call' && (
                <div className="art-panel art-meadow">
                  <div className="card glass-card prompt">
                    <p className="small" style={{ color: 'var(--ink)', fontWeight: 500 }}>Allow your research agent to email Priya?</p>
                    <p className="caption">Medium risk: sends email outside your account. Expires in 10 minutes.</p>
                    <div className="row" style={{ justifyContent: 'flex-end' }}><TierBadge tier="medium" /><Button size="sm" variant="primary" tabIndex={-1} aria-hidden="true">Calling you</Button></div>
                  </div>
                </div>
              )}
              {s.art === 'receipt' && (
                <div className="art-panel art-sun">
                  <div className="sms" role="img" aria-label="Text message: Done. Email to Priya sent at 14:02. Approved by voice with 1 edit.">
                    <span className="sms-from">kerr</span>
                    <p>Done ✓ Emailed Priya the Q3 report at 14:02. Approved by voice, 1 edit. Ref 9f2c…</p>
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
        <h2 className="h1" id="apps-h">Day-to-day work and dev work, <span className="muted">one approval path.</span></h2>
        <p className="lede">Mail, calendar, docs, chat, tickets, repos and deploys. Connect an app once, or just say "connect my Gmail" on a call and we text you a sign-in link.</p>
      </Reveal></div>
      <div className="apps-rows">{row(APPS.slice(0, 9))}{row(APPS.slice(9), true)}</div>
      <div className="container">
        <Stagger className="connect-steps">
          {[[<MessageSquareText key="a" />, 'Say it on a call', '"Do this for my mail."'], [<Link2 key="b" />, 'Get a link by SMS or WhatsApp', 'One use, expires in 15 minutes.'], [<Check key="c" />, 'Sign in once', 'The waiting task carries on by itself.']].map(([icon, t, d], i) => (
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
        <p className="lede">The server decides the risk level from the action itself. Agents can't talk their way past it.</p>
      </Reveal>
      <div className="safety-grid">
        <Stagger className="tiers">
          {([['low', 'Runs on its own', 'Reading your inbox, listing issues, checking a calendar.'], ['medium', 'Needs a call', 'Sending an email, opening an issue, booking a meeting.'], ['high', 'Call + SMS code', 'Payments, refunds, deletes, merges, deploys, anything unknown.']] as const).map(([t, h, d]) => (
            <StaggerItem key={t} className="card tier-card"><TierBadge tier={t} /><h3 className="h3">{h}</h3><p className="caption">{d}</p></StaggerItem>
          ))}
        </Stagger>
        <Reveal className="card night proof" delay={0.1}>
          <div className="proof-top">
            <ul className="proof-list"><li><IconDot night><Fingerprint /></IconDot>Bound to the exact action</li><li><IconDot night><ShieldCheck /></IconDot>Only your verified number</li></ul>
            <div className="proof-num"><span className="mega grad-text num"><CountUp to={10} suffix="m" /></span><p className="caption" style={{ color: 'var(--on-night-2)' }}>and an unanswered approval expires, never runs</p></div>
          </div>
          <div className="band">Signed receipts for every approved action</div>
        </Reveal>
      </div>
    </section>
  );
}

function Statement() {
  return (
    <section className="container section" aria-labelledby="statement-h">
      <Reveal>
        <p className="overline">kerr isn't here to slow your agents down.</p>
        <h2 className="statement" id="statement-h">
          It helps them <span className="inline-orb"><Orb size="sm" spin /></span> move faster, <span className="inline-orb"><Orb size="sm" /></span> safer, and always with <span className="grad-text">your yes</span>.
        </h2>
        <div className="row" style={{ marginTop: 32 }}>
          <Button variant="primary" size="lg" arrow asChild><a href="/app">Try it free</a></Button>
          <Button variant="ghost" size="lg" asChild><a href="#how">See how it works <Play aria-hidden="true" /></a></Button>
        </div>
      </Reveal>
    </section>
  );
}

function Pricing() {
  const plans = [
    { n: 'Free', p: '$0', d: 'For trying it with one agent.', f: ['50 approval calls a month', 'SMS receipts', '3 connected apps', 'MCP + REST'], cta: 'Start free' },
    { n: 'Pro', p: '$12', d: 'For people who run agents every day.', f: ['500 approval calls a month', 'WhatsApp or SMS', 'All 250+ apps', 'Custom safety rules per agent', 'Quiet hours'], cta: 'Start 14-day trial', featured: true },
    { n: 'Team', p: 'Talk to us', d: 'For teams sharing agents.', f: ['Pooled minutes', 'Approver rotations', 'Audit log export', 'SSO'], cta: 'Contact us' },
  ];
  return (
    <section id="pricing" className="container section" aria-labelledby="pricing-h">
      <Reveal className="section-head"><h2 className="h1" id="pricing-h">Simple pricing</h2><p className="lede">Start free. Pay only when your agents do real work.</p></Reveal>
      <Stagger className="pricing">
        {plans.map((pl) => (
          <StaggerItem key={pl.n} className={`card price ${pl.featured ? 'featured' : ''}`}>
            <div className="row-between"><h3 className="h3">{pl.n}</h3>{pl.featured && <span className="badge night">Most popular</span>}</div>
            <p className="amount">{pl.p}{pl.p.startsWith('$') && <small> / month</small>}</p>
            <p className="caption" style={pl.featured ? { color: 'var(--on-night-2)' } : undefined}>{pl.d}</p>
            <ul>{pl.f.map((x) => <li key={x}>{x}</li>)}</ul>
            <Button variant={pl.featured ? 'primary' : 'secondary'} arrow={pl.featured} block asChild><a href="/app">{pl.cta}</a></Button>
          </StaggerItem>
        ))}
      </Stagger>
    </section>
  );
}

function Faq() {
  return (
    <section id="faq" className="container section faq" aria-labelledby="faq-h">
      <Reveal><h2 className="h1" id="faq-h">Questions</h2></Reveal>
      <Accordion items={[
        { q: 'Can an agent approve its own action?', a: 'No. Only you can approve: on a call to your verified number, by answering on WhatsApp from it, or in your dashboard with a code sent to that phone. The AI on the call never decides for you. It only reads the action and records your words.' },
        { q: 'What happens if I miss the call?', a: 'The approval waits, then expires after its time limit and is never run. You can call back, or give a new yes on the next call.' },
        { q: 'Which agents work with it?', a: 'Anything that can call a tool: Claude Desktop and Claude Code via MCP, Cursor, or your own agent through one REST call.' },
        { q: 'Can I connect an app during a call?', a: 'Yes. Say "connect my Gmail" and we text a one-time sign-in link to your phone. Once you sign in, the waiting task carries on.' },
        { q: 'Do you store my email or files?', a: 'We store the action, your decision and a signed receipt. Connected-app sign-ins are held by Composio; you can disconnect any app in one tap.' },
      ]} />
    </section>
  );
}

function Footer() {
  return (
    <footer className="footer">
      <div className="container footer-grid">
        <Reveal className="footer-title"><h2 className="h1">Built for a calmer life with agents.</h2></Reveal>
        <Reveal className="card footer-card" delay={0.1}>
          <h3 className="h3">Stay in the loop</h3>
          <p className="caption">Product updates that feel thoughtful, not noisy.</p>
          <Button variant="primary" arrow asChild><a href="/app">Get started</a></Button>
        </Reveal>
        <nav className="footer-links" aria-label="Footer">
          <ul>{NAV.map(([h, t]) => <li key={h}><a href={h}>{t}</a></li>)}</ul>
          <ul><li><a href="/app">Dashboard</a></li><li><a href="/design-system">Design system</a></li><li><a href="#faq">Privacy</a></li></ul>
        </nav>
      </div>
      <div className="container footer-base"><Logo onBrand /><span>Built for the Twilio Voice AI Hackathon</span></div>
      <span className="footer-word" aria-hidden="true">phone</span>
    </footer>
  );
}

export function Landing() {
  const [demo, setDemo] = useState(false);
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <Hero onDemo={() => setDemo(true)} />
      <main id="main">
        <Stats /><Intro /><Features /><Banner /><How /><Apps /><Safety /><Statement /><Pricing /><Faq />
      </main>
      <Footer />
      <Dialog open={demo} onOpenChange={setDemo} title="An approval call" description="This is what your phone sounds like when an agent wants to send something. The call plays on its own.">
        <CallScene />
      </Dialog>
    </>
  );
}
