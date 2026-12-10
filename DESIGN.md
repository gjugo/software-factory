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
  violet: "#6b3fc9"
  violet-soft: "#f0ebfc"
  bg: "#f6f6f7"
  surface: "#ffffff"
  surface-2: "#f0f0f2"
  hover: "#ebebee"
  line: "#e3e3e7"
  line-strong: "#cfcfd5"
  text: "#18181b"
  text-2: "#4b4b53"
  text-3: "#6a6a73"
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
  badge-violet:
    backgroundColor: "{colors.violet-soft}"
    textColor: "{colors.violet}"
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

**Creative North Star: "The Quiet Pro Tool"**

A single-operator console built to the Linear/GitHub bar: cool neutral surfaces, 1px hairlines, a 13px system-sans base, tabular numerals and sentence case everywhere. It is dense without being cramped, and it stays quiet so that the few things that need the owner stand out. Colour carries meaning, not decoration: one teal-green accent for primary action, selection and running work, and four state hues (amber, red, green, violet) used only for state.

Light and dark are both first-class: the tokens on `:root` are swapped wholesale under `prefers-color-scheme: dark`. A laptop in a lit room and a phone on the couch at night get the same hierarchy. Depth comes from two surface layers and hairlines; shadow is reserved for things that float.

**Key Characteristics:**
- One accent, four state hues, everything else neutral.
- 13px base (14px on phones), weights 400 / 500 / 550 / 650, tabular numerals.
- 1px hairlines and 6px radii; pills only for badges.
- Drawn stroke icons from one inline SVG sprite (24-unit grid, 1.6 stroke, round caps and joins).
- Motion is state only, 150–220ms, and switches off under reduced motion.

## Colors

Cool, slightly blue-grey neutrals with a deep teal-green accent; every value has a dark-mode twin defined in the same file.

### Primary
- **Deep Teal** (`accent`): primary buttons, the selected tab underline, the focus ring, the running dot, the brand mark. In dark mode it lifts to a bright aqua (#3cc4b3) with dark ink on it (#062520).
- **Teal Ink** (`accent-text`): links and "working" text. Equal to the accent in light; brighter (#5fd3c3) in dark for legibility.
- **Teal Wash** (`accent-soft`): the selected queue row, the owner's chat bubble, text selection, the input focus halo.

### Secondary (state hues)
- **Amber** (`amber` / `amber-soft`): needs you, needs info, paused, dry run, preview starting.
- **Red** (`red` / `red-soft`): failing QA, blocked, errors, blocking findings, danger buttons.
- **Green** (`green` / `green-soft`): QA passed, merged, running, nothing needs you.
- **Violet** (`violet` / `violet-soft`): the CEO and audits.

Dark-mode soft tints are the hue at 13–14% alpha over the surface, not separate hexes.

### Neutral
- **Page** (`bg`): the canvas behind panes.
- **Surface** (`surface`): top bar, agent strip, queue, detail pane, side panel, menus, dialogs.
- **Surface 2** (`surface-2`): the second layer: the pipeline list pane, neutral badges, code blocks, hovered rows.
- **Hover** (`hover`): hover fill on buttons and list rows.
- **Hairline** (`line`) / **Strong hairline** (`line-strong`): dividers and containers / control borders, off dots, scrollbar thumb.
- **Ink** (`text`), **Ink 2** (`text-2`), **Ink 3** (`text-3`): titles, secondary prose, metadata and timestamps.
- **Terminal** (`term-*`): a dark-only palette for session output in both modes; tool calls blue, results dim, errors salmon, system lines lavender.

### Named Rules
**The State Only Rule.** Amber, red, green and violet appear only when they report a state. Nothing is coloured for emphasis or decoration.

**The One Accent Rule.** Teal-green means "act here, selected, or running". A screen has at most one primary button per action group.

## Typography

**Body Font:** system UI stack (-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif)
**Mono Font:** ui-monospace, SF Mono, Menlo, Consolas

**Character:** The platform's own sans at small, firm sizes, so it reads like a native tool. There is no display role; the largest text is the issue title at 18px.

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

A full-height app grid: top bar (48px), agent strip, attention queue, then a split of list (300–380px), detail (fluid) and an optional side panel (360px). Panes scroll independently; the body does not.

- **Attention queue:** the "Your turn" group sits above the split, capped at 30vh, and is not repeated in the list. Empty, it collapses to one calm line with a green check.
- **Pipeline list:** grouped In progress / Waiting to start / Done (last 5) on the second surface layer.
- **Agent strip:** the "agents N of 4" stepper heads the strip, divided by a hairline, next to the agents it counts.
- **Spacing:** a 2/4px base stepping 4, 8, 12, 16, 24 (with 6, 10, 14, 20 inside components). Panes pad 16px (top bar, queue) and 24px (detail); list rows 8px 10px.
- **Tap targets:** controls are 30px tall, 40px on coarse pointers (small buttons 26px / 34px).

**At 1279px and below** the side panel stops taking a column and becomes an overlay sheet from the right (380px), sliding in with a shadow.

**At 767px and below** the layout shows one view at a time: the page scrolls, the top bar sticks, cost and timestamps hide (moved into the overflow menu), queue actions wrap to a full-width row of equal buttons, the detail becomes a full-screen view sliding in from the right with a back crumb and safe-area padding, the side panel goes full width, screenshots fall to two columns, and the body steps up to 14px.

## Elevation & Depth

Flat, with tonal layering. Panes sit on two surfaces (`surface`, `surface-2`) separated by 1px hairlines. Shadow appears only on things that float above the page.

### Shadow Vocabulary
- **Float** (`--shadow`: hairline ring + 2px and 10–12px soft drops; stronger in dark): menus, the confirm dialog, toasts, the overlay side panel.
- **Selected lift** (`0 1px 2px rgba(0,0,0,.05)`): the selected list row only, with a hairline border on the surface colour.
- **Focus** (`--focus`: 2px surface gap + 2px accent ring): every keyboard focus. Text inputs use an accent border with a 3px teal-wash halo instead.

### Named Rules
**The Float Only Rule.** Surfaces at rest have no shadow. If it does not overlay other content, it gets a hairline, not a shadow.

## Shapes

Small, consistent corners: 4px on menu items, 6px (`--r`) on controls, rows, code blocks and screenshot frames, 8px on bordered containers (lists, criteria, findings, menus, toasts), 10px on the dialog and chat bubbles. Pills (99px) are only for badges; circles only for the 7px status dots and the 26px queue-row state icon. Containers are drawn with one 1px hairline, and lists inside them divide with hairlines rather than gaps.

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

### Badges
Pills, 20px tall, 11.5px / 500, soft tint with the hue as text; neutral is surface 2 on ink 2. May lead with a 7px dot (pulsing when live) or a 14px icon. Used for pipeline state, run state, finding scope and global flags.

### Queue row (signature)
One row per issue needing the owner: a 26px circular state badge (amber help, green check, red alert), the title (550, ellipsised; two lines on phone) over a 12px meta line, and the next actions inline at the right as small buttons. Hover to surface 2; the open issue is marked with the teal wash. Selecting it loads the issue in place.

### List row
Issue number (ink 3, 12px), a two-line-clamped title (550) and a state badge, then a meta line joined by middots (agent working, repos, PRs, QA result). Transparent at rest, hover grey, selected = surface fill + hairline + selected lift.

### Tabs
36px (44px in the side panel), 500 / 13px, ink 3; hover and selected go to ink, selected carries a 2px accent underline over the hairline. Tabs may carry a small badge count.

### Bordered lists: link list, criteria list
An 8px hairline container with hairline-divided rows. Link list rows are 9px 12px with a hover tint when clickable. Criteria rows are an 18px icon column (green check / red cross) and the criterion in 550, with a 12.5px ink-3 explanation beneath.

### Finding disclosure
A hairline `details` box per finding: the summary shows a chevron (rotates 90 degrees open, 150ms), badges for severity and scope, and the title; the body indents to align under the title and holds prose and mono code blocks on surface 2.

### Terminal
Session output on the dark terminal palette in both modes, 12px mono, with a termbar above: run picker, a Terminal / Activity segmented control, live or finished badge, the doing-now line, and ghost Finder / Terminal app buttons pushed right (labels drop on phones). Terminal is xterm.js themed from the `term-*` tokens; under it a message composer (one-row textarea + primary Send) while the session is live, or a hairline-topped read-only note once it ended. Activity is the hook log: tool calls blue, results dim, errors salmon, system lavender, the owner's messages bold ink. A small "Latest" button floats bottom-right when the user scrolls away from the tail.

### Segmented control
A 2px-padded group on surface 2 with a hairline; 24px (32px coarse) buttons in 500 / 12px ink 3; the pressed one lifts to surface with a hairline ring and the selected-lift shadow.

### Doing now
One line: a small activity glyph in accent (an alert glyph and amber when the agent waits on the owner), the current step in 12px mono with an ellipsis, then its age in ink 3. Under a list row it indents to the title; in the detail header it is prefixed with the agent's name.

### Project switcher
The wordmark slot in the top bar is a ghost button: the brand mark, the current project's name (ellipsised, at most
45% of the bar) and a chevron rotated down. It opens a native popover anchored top-left (240px): a "Projects" label in
12px ink 3, one row per project (a check on the current one, in 550; an amber count badge when something needs the
owner there, else an accent live badge with the number in progress), a hairline, then New project (Mac only) and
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
An issue's **Changes** tab (after Overview, badge = group count, live dot while summarising) and the **Pull requests** view (overflow menu; `#pr/owner/repo/N` for a PR written by hand). Top to bottom: a stats line (PR links, files, green `+` / red `−` counts, age, a Unified / Split segmented control shown from 1024px, *Summarise again*); a What / Why / How definition list (12px ink-3 terms in a 40px column, body text in ink; stacked on phones); **Look closely** as a criteria list with amber alert icons, a mono `repo/path:line` and a small *Show* button that scrolls to the hunk and rings it in accent for 1.2s; with several pull requests, **How it was built** (an ordered list of up to six steps, each led by small PR chips that scroll to and flash the PR's row) and a row per pull request (bold `repo #N`, title, a state badge when not open, what and why, *Review changes* and a ghost GitHub link on the right; on a hand-written parent PR its children instead, each with a muted "found by" note, a ghost remove button and a field to add one, shown even before the first summary) with *Ask about the whole change* under them; then a **Changes** heading (group count, reviewed count) over one hairline `details` per group: chevron, 13px title, kind badge, risk badge, and a *Mark reviewed* toggle (green wash when pressed; a reviewed group folds and its title drops to ink 3). Inside: Why / How; the group's questions (each a 12.5px "You" line with a mono accent link to the code asked about and any selected lines in a left-ruled mono block, the answer on surface 2 as rendered markdown, a live accent dot "Reading the code…" while it waits), ghost *Explain more simply* / *Ask about this* buttons and, when open, a textarea with *Ask* (⌘↵) and *Cancel*; the files in 12px mono (six shown, the rest folded), up to three key hunks, the other hunks folded and drawn only when opened. Each hunk's `@@` row carries a small *Ask* button, and selecting lines in a group's diff floats an *Ask about selection* button (surface, hairline, float shadow) by the last selected line; side by side, a drag stays in the column it starts in. **Not worth reading** folds lockfiles, generated, binary, moved (dimmed) and whitespace-only changes. On a Needs-you issue that passed QA, a box with the reviewed count, *Approve and merge* and *Send back* closes the view.

Hunks: a 6px hairline frame; a surface-2 file bar (repo badge, middle-ellipsised mono path, new/deleted/renamed badge, counts, ghost GitHub link); the model's one-line note with a chat glyph; a fixed-layout 12px mono table with 46px line-number columns (one column for a new or deleted file; 36px on phones), added rows on green wash, removed on red wash, the `@@` line on surface 2, wrapping long lines. Full-width 24px surface-2 rows expand context 20 lines at a time or show a hunk cut at 40 of its lines. Model prose is escaped; its backtick spans render as code on surface 2.

**Syntax colours** (`--syn-*`, a code palette like `term-*`, both schemes, readable on the surface and on the green/red washes): keyword red (`#cf222e` / dark `#ff7b72`), string navy (`#0a3069` / `#a5d6ff`), comment grey italic (`#59636e` / `#8b949e`), number, attribute and variable blue (`#0550ae` / `#79c0ff`), function and section violet (`#8250df` / `#d2a8ff`), type and built-in brown (`#953800` / `#ffa657`), tag green (`#116329` / `#7ee787`). They colour code only, never UI. highlight.js (`@highlightjs/cdn-assets`, common languages) is served from the factory's `node_modules` like xterm.js; each side of a hunk is highlighted as one block so multi-line comments and strings colour correctly, and a diff stays plain until it loads.

### Side panel
CEO, activity, sessions and security tabs, a scrolling body and a chat composer. Chat bubbles are 10px-rounded; the owner's sit right on the teal wash, the CEO's left on surface 2. Activity and run rows are hairline-divided grids.

### Inputs
Textarea and select share the button's border and radius on the surface; focus turns the border accent with a 3px teal-wash halo.

### Menu, confirm dialog, toasts
The overflow menu is a native popover anchored under the top bar: 8px radius, 4px padding, float shadow, full-width 13px items with icons. The confirm dialog is a native `dialog` (max 440px, 10px radius, 20px padding, 15px title, actions right-aligned with the primary last) over a 40% dark backdrop. Toasts stack bottom-centre (max 480px) as inverted ink-on-page cards that rise 8px in 200ms.

### Motion
State only: button colour 150ms, chevron 150ms, side sheet 200ms, phone detail slide 220ms, all on `cubic-bezier(.2, .8, .2, 1)`. The live dot pulses on 1.8s. Under `prefers-reduced-motion` all transitions and the pulse stop.

## Do's and Don'ts

### Do:
- **Do** take every colour from the `:root` tokens so the dark scheme follows for free.
- **Do** keep state hues for state, as a soft tint with the hue as text.
- **Do** draw icons as strokes in the inline sprite (24-unit grid, 1.6 stroke, round caps), at 16px or 14px.
- **Do** separate with 1px hairlines and the second surface, and keep shadow for floating layers.
- **Do** give every control the tap-size token, so coarse pointers get 40px.
- **Do** show the next action next to the thing that needs it.

### Don't:
- **Don't** add a second accent or colour anything for emphasis.
- **Don't** use uppercase labels, letter-spaced captions, or kickers over headings.
- **Don't** use emoji or text glyphs as icons.
- **Don't** put shadows on resting cards or rows (only the selected row's 1px lift).
- **Don't** animate anything that is not a state change, or exceed about 220ms.
