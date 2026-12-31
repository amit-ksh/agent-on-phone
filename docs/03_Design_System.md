# 03 · Design system

The second design reference (Dec 21) replaced the first dark, navy look. The new look is light and calm: warm white paper, hairline cards, wide light headings, and one violet → magenta → orange gradient kept for the moments that matter (calls, approvals, the main action). Our name, words and art are our own: the black-hole mark and call visuals drawn in SVG, with no copied brand or stock photos of people.

Run `pnpm dev:web` and open **http://localhost:5173/design-system** for the live reference: every token and component, all of them working.

| Landing | Dashboard |
|---|---|
| ![Landing hero](images/landing-hero.png) | ![Dashboard home](images/dashboard-home.png) |
| ![Design system](images/design-system.png) | ![Connect an app](images/dashboard-connect-app.png) |

![Mobile: landing, home, approvals](images/mobile.png)

## Where it lives
- **`packages/ui` (`@pah/ui`)** is shared by the landing page, the dashboard and the mobile app (PWA).
  - `src/tokens.css`: every colour, gradient, type size, space, radius, shadow and motion value. Components never use raw hex.
  - `src/base.css`, `components.css`, `overlays.css`: reset, type classes, components, overlays.
  - `src/*.tsx`: React components (below). Import `@pah/ui/styles.css` once per page.
- **`apps/web`** has three pages, each split into its own code:
  - `/` is the landing page (`src/landing`).
  - `/app/*` is the dashboard (`src/app`).
  - `/design-system` is the reference page (`src/design-system`).

## Principles
1. **Calm by default.** White space, hairlines and light type, so the important moment stands out.
2. **The gradient marks a moment.** It is used for calls, approvals and the primary action, never to decorate routine content.
3. **Words before colour.** Risk and status always show text and an icon. Risk also shows 1 to 3 bars.
4. **Everything works by keyboard.** Components are built on Radix primitives, the same base shadcn uses.

## Tokens (summary)
- **Neutrals:**
  - Paper `#fbfaf8` and a second paper tone, with a white surface and hairlines.
  - Ink comes in 4 steps: ink-2 is 8.3:1 contrast on paper, ink-3 is 5.2:1.
- **Night:** the dark card colours, for proof cards and the live call.
- **Brand:** violet, magenta, pink, coral, orange, peach, blush and lilac, plus `ember`/`rose` for the CTA gradient. White text on the CTA is 4.5:1 or better.
- **Gradients:**
  - `grad-hero`, which slowly drifts on the landing page.
  - `grad-cta` for buttons.
  - `grad-number` for big figures.
  - `grad-band` for footer bands on dark cards.
  - `grad-warm`, `grad-blush` and `grad-lilac` for card tints.
- **Type:** Archivo variable font (self-hosted with `@fontsource-variable/archivo`, which includes the width axis).
  - Headings run wide (125%) and light (330–350).
  - Body text stays at normal width, 15/1.55.
  - Numbers use tabular figures and a slashed zero.
- **Space and shape:**
  - Space is on a 4px grid.
  - Radii are 6, 10, 14 (cards), 20, 28 and pill.
  - Shadows appear only on lift and overlays.
- **Motion:**
  - Durations: 140, 240, 520 and 800 ms.
  - Curves: an out-curve for arrivals and a light spring for toggles and counts.

## Components (`@pah/ui`)
- **Brand:** LogoMark (a spinning black hole: idle, loading with orbiting light, done with a check), Logo (row or stacked wordmark), Loader, BootLoader, and Orb (the mark at fixed sizes for decorative and live states).
- **Basics:** Button, Badge, TierBadge, Status, Tag, Kbd, StepNum, Count, Card, Hatch, IconDot, Meter, Skeleton, Avatar, ProgressDots, Waveform, Typing, Empty.
  - Button variants: primary, secondary, ghost, glass, dark and danger.
  - Button options: arrow chip, loading state, and `asChild` for links.
  - Card tones: warm, blush, lilac, night and brand.
- **Forms:**
  - Field wires the label, hint and error to its control by id.
  - Input, Textarea, Checkbox, and a native Select (the most accessible choice, especially on phones).
  - Switch (Radix), Segmented (Radix ToggleGroup) and Tabs (Radix).
- **Overlays:**
  - Dialog and Sheet (right side, or bottom on mobile).
  - Menu (Radix DropdownMenu), Tooltip, Popover and Accordion.
  - CommandPalette (`cmdk`, opened with ⌘K / Ctrl+K).
  - Toaster (`sonner`).
- **Motion (Framer Motion, now called Motion):**
  - `MotionProvider`: every animation follows the user's reduced-motion setting.
  - `Reveal` and `Stagger`/`StaggerItem` animate content in when it scrolls into view.
  - `CountUp` keeps the final value available to screen readers.
  - `SplitWords` reveals a headline word by word; `Tilt` follows the pointer, on mouse only.
- **Product pieces:**
  - ApprovalCard.
  - CallScene: a scripted approval call that plays when visible.
  - AppLogo and AppTile, using Composio's logo for each app with a letter fallback.
  - Timeline, Composer (Enter sends, Shift+Enter adds a new line) and BarsChart.

**App icons:** `https://logos.composio.dev/api/<toolkit-slug>` returns an SVG for every Composio toolkit; GitHub, Slack, Calendar, Notion, Stripe and Linear were checked. Once the backend is wired, the server should serve and cache these, so pages don't load images from a third party.

## Screens
- **Landing (`/`):**
  - A hero with a slowly drifting gradient and a word-by-word headline.
  - A premium phone (titanium frame, camera pill, status bar, glass reflection) playing a live approval call on a light screen; every part of the call screen has a fixed height, so nothing shifts while it plays.
  - A smooth curved notch at the bottom of the hero holding the mark.
  - A stat row that counts up, intro bento cards, feature cards and a banner.
  - How it works in 3 steps: the agent asks, we call you, it runs once with a receipt.
  - A scrolling row of app logos and the connect-by-call steps.
  - Risk tiers and a proof card, a statement, pricing, the FAQ accordion, and a gradient footer.
- **Dashboard (`/app`):**
  - **Desktop:** a sidebar (new task, nav with the waiting count, usage meter, account menu), a top bar (search and ⌘K, live status, Call me) and the content area.
  - **Mobile:** a top bar and a bottom tab bar with a centre button for a new task.
- **Dashboard pages:**
  - **Home:** a greeting and the composer; "Needs you" approvals; task threads with numbered steps; a side panel with the live call, today's stats, the week's chart and recent activity.
  - **Approvals:** Waiting / Decided / All tabs, search and a risk filter, plus a detail sheet with "Call me now" and "Cancel".
  - **Activity:** the full audit trail. Pages load as you scroll and only visible rows are drawn.
  - **Apps:** connected apps, and a catalogue grouped by area. Connecting offers three routes: sign in here, text me a link, or WhatsApp me a link. A sent link shows "waiting for sign-in" until it's used.
  - **Agents & keys:** one card per agent with its key prefix, allowed apps, usage and a pause switch. A new key is shown once, together with its MCP config.
  - **Account & billing:**
    - Profile, with a dialog to change the verified number.
    - Plan and billing: current plan, usage meters, payment method, invoices, and changing plan.
    - How we reach you: SMS or WhatsApp, receipts, quiet hours.
    - Your data: export, and delete account (you must type DELETE).
  - **Safety & settings:** the safety preset with what each tier means, pausing calls, SMS only, and the rules that never change.
- **Mobile app:** the same code installed as a PWA (`manifest.webmanifest`, standalone, shortcuts to Approvals and Apps). Push notifications and a service worker come with the backend work.

## Data layer (built for scale)
- Every screen talks to one `DataSource` interface (`apps/web/src/app/data/source.ts`). Today that is the in-memory mock (`mock.ts`), which adds realistic delays and a live simulator: calls come in and resolve, links are used, tasks progress.
- The HTTP source has the same shape, so switching to it needs no page rewrites.
- Caching and paging use TanStack Query. One live subscription refreshes the cached data and raises toasts.
- Long lists use `@tanstack/react-virtual`; the mock activity history has 640 events.
- Each page's code loads only when it is opened. Vendor code is split into react, motion, overlays and data bundles that the browser caches across pages.

## Keyboard and accessibility
- **Keys:**

  | Keys | Does |
  |---|---|
  | ⌘K / Ctrl+K | Command palette |
  | N | New task |
  | G then H/A/V/P/K/U/S | Go to a page |
  | ? | Shortcut list |
  | Esc | Closes any overlay and returns focus to what opened it |

- After a navigation, the new page's heading takes focus. There is a skip link on every page, and live regions announce calls and results.
- **Verified on Dec 21** with a headless-Chrome script:
  - 10 of 10 keyboard checks pass (skip link, palette, G-then-letter navigation, new task, Esc, tabs with arrow keys, menus by keyboard).
  - axe-core reports 0 violations (WCAG 2.0, 2.1 and 2.2 at A and AA, plus best practices) on all 10 pages and tabs.
- Reduced motion turns off every animation and shows the final state instead.

## Not done yet
- Swap the mock data for the HTTP source. Then build the server side of connect-by-link, plans and billing, and usage tracking.
- A service worker and push notifications for the PWA.
- Playwright tests for the checks above, run in CI.
- A dark theme: the tokens are ready for one, but it isn't designed yet.
