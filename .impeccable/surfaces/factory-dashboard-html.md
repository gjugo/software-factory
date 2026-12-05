---
version: 1
slug: "factory-dashboard-html"
primary_target: "factory/dashboard.html"
related_targets: []
---

# Factory dashboard

Mode: Operate. The owner checks in between other work (Mac, or phone/tablet over `--lan`, full parity), decides what needs them (approve and merge, send back, answer needs info, retry), and leaves. Live sessions are for diagnosis.

Constraints: one self-contained `factory/dashboard.html`, no dependencies, no CDN, no build step; the server API, SSE snapshot, POST + `x-factory` header and `esc()` escaping stay as they are. Every existing action survives; no invented features.

## Direction contract

THESIS: An inbox, not a board. The page opens on what needs the owner, with the decision and its evidence one tap apart; it refuses the nine-equal-column kanban where Needs you is the eighth column and seven columns read "—".

OWN-WORLD: Quiet pro tool at Linear/GitHub craft (canon, pinned by the user). Restrained: cool neutral surfaces with a second panel layer, one teal-green accent for primary action, selection and running; state colours only for state (amber needs you, red failing, green passed, violet CEO). System sans, 13px base, tabular numerals, sentence case throughout, 1px hairlines, 6px radii, drawn stroke icons. Light and dark from the scene: a laptop in a lit room by day, a phone on the couch at night, so both are first-class.

STORY: The owner sees in two seconds whether anything needs them, opens it, reads the QA verdict, criteria and screenshots, and approves or sends back without leaving the page.

FIRST VIEWPORT: Top bar (wordmark, running state, agents 1 of 4 stepper, cost, Pause, overflow). Under it the attention queue: one row per issue needing the owner, with its next action inline; when empty, one calm line. Below, a two-pane split: the left is the pipeline list grouped In progress / Waiting to start / Done (last 5) — the attention queue is the "Your turn" group, so it is not repeated in the list; the agents stepper lives at the head of the agent strip, next to the agents it counts; the right is the selected issue with Overview, QA, Session, Issue tabs. A slim agents strip sits under the top bar; CEO/Activity/Security is a right panel that collapses. Phone: queue → list → full-screen issue with a back button; panels become sheets.

FORM: Canon (user-pinned "quiet pro tool", Linear/GitHub as the bar), position 1, no seed roll (pinned direction beats the roll). Code-led: no comp. Signature interaction: selecting a queue row or list row loads the issue in the detail pane in place (on a phone it slides in as a full screen) with the live session one tab away; motion 150–200ms, state only.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
