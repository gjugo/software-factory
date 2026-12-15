---
name: Software factory
description: The factory's single control surface; an inbox of decisions, not a board.
colors:
  accent: "#0f766e"
  accent-text: "#0f766e"
  accent-soft: "#e3f3f0"
  on-accent: "#ffffff"
  amber: "#a85507"
  amber-soft: "#fcf1df"
  red: "#b42318"
  red-soft: "#fdecea"
  green: "#157a3c"
  green-soft: "#e5f5eb"
  violet: "#5b3fd4"
  violet-soft: "#efecfd"
  agent: "{colors.violet}"
  agent-soft: "{colors.violet-soft}"
  bg: "#f4f5f7"
  surface: "#ffffff"
  surface-2: "#eef0f3"
  hover: "#e7eaee"
  line: "#e0e3e8"
  line-strong: "#cbd0d8"
  line-control: "#7f8693"
  text: "#10131a"
  text-2: "#434955"
  text-3: "#626977"
  term-bg: "#0d0e10"
  term-text: "#d6d8dd"
  term-dim: "#8b9099"
  term-tool: "#8cc4ff"
  term-error: "#ff8f86"
  term-system: "#b9a6ff"
typography:
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 650
    lineHeight: 1.35
    letterSpacing: "-0.01em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 650
    lineHeight: 1.5
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "tnum"
  body-strong:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 550
    lineHeight: 1.5
  section:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 650
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
  badge:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "11.5px"
    fontWeight: 500
    lineHeight: 1
  mono:
    fontFamily: "ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.55
rounded:
  2xs: "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  pill: "99px"
spacing:
  xxs: "2px"
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "30px"
    typography: "{typography.label}"
  button-hover:
    backgroundColor: "{colors.hover}"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "30px"
  button-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.red}"
    rounded: "{rounded.sm}"
  button-danger-hover:
    backgroundColor: "{colors.red-soft}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text-2}"
    rounded: "{rounded.sm}"
  button-small:
    height: "26px"
    padding: "0 8px"
  badge:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-2}"
    rounded: "{rounded.pill}"
    padding: "0 7px"
    height: "20px"
    typography: "{typography.badge}"
  badge-amber:
    backgroundColor: "{colors.amber-soft}"
    textColor: "{colors.amber}"
  badge-red:
    backgroundColor: "{colors.red-soft}"
    textColor: "{colors.red}"
  badge-green:
    backgroundColor: "{colors.green-soft}"
    textColor: "{colors.green}"
  badge-accent:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.accent-text}"
  badge-agent:
    backgroundColor: "{colors.agent-soft}"
    textColor: "{colors.agent}"
  queue-row:
    rounded: "{rounded.sm}"
    padding: "7px 8px"
  queue-row-selected:
    backgroundColor: "{colors.accent-soft}"
  list-row:
    rounded: "{rounded.sm}"
    padding: "8px 10px"
  list-row-selected:
    backgroundColor: "{colors.surface}"
  tab:
    textColor: "{colors.text-3}"
    height: "36px"
    padding: "0 10px"
  tab-selected:
    textColor: "{colors.text}"
  bordered-list:
    rounded: "{rounded.md}"
    padding: "9px 12px"
  terminal:
    backgroundColor: "{colors.term-bg}"
    textColor: "{colors.term-text}"
    typography: "{typography.mono}"
    padding: "12px 16px 24px 24px"
  input:
    backgroundColor: "{colors.surface}"
    borderColor: "{colors.line-control}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "8px 10px"
  menu:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
    padding: "4px"
  dialog:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "20px"
    width: "440px"
  toast:
    backgroundColor: "{colors.text}"
    textColor: "{colors.bg}"
    rounded: "{rounded.md}"
    padding: "10px 12px"
---

# Design System: Software factory

## Overview

**Creative North Star: "The Quiet Pro Tool, agent-native"**

A single-operator console built to the Linear/GitHub bar: cool slate surfaces, 1px hairlines, a 13px system-sans base, tabular numerals and sentence case everywhere. It is dense without being cramped, and it stays quiet so that the few things that need the owner stand out. Colour carries meaning, not decoration, and the page speaks in **two voices**: teal is the owner's (act here, selected, focus), violet is the agents' (what they say, and what they are doing right now). Amber, red and green report state.

Light and dark are both first-class: the tokens on `:root` are swapped wholesale under `prefers-color-scheme: dark`. A laptop in a lit room and a phone on the couch at night get the same hierarchy. Depth comes from two surface layers and hairlines; shadow is reserved for things that float.

**Key Characteristics:**
- Two voices (teal owner, violet agents), three state hues, everything else neutral.
- 13px base (14px on phones), weights 400 / 500 / 550 / 650, tabular numerals.
- 1px hairlines and 6px radii; pills only for badges.
- Drawn stroke icons from one inline SVG sprite (24-unit grid, 1.6 stroke, round caps and joins).
- Motion is state only, 150–220ms (`--dur-1` to `--dur-3` on `--ease`), and switches off under reduced motion. An agent thinking shows the three-dot typing indicator.

## Colors

Cool slate neutrals with a deep teal-green owner accent and a violet agent hue; every value has a dark-mode twin defined in the same file.

### Primary
- **Deep Teal** (`accent`): primary buttons, the selected tab underline, the focus ring, the brand mark. In dark mode it lifts to a bright aqua (#3cc4b3) with dark ink on it (#062520).
- **Teal Ink** (`accent-text`): links, and waits on the factory itself (listing files, finding uses, a preview starting, reading the pull requests from GitHub: `.cg-a.wait.own`, `.working.own`). Equal to the accent in light; brighter (#5fd3c3) in dark for legibility.
- **Teal Wash** (`accent-soft`): the selected queue row, the owner's chat bubble, text selection, the input focus halo.

### Secondary (state hues)
- **Amber** (`amber` / `amber-soft`): needs you, needs info, paused, dry run, preview starting.
- **Red** (`red` / `red-soft`): failing QA, blocked, errors, blocking findings, danger buttons.
- **Green** (`green` / `green-soft`): QA passed, merged, running, nothing needs you.
- **Agent Violet** (`agent`, `agent-soft`; `violet` / `violet-soft` are only the raw values behind them, and the stylesheet reads the agent names): every agent's voice and live work. The CEO's chat bubbles (violet wash, 2px violet edge), an agent's answer in Learn or Changes (2px violet edge), the busy dot in the agent strip, "Ana working", the doing-now glyph, the stage badges while an agent has the issue (Planning, Building, In QA, Fixing), live session and "N working" badges, the live dot on the Session tab, the summarising dot on Changes, the typing indicator while a model reads or draws, audits, the setup agent and the walkthrough guide (its marks, progress and step numbers). Each is the voice of an agent guiding the owner, never emphasis.

Dark-mode soft tints are the hue at 13–14% alpha over the surface, not separate hexes.

### Neutral
- **Page** (`bg`): the canvas behind panes.
- **Surface** (`surface`): top bar, agent strip, queue, detail pane, side panel, menus, dialogs.
- **Surface 2** (`surface-2`): the second layer: the pipeline list pane, neutral badges, code blocks, hovered rows.
- **Hover** (`hover`): hover fill on buttons and list rows.
- **Hairline** (`line`) / **Strong hairline** (`line-strong`): dividers and containers / button borders, off dots, scrollbar thumb.
- **Control edge** (`line-control`): the border of a text field, textarea or select, at 3:1 against the page so the field can be found (WCAG 1.4.11).
- **Ink** (`text`), **Ink 2** (`text-2`), **Ink 3** (`text-3`): titles, secondary prose, metadata and timestamps.
- **Terminal** (`term-*`): a dark-only palette for session output in both modes; tool calls blue, results dim, errors salmon, system lines lavender.

### Named Rules
**The State Only Rule.** Amber, red and green appear only when they report a state; violet only when an agent speaks or works. Nothing is coloured for emphasis or decoration.

**The Two Voices Rule.** Teal-green means "you: act here, or selected". Violet means "an agent: said this, or is doing this now". Never swap them, and never add a third. A screen has at most one primary button per action group.

## Typography

**Body Font:** system UI stack (-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif)
**Mono Font:** ui-monospace, SF Mono, Menlo, Consolas

**Character:** The platform's own sans at small, firm sizes, so it reads like a native tool. There is no display role; the largest text is the issue title at 18px.

Every size is a token: `--fs-2xs` 10.5, `--fs-xs` 11.5, `--fs-sm` 12, `--fs-md` 12.5, `--fs-base` 13, `--fs-lg` 14, `--fs-xl` 15, `--fs-2xl` 17, `--fs-3xl` 18 (px). xterm, Monaco and Mermaid read them too.

### Hierarchy
- **Headline** (650, 18px, 1.35, -0.01em, balanced wrap): the selected issue's title.
- **Title** (650, 15px): dialog titles and empty-state headings. The wordmark sits at 14px / 650.
- **Section** (650, 13px): block headings in the detail pane.
- **Body** (400, 13px / 1.5, tabular numerals): everything else; prose capped at 72–80ch. Row and queue titles use 550.
- **Label** (500, 12px): metadata, group heads (600), hints, agent strip, cost.
- **Badge** (500, 11.5px, line-height 1).
- **Mono** (12px / 1.5–1.55): terminal, code blocks, SHAs. 11.5px in the phone terminal.

### Named Rules
**The Sentence Case Rule.** All labels, tabs, buttons and headings are sentence case. No uppercase, no tracking for emphasis; agent names are capitalised words, not caps.

## Layout

A full-height app grid: top bar (48px), agent strip, attention queue, then a split of list (300–380px), detail (fluid) and an optional side panel (360px by default). Panes scroll independently; the body does not. An open issue can take the whole page in full screen (see Issue full screen).

- **Side panel width:** while docked and open, its left edge is the same resize `.grip` as Learn's (an 8px `col-resize` strip, a focusable separator with a 2px accent line on hover, focus and drag). Drag it, or use ←/→ on it (Shift for bigger steps), from 360px up to what leaves the detail 480px; double-click resets, and the width is remembered in this browser through reloads and closing the panel. The floating sheet below 1280px and over the Code view has no grip.

- **Attention queue:** the "Your turn" group sits above the split, capped at 30vh, and is not repeated in the list. Empty, it collapses to one calm line with a green check.
- **Pipeline list:** grouped In progress / Waiting to start / Done (last 5) on the second surface layer.
- **Agent strip:** the "agents N of 4" stepper heads the strip, divided by a hairline, next to the agents it counts.
- **Spacing:** a 2/4px base stepping 4, 8, 12, 16, 24 (with 6, 10, 14, 20 inside components). Panes pad 16px (top bar, queue) and 24px (detail); list rows 8px 10px.
- **Tap targets:** controls are 30px tall, 40px on coarse pointers (small buttons 26px / 34px).

**At 1279px and below** the side panel stops taking a column and becomes an overlay sheet from the right (380px, not resizable), sliding in with a shadow.

**At 767px and below** the layout shows one view at a time: the page scrolls, the top bar sticks, cost and timestamps hide (moved into the overflow menu), queue actions wrap to a full-width row of equal buttons, the detail becomes a full-screen view sliding in from the right with a back crumb and safe-area padding, the side panel goes full width, screenshots fall to two columns, and the body steps up to 14px.

## Elevation & Depth

Flat, with tonal layering. Panes sit on two surfaces (`surface`, `surface-2`) separated by 1px hairlines. Shadow appears only on things that float above the page.

### Shadow Vocabulary
- **Float** (`--shadow`: hairline ring + 2px and 10–12px soft drops; stronger in dark): menus, the confirm dialog, toasts, the overlay side panel.
- **Selected lift** (`--shadow-lift`): the selected list row and the pressed segment only, with a hairline border on the surface colour.
- **Pop** (`--shadow-pop`): the small toolbars that float over code (selection bar, *Ask*).
- **Over terminal** (`--shadow-over-term`): the jump-to-end pill on the dark terminal.
- **Focus** (`--focus`: 2px surface gap + 2px accent ring): every keyboard focus. Text inputs use an accent border with a 3px teal-wash halo (`--ring-input`) instead.

### Named Rules
**The Float Only Rule.** Surfaces at rest have no shadow. If it does not overlay other content, it gets a hairline, not a shadow.

## Shapes

Radii are tokens: `--r-2xs` 2px (bars and swatches), `--r-xs` 4px, `--r` 6px, `--r-md` 8px, `--r-lg` 10px, `--r-pill` 99px. Small, consistent corners: 4px on menu items, 6px (`--r`) on controls, rows, code blocks and screenshot frames, 8px on bordered containers (lists, criteria, findings, menus, toasts), 10px on the dialog and chat bubbles. Pills (99px) are only for badges; circles only for the 7px status dots and the 26px queue-row state icon. Containers are drawn with one 1px hairline, and lists inside them divide with hairlines rather than gaps.

## Components

### Buttons
Restrained and solid; label text, optional 14–16px leading icon, 6px gap.
- **Shape:** gently rounded (6px), 1px strong-hairline border, 500 / 13px, 0 12px padding.
- **Default:** surface fill; hover to the hover grey.
- **Primary:** accent fill and border with on-accent text; hover mixes 12% ink into the accent.
- **Danger:** red text on surface; hover to red wash with a reddened border.
- **Ghost:** transparent, ink 2; used for icon-only top-bar buttons (square at tap size).
- **Small:** 26px tall, 12px text, used inline in queue rows.
- **Disabled / busy:** 50% / 70% opacity; busy shows the progress cursor.
- **What it does:** every action on an issue has a tooltip saying what happens next (`actionHint`, one text per action).
  Where nothing hovers (`hover: none`), the detail pane lists *Send back*, *Retry QA* and *Try again* under the buttons,
  12px ink 2 with the name in ink: their names don't say whether a developer or QA works next. The list makes way while
  a note form is open: the pane's head doesn't scroll, so on a phone both would push the form's buttons off the screen.

### Badges
Pills, 20px tall, 11.5px / 500, soft tint with the hue as text; neutral is surface 2 on ink 2. May lead with a 7px dot (pulsing when live) or a 14px icon. Used for pipeline state, run state, finding scope and global flags.

### Queue row (signature)
One row per issue needing the owner: a 26px circular state badge (amber help, green check, red alert), the title (550, ellipsised; two lines on phone) over a 12px meta line, and the next actions inline at the right as small buttons. Hover to surface 2; the open issue is marked with the teal wash. Selecting it loads the issue in place.

### List row
Issue number (ink 3, 12px), a two-line-clamped title (550) and a state badge, then a meta line joined by middots (agent working, repos, PRs, QA result). Transparent at rest, hover grey, selected = surface fill + hairline + selected lift.

### Tabs
36px (44px in the side panel), 500 / 13px, ink 3; hover and selected go to ink, selected carries a 2px accent underline over the hairline. Tabs may carry a small badge count.

The issue view's tab bar ends in a small ghost icon-only **Full screen** toggle (corner-arrows glyph; *Exit full screen* with the arrows turned inward while on), outside the tablist so it stays put while the tabs scroll sideways; the hairline runs under both.

### Issue full screen
The toggle lifts the issue view (header, actions, tab bar and the active tab, Session's termbar and terminal included) over the whole page: the top bar, agent strip, queue, list and docked side panel go under it; an overlay side sheet, the floating *Ask about selection*, menus, dialogs and toasts stay above. On 768px and up, the header, tab body, termbar and composer sit in a centred 1240px column (24px gutters below that); the terminal's dark band runs edge to edge and refits to the new size, and again on the way out. On phones, where the issue view already fills the screen, full screen folds the header to the title on one line (15px, ellipsised) and the actions, dropping the meta and why lines. Tabs switch as usual inside it. Esc closes the innermost thing first: an open menu, the floating Ask (and its selection), the overlay side sheet, then full screen; a dialog or a focused text field keeps its own Esc. Leaving keeps the tab, keeps the passage you were reading at the top of the pane and puts focus back on the toggle. It lives in memory only: a reload, or leaving the issue, never comes back to it.

### Bordered lists: link list, criteria list
An 8px hairline container with hairline-divided rows. Link list rows are 9px 12px with a hover tint when clickable. Criteria rows are an 18px icon column (green check / red cross) and the criterion in 550, with a 12.5px ink-3 explanation beneath.

### Open questions (Plan tab)
A hairline list (8px container, rows divided by hairlines) of the planner's questions, above the plan while it waits
for the owner. Each row: the number in ink 3 and the question in 550, why it is asked in 12.5px ink 3, then its
options as full-width radio rows (6px radius, strong hairline; a 14px ring that fills to a 4px accent ring, the letter
in 650 ink 3). The picked row takes the owner's teal: accent border and teal wash. The planner's recommendation carries
a violet "Recommended" badge (the agent's voice) and starts picked; "Let the planner decide" is the last row. A
one-row textarea under the options takes the owner's own words. Below the list: an optional note and one primary
**Send answers**. Rows stretch to 640px; on phones the body drops its indent.

### Comments on the plan (Plan tab)
Selecting text in a plan under review shows one popover by the selection's end (the Changes view's select-to-ask
button, as a pair): **Ask** and **Request change**, divided by a hairline. Either opens the composer in a review bar
stuck to the foot of the tab (surface, hairline top, a soft upward shadow; flush with the pane's bottom edge): "Ask
about" / "Request a change to" in 600, the passage in ink 3 behind a 1px teal rule, a textarea, small primary **Add
comment**, ghost Cancel, and the ⌘↵ / Esc hint. Pending comments' passages are marked in the plan with a teal wash
and a 1px teal underline (the owner's voice; the CSS Highlight API, so the plan's markup is untouched). The bar's
foot: a disclosure "2 comments on plan v3" that opens a hairline list (a teal Question or grey Change badge, the
passage clamped to two lines, your words, ghost edit / remove), and primary **Send review**; with open questions it
reads **Send answers and 2 comments**, the same as the questions panel's button. After the next version, "Your
questions on v2" lists each passage, your question, and the planner's answer on the violet wash with its 2px violet
edge (the agent's voice); none given: "No answer in this version." on surface 2.

### Plan routing
Who asked for the plan sits as a hint under the plan's heading in Overview and the Plan tab, until it is approved:
"The CEO asked for a plan first: <its reason>.", "You asked for a plan first." or "The plan label on the issue asks for
a plan first." The detail pane's actions add a default **Build without plan** (Planning, Plan review; it asks first,
saying a written plan is set aside) and **Plan first** with the plan icon (Ready, Blocked; no pull requests yet).
Neither shows in queue rows, on a phase issue or on a plan built in phases.

### Phases
A plan built in phases sits in its own column, **In phases** (violet: agents are building it), listed under In
progress. Its Overview opens with a **Phases** block: "1 of 3 merged" in ink 3 beside
the heading, a hint that each phase is its own issue and that this one closes when all are merged (closed before
that, its open phases close with it), then the **build order** diagram. Its **Close issue** confirm adds a paragraph naming the open
phases that close with it. Its Plan tab's status says "Built in 3 phases, one issue each: see Overview."
A plan built together adds, under Phases, a **Feature branch** block (no Pull requests block: it lists them): the
branch in mono (ink 2, wrapping anywhere), then a linklist row per repo with the repo name (550 weight, a 9ch column)
and, in 13px ink 2, the PR link ("draft PR #102" until every phase has landed), its commits ahead of the default
branch and when the default branch was last merged in, separated by dots; a repo with nothing landed reads "nothing
landed yet" in ink 3. **Try it locally** follows (before the Plan block) once a phase has landed, its hint "Runs every
phase landed so far (1 of 3) from each repo's feature branch…". While the plan is In phases, the preview box ends,
under a hairline, with **Found a problem in the preview?** (strong label, a hint that it goes back as a fix on the
feature branch), a two-row textarea and a **Send back a fix** button beside it (stacked full width on phones); an empty
note is refused with a toast. The header has no Send back or Retry QA for it meanwhile. A phase
issue's Overview opens
with **Phase 2 of 3** and "Part of **#41 Title**" (an accent link to the plan's issue) and that it builds that phase
only.

The Feature branch rows' last part says how the repo stands with the default branch, which the factory merges in
while the feature is open: "main merged 12m ago", "conflicts with main: being fixed" in red (without "being fixed"
when no fix is under way), "could not merge main in" in amber (the error on hover), or "deleted: no commits of its own"
after the merge; nothing before the first merge.

### Build order
The phases of a plan, top to bottom, under Phases in Overview and, before approval, in the Plan tab. A phase sits one row
below the last phase it waits for; phases that can run at the same time sit side by side or have no line between them. A
node is 84px tall, an 8px hairline box up to 288px wide: "Phase 3" and `#143` in 12px, the state badge at the right, the
title in 550 on up to two lines; it opens the phase's issue. Its edge and wash take the state's hue: green landed or
merged, violet while an agent has it (the badge's dot pulses while a session runs), amber needs you, neutral ready. A
phase waiting its turn is neutral with a dashed edge and reads "Waiting": the board's red Blocked would report a problem.
Lines are 1.5px in the control edge colour and turn green once the phase they come from is done; the arrowhead turns green
when nothing is waited for any more. Before approval every node is neutral and has no badge. A node under 200px wide
drops its `#143`; below 164px a phase the diagram scrolls sideways in its own box.

### Plan document
The plan's markdown at a 76ch measure, with the wide parts (tables, code, diagrams) taking the pane's width. Section
headings are 13px / 650. Task lists show a 13px square in the control edge colour (green with a white check when
done). Tables sit in an 8px hairline container with a surface-2 header row and hairline-divided rows. Mermaid
diagrams render in the same tokens as the Changes view's diagrams, in an 8px hairline frame, at their own size up to
the pane's width; one that fails to draw shows its error and its source.

### Finding disclosure
A hairline `details` box per finding: the summary shows a chevron (rotates 90 degrees open, 150ms), badges for severity and scope, and the title; the body indents to align under the title and holds prose and mono code blocks on surface 2.

### Terminal
Session output on the dark terminal palette in both modes, 12px mono, with a termbar above: run picker, a Terminal / Activity segmented control, live or finished badge, the doing-now line, and ghost Finder / Terminal app buttons pushed right (labels drop on phones). Terminal is xterm.js themed from the `term-*` tokens; under it a message composer (one-row textarea + primary Send) while the session is live, or a hairline-topped read-only note once it ended. Activity is the hook log: tool calls blue, results dim, errors salmon, system lavender, the owner's messages bold ink. A small "Latest" button floats bottom-right when the user scrolls away from the tail.

### Segmented control
A 2px-padded group on surface 2 with a hairline; 24px (32px coarse) buttons in 500 / 12px ink 3; the pressed one lifts to surface with a hairline ring and the selected-lift shadow.

### Doing now
One line: a small activity glyph in agent violet (an alert glyph and amber when the agent waits on the owner), the current step in 12px mono with an ellipsis, then its age in ink 3. Under a list row it indents to the title; in the detail header it is prefixed with the agent's name.

### Project switcher
The wordmark slot in the top bar is a ghost button: the brand mark, the current project's name (ellipsised, at most
45% of the bar) and a chevron rotated down. It opens a native popover anchored top-left (240px): a "Projects" label in
12px ink 3, one row per project (a check on the current one, in 550; an amber count badge when something needs the
owner there, else a violet live badge with the number in progress), a hairline, then New project (Mac only) and
Project settings. Switching loads the page for that project: every stream starts over.

### Forms: New project and Project settings
They open in the detail pane like Pull requests, as a single column capped at 760px. Fields stack label (12px / 550,
ink 2) over control over hint (12px ink 3), 18px between fields; two short fields share a row from 440px up. The
repository picker is the bordered picker list (checkbox, name over a one-line ink-3 description, "private · main" on
the right) under a filter input with Refresh; picked repositories follow as a bordered list, each with a mono input
for the owner's checkout (prefilled when found). Issues are two radio choices with a hint each; layout is a select.
The label hides in a chevron disclosure. One primary action at the end, with a hint saying what happens next.

### Run setup review
While the setup agent talks, Settings is in terminal mode: the header carries a violet live "Setup agent" badge, the
instruction and a small danger Stop. Afterwards it is a document: "Proposed run setup" with an amber "not saved"
badge, the agent's summary as prose, validation problems as a red-wash list, a bordered key/value summary (12px ink-3
terms, mono values) of services and ports, install, start, stop, database, config files, environment and blocked
hosts, then the editable JSON (mono textarea, 260px tall) and the QA brief and security notes side by side. Save run
setup is the primary; Talk it over again and Discard follow. A project without a run setup leads with Start the setup
agent and keeps the editor behind "Write it by hand". Remove sits last in a bordered row with a danger button.

### Changes view (diff digest)
An issue's **Changes** tab (after Overview, badge = group count, live dot while summarising) and the **Pull requests** view (overflow menu; `#pr/owner/repo/N` for a PR written by hand). Top to bottom: a stats line (PR links, files, green `+` / red `−` counts, age, a Unified / Split segmented control shown from 1024px, *Summarise again*); a What / Why / How definition list (12px ink-3 terms in a 40px column, body text in ink; stacked on phones); **Look closely** as a criteria list with amber alert icons, a mono `repo/path:line` and a small *Show* button that scrolls to the hunk and rings it in accent for 1.2s; with several pull requests, **How it was built** (an ordered list of up to six steps, each led by small PR chips that scroll to and flash the PR's row) and a row per pull request (bold `repo #N`, title, a state badge when not open, what and why, *Review changes* and a ghost GitHub link on the right; on a hand-written parent PR its children instead, each with a muted "found by" note, a ghost remove button and a field to add one, shown even before the first summary) with *Ask about the whole change* under them; then a **Changes** heading (group count, reviewed count) over one hairline `details` per group: chevron, 13px title, kind badge, risk badge, and a *Mark reviewed* toggle (green wash when pressed; a reviewed group folds and its title drops to ink 3). Inside: Why / How; the group's questions (each a 12.5px "You" line with a mono accent link to the code asked about and any selected lines in a left-ruled mono block, the answer on surface 2 as rendered markdown, the violet typing indicator "Reading the code…" while it waits), ghost *Explain more simply* / *Ask about this* buttons and, when open, a textarea with *Ask* (⌘↵) and *Cancel*; the files in 12px mono (six shown, the rest folded), up to three key hunks, the other hunks folded and drawn only when opened. Each hunk's `@@` row carries a small *Ask* button, and selecting lines in a group's diff floats an *Ask about selection* button (surface, hairline, float shadow) by the last selected line; side by side, a drag stays in the column it starts in. **Not worth reading** folds lockfiles, generated, binary, moved (dimmed) and whitespace-only changes. On a Needs-you issue that passed QA, a box with the reviewed count, *Approve and merge* and *Send back* closes the view.

Hunks: a 6px hairline frame; a surface-2 file bar (repo badge, middle-ellipsised mono path, new/deleted/renamed badge, counts, ghost GitHub link); the model's one-line note with a chat glyph; a fixed-layout 12px mono table with 46px line-number columns (one column for a new or deleted file; 36px on phones), added rows on green wash, removed on red wash, the `@@` line on surface 2, wrapping long lines. Full-width 24px surface-2 rows expand context 20 lines at a time or show a hunk cut at 40 of its lines. Model prose is escaped; its backtick spans render as code on surface 2.

**Syntax colours** (`--syn-*`, a code palette like `term-*`, both schemes, readable on the surface and on the green/red washes): keyword red (`#cf222e` / dark `#ff7b72`), string navy (`#0a3069` / `#a5d6ff`), comment grey italic (`#59636e` / `#8b949e`), number, attribute and variable blue (`#0550ae` / `#79c0ff`), function and section violet (`#8250df` / `#d2a8ff`), type and built-in brown (`#953800` / `#ffa657`), tag green (`#116329` / `#7ee787`). They colour code only, never UI. highlight.js (`@highlightjs/cdn-assets`, common languages) is served from the factory's `node_modules` like xterm.js; each side of a hunk is highlighted as one block so multi-line comments and strings colour correctly, and a diff stays plain until it loads.

Diagrams: *Draw a diagram* (a graph glyph) sits with *Explain more simply* and *Ask about this*. It opens an 8px hairline panel under the questions: a head with a Structure / Dependencies / Calls / Flow segmented control, a 12px hint naming the suggested view, and a ghost close; then the Mermaid canvas (fitted to the width but never below 640px, scrolling inside a 72vh frame; *Full size* shows it at its own width), the model's one-sentence note in ink 2, and a hairline-topped foot: a legend of only the states drawn (new on green, changed on amber, removed on red dashed, each a 14% mix of the hue into the surface, so nodes stay opaque in both schemes; *Not found in the code* as a dashed line), the part count, and ghost *Full size*, *Copy Mermaid*, *Draw again*. Mermaid draws with the `base` theme from the live tokens (surface nodes, strong hairline borders, ink-3 links, 12px system sans) and again when the scheme changes. A node in the diff is a button (pointer, focusable, 2px stroke on hover, a title with its file and line) that jumps to its hunk like *Show*. Waiting reads "Reading the code to draw …" with the live dot.

### Code view (explorer)
Opened from the overflow menu (`#code/<repo>/<path>[:line]`). The issue list and the detail's head give way to three columns of their own: the **file tree** (240–300px, surface 2), the **editor** (fluid) and **Learn** (360px by default; drag its left edge, or focus the edge and use ←/→, to widen it up to what leaves the editor 360px; double-click resets; the width is remembered in this browser). The CEO side panel floats over it as a sheet when opened, so it never takes a column from the code.

- **Tree:** a back crumb (*All issues*) and a refresh, a *Find a file* input (the text-input style), then 26px rows (36px coarse) indented 14px a level: a chevron that turns 90°, a folder or file stroke icon, the name; a folder holding one folder shows as one row (`src/components`). The tree is one Tab stop (the open file's row, else the first); the arrows move within it. Repo rows are 600 ink with the default branch in 11.5px mono ink 3 at the right. The open file is marked with the teal wash. Typing turns the tree into a flat list of matches: the name with the match in accent 600, its folder in 12px ink 3, ellipsised from the left. Arrow keys move, open and close as in an editor.
- **Tabs:** a 34px strip (40px coarse) on surface 2 above the editor bar, one tab per open file, hairline-divided, at most 240px: a file stroke icon (the graph glyph while the tab shows a diagram, the live dot while something is on its way in it, the alert glyph for a file that can't be shown), the name in 500 / 12.5px, and its folder in 11.5px ink 3 when two tabs share a name. At rest ink 3; hover grey; the shown tab takes the editor's surface and ink, joined to the bar below, with a 2px accent rule on top and the icon in accent. The preview tab (opened from the tree) sets its name in italics and is replaced by the next file from the tree; double-click or working in it keeps it. A 20px ghost × (28px coarse, always shown on touch) appears on hover and on the shown tab; a middle click also closes. The strip scrolls sideways without a scrollbar (the wheel scrolls it), ← and → move between tabs, and the list is remembered in this browser.
- **Editor bar:** 40px, the path in 12px mono ink 3 with the file name in ink 600 (only the name on phones), *Pick a file* in plain 13px sans ink 3 while none is open, ghost *Copy the path*, and *Learn* with the thread count below 1280px.
- **Editor:** Monaco 0.58.0, read-only, themed from the tokens (`--syn-*` for code, the surfaces for the gutter and line highlight, a teal selection), 12.5px mono on 19px lines, sticky headers, a minimap from 900px. Its own checks are off: a viewer never marks code red.
- **Selection bar:** selecting code (with the mouse, keys or touch, not when a link shows lines) floats a small toolbar under its end: *Ask…* and *Teach me*, 12px accent on the surface with the float shadow, 26px (36px coarse). The editor's context menu has the same two.
- **No toggle spends money.** Switching to *Diagram*, to another lens, or pressing *Key parts* only shows what is there; a view never drawn shows its *Draw …* button, and Key parts never found opens its tab on *Find the key parts*. Only a button that names the work (*Draw*, *Find the key parts*, *Write it*, *Ask*, *Teach me*, Diagram on a selection) starts a model run.
- **Key parts:** a ghost *Key parts* toggle in the editor bar (a gutter-bar-and-lines glyph; icon-only on phones; `aria-pressed`, the teal wash when on). On, Monaco marks each part: a CodeLens line above it in 11.5px system sans, accent ink, saying what it does (click opens the part in Learn); a 3px accent bar in the line-decoration gutter down the part; a 7% accent wash on its first line; an accent mark in the minimap and the overview ruler; and a hover with the name, kind, what, *Why it's there* and the concept. All of it plain text: model text is escaped for Monaco's markdown and can't draw its icons.
- **Key parts tab:** the file's summary in ink, *Built with* and the stack as badges, then a hairline-divided list (no cards): a head button (a 3×14 accent swatch matching the gutter bar, the name in 12.5px mono 600, the kind in ink 3, *lines 23–37* in accent mono at the right) that selects the part in the editor; the what in ink 500; the why in ink 2; a ghost *Teach me <concept>* that teaches on the part's lines. The part opened from the editor gets the teal wash. Before the first press it explains itself with a primary *Find the key parts*; waiting reads "Reading the file to find its key parts…" with the live dot; a failure is a red note and *Try again*. A foot: *Each part is checked against the code's lines* and a ghost *Look again*.
- **Code / Diagram:** a segmented control in the editor bar (the code glyph and the graph glyph, labels hidden on phones). *Diagram* lays the Changes view's diagram panel over the editor, full height and without its frame: the head (Structure / Dependencies / Calls / Flow, a teal-wash pill *lines 65–77* with a close when a selection is drawn, *Suggested for this file*), the canvas scrolling in the body, the note, and the foot pinned at the bottom (a legend: *This file* or *The selected lines* on a 12% accent mix, *Not found in the code*; the part count with *click one to open it*; *Full size*, *Copy Mermaid*, *Draw again*). Nodes of the open file take the teal wash; every node with a file is a button that opens it at its line (the open file switches back to Code with the lines selected). The selection bar and the editor's menu gain *Diagram*. Opening a file shows its code.
- **Used in tab:** "Imported by 3 files in web." in ink, then an example: an 8px hairline box with a surface-2 head (*An example*, the file and line as an accent mono link at the right), the code in 12px mono with the use's line on the teal wash, and a hairline-topped ghost *Ask how it's used here*. Then a hairline-divided list (no cards): the file name in 12.5px mono 600, its folder in 12px ink 3 ellipsised from the left, *15 uses* (or *passes it on* for a re-export) at the right; under it up to five lines, each a link with its number in accent tabular mono and the code in 11.5px mono ink 2, one line each. A file nothing imports says why (a route file a framework finds by name, a REST resource, a test) with a default *Draw its …* button for the diagram that shows how it is reached. A foot in 11.5px ink 3 says it was found without a model.
- **Learn:** a 40px head of tabs (*Key parts*, *Used in*, *Questions* and *Walkthroughs*, each with its count, the issue tabs' style at 8px side padding; when the column is too narrow the strip scrolls and its cut edge fades out), the tab's body, and on *Questions* a composer pinned at the bottom: an *About lines 39–62* chip when a selection is attached (ghost close asks about the whole file instead), a two-row textarea, primary *Ask*, default *Teach me*, and *⌘↵ asks*. Empty, it says what Ask and Teach me do. Questions and answers reuse the Changes view's thread (`cg-q`, `cg-a`); a `file:line` in an answer that names the open file is an accent mono link that selects those lines.
- **Lesson card:** an 8px hairline box: a teal-wash head with the glyph, the concept in 13px 650 and a kind badge on the surface; then hairline-divided sections with 12px ink-3 600 labels: *In plain words* (plus the analogy in ink 2), *In this file*, *Example* (a 12px mono block on the surface with a hairline, highlight.js colours, a one-line note in ink 2) and *Official docs* (external-link icon, the title in 500 accent, the host in ink 3; *Couldn't check this link just now* under one that didn't answer).
- **Walkthroughs:** violet is the tour's hue, so its marks never read as Key parts' teal. A ghost *Walkthroughs* button in the editor bar (the plan glyph; violet wash while one is open) opens the Learn column's fourth tab. **List:** written ones first, then the ones still to write. *Walkthroughs of* and a repo select, a one-line lede in ink 2, then a hairline-divided list (no cards): a 14px status circle (hollow; half violet once started; dashed violet while writing; the green check-circle when done), the title in 600 / 13px, the blurb in 12px ink 2, and at the right *9 steps*, *3 of 9*, *Done* (12px ink 3, tabular) or a default *Write it* button; *Writing…* with a violet live dot; an amber *Code changed* badge; a failure in red under the blurb with *Try again*. A written one is a whole-row button. **Player:** a sticky head (ghost *All walkthroughs*, the title in 650 / 15px, *Step 3 of 9* beside a 3px violet bar, an amber *changed since* note with *Rewrite*, and a fold *All steps*: 28px rows with an 18px numbered disc, violet for the current, a green check for seen). The step: the path as a violet 12px mono button (a folder, file or code glyph; *· lines 23–37* in ink 3) that shows it again, the title in 650 / 14px, what the mentor says in ink (the answers' markdown, `file:line` links), *Look for* bullets with violet markers, and *Official docs: <concept>* in the lesson's link list. A sticky foot: ghost *Back*, ghost *Ask* (attaches the step's lines to Questions), ghost *Show me* below 1280px (closes the sheet), and primary *Next* (its tooltip names the next step) or *Finish*. The end: *You’ve finished <title>* with the green check, *What to remember*, *Try it yourself* (numbered, each with its file as an accent mono link that wraps anywhere rather than widen the column), *Back*, *Start again* and primary *All walkthroughs*. **In the editor:** a lines step gets a 3px violet gutter bar and a 7% violet wash down the whole range, a violet mark in the minimap (35%) and overview ruler (60%), quieter than the wash so a long step isn't a slab, and a CodeLens *Step 3 of 9 · Title* above it (a file step: above line 1); it opens in the preview tab and scrolls near the top. A folder step closes the file and lays a **folder overview** over the editor area: *Step 3 of 9 · Title* in 12px violet, the folder in 17px mono with a violet folder glyph, then hairline rows (a glyph, the name in 600 mono, what it holds in ink 2) that open the file or show the folder in the tree, where the folder takes the teal wash. On phones the overview's rows also sit in the step.
- **Below 1280px** Learn becomes a 380px sheet from the right (float shadow, 200ms), opened by *Learn* or by asking. **Below 768px** the view shows the tree until a file opens, then the file with a *Files* crumb back; Learn goes full width.

### Side panel
CEO, activity, sessions and security tabs, a scrolling body and a chat composer. Chat bubbles are 10px-rounded; the owner's sit right on the teal wash, the CEO's left on the violet wash with a 2px violet edge. Activity and run rows are hairline-divided grids.

### Plan mode (CEO chat)
The composer's foot holds a **Chat / Plan** segmented control (⇧⇥ in the textarea switches), a one-line 11.5px hint and
the primary button, which reads **Plan it** in Plan mode, where the textarea keeps an accent border. A plan request's
bubble carries a small teal **Plan** badge. Under it, an 8px hairline card: while the CEO drafts, a dashed violet card
with the typing dots ("The CEO is reading the code…"); then the title in 650, the question count and the CEO's one-line
summary in ink 2, and a small primary **Answer questions** (**Continue, 2 of 5** or **Review and file** once started,
with a ghost **Discard answers**); once filed, a green check and "Filed as #N · Planning" linking to the issue. A
ghost **Drop request** sits at the right of the card's actions (and of the drafting card), asks first, and leaves an
ink-2 line with an x: "Dropped: no issue was filed".

The wizard is a native `dialog` (600px, 10px radius, float shadow; full screen on phones): a head with the title in
650 / 15px, a ghost close, and *Question 2 of 5* beside a 3px teal progress bar (the owner's progress, so teal); one
question per step in the Open questions row (question at 15px, options as full-width radio rows, the violet
Recommended badge, *Let the planner decide*, a box for your own words); a hairline foot with ghost **Back**, a hint
(⌘↵ next · Esc keeps your answers) and primary **Next** / **Review**. The review step shows the request, a hairline
list of each question with its answer in ink 2 and a ghost **Change**, an optional note, and primary **File for planning**.

### Attachments (CEO chat)
The composer's foot gains a ghost icon-only **paperclip** ("Attach files", the switch's height) right after the Chat /
Plan switch; it opens the file picker (png, jpg, gif, webp, txt, md, json, csv, log, pdf). Files dropped on the
composer and images pasted into the box (named `pasted-1.png`, …) join them too. While files are dragged over it the
composer gets a 1px dashed accent outline and the hint reads "Drop to attach" in accent. On touch screens the hint
drops "⇧⇥ mode" and keeps "⌘↵ sends"; the paperclip's tooltip names drop and paste, as the 360px panel has no room
for it in the hint.

Pending files are **chips** in a wrapping row above the textarea (6px gap): 32px high, surface 2 with a hairline and
the 6px radius; a 28px thumbnail with a 4px radius for an image (a document icon in ink 3 otherwise), the name in 12px
ink (ellipsised at 160px), the size in 11px ink 3, and a ghost icon-only x ("Remove <name>"). No files, no row. While
the message sends, Send is busy, the chip row dims to 55% and its x buttons and the paperclip are disabled.

The **error line** sits between the chips and the textarea: 12px red text with the alert icon (`role="alert"`), never
a toast. It shows the browser's quick check (the type, more than 10 files, over 20 MB in all; the rejected files are
not added) or the server's 400 (the content check), keeps the text and the chips, and stays until the next change to
the files or the next send.

**Pending chips are not kept across reloads**: only the text draft is, as before. A reload drops them.

Under a sent bubble's text, an **attachment row** (8px gaps, right-aligned under your own bubbles): images as 72×54
thumbnails (cover, 6px radius, hairline, surface 2 behind; a broken one shows its name in 10.5px ink 3), other files
as 30px chips on the page background with a hairline and 6px radius (document icon, name ellipsised at 180px, size in
ink 3). Each opens the file in a new tab (an image full size; a PDF downloads). A message of files alone shows the
row without a bubble. Light and dark use the same tokens; nothing new is hard-coded.

### Inputs
Textarea, select and text fields share the button's radius on the surface, with the `line-control` border; focus turns the border accent with a 3px teal-wash halo.

### Menu, confirm dialog, toasts
The overflow menu is a native popover anchored under the top bar: 8px radius, 4px padding, float shadow, full-width 13px items with icons. The confirm dialog is a native `dialog` (max 440px, 10px radius, 20px padding, 15px title, actions right-aligned with the primary last) over a 40% dark backdrop. A confirm with a choice to make (Approve plan for a plan of two or more phases: **Together on a feature branch**, recommended and preselected, or **Each phase on its own**) widens to 540px and shows the choices as option cards: the open questions' radio rows (strong hairline, 6px radius, 12px × 14px padding, a 550-weight label with an accent `recommended` badge, a 13px muted detail naming the feature branch in mono), the picked one in accent-soft with an accent border. The same dialog asks which tests run in every round, with the same cards holding a checkbox each (the gate's name, its repos and how long it last took); an issue's Overview repeats them under **Tests in every round**, where a click saves at once. A gate left for later shows in the QA tab with a muted minus and when it will run, and the Gates heading counts them in amber beside passed. On phones that dialog is a bottom sheet (full width, top corners rounded, safe-area padding) with full-width stacked buttons, the primary on top. Toasts stack bottom-centre (max 480px) as inverted ink-on-page cards that rise 8px in 200ms.

### Motion
State only: button colour 150ms (`--dur-1`), chevron 150ms, side sheet 200ms (`--dur-2`), phone detail slide 220ms (`--dur-3`), the walkthrough progress bar 300ms (`--dur-4`), all on `--ease` (`cubic-bezier(.2, .8, .2, 1)`). The live dot pulses on 1.8s. While a model reads, answers or draws, its wait shows the typing indicator: three 6px violet dots fading in turn over 1.2s (`.dot.typing`); the factory's own lookups (listing files, finding uses) keep the teal pulse (`.cg-a.wait.own`), and its own status text stays teal (`.working.own`). Under `prefers-reduced-motion` all transitions, the pulse and the typing dots stop.

## Do's and Don'ts

### Do:
- **Do** take every colour from the `:root` tokens so the dark scheme follows for free.
- **Do** keep state hues for state, as a soft tint with the hue as text.
- **Do** draw icons as strokes in the inline sprite (24-unit grid, 1.6 stroke, round caps), at 16px or 14px.
- **Do** separate with 1px hairlines and the second surface, and keep shadow for floating layers.
- **Do** give every control the tap-size token, so coarse pointers get 40px.
- **Do** show the next action next to the thing that needs it.

### Don't:
- **Don't** add a third voice or colour anything for emphasis; don't use violet for the owner's actions or teal for an agent's work.
- **Don't** use uppercase labels, letter-spaced captions, or kickers over headings.
- **Don't** use emoji or text glyphs as icons.
- **Don't** put shadows on resting cards or rows (only the selected row's 1px lift).
- **Don't** animate anything that is not a state change, or exceed about 220ms.
