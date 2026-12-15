// The plan stage's pure parts: the plan comment the factory posts on an issue, reading the plan back from it (you may
// edit it on GitHub before approving), and which images a planner's report may attach.
import fs from 'node:fs';
import path from 'node:path';
import { joinLines, oneLine, str } from './util.mjs';

const START = '<!-- factory-plan:start -->';
const END = '<!-- factory-plan:end -->';
const MAX_BODY = 60_000; // GitHub refuses a comment over 65,536 characters
const MAX_REPLIES = 8_000; // of MAX_BODY: the planner's answers to your questions on passages
const IMAGE = /\.(png|jpe?g|webp)$/i;
export const MAX_PLAN_IMAGES = 12;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** The plan's text as compared for edits: line endings and trailing spaces don't count. */
export const normalizePlan = (text) =>
  String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .trim();

/** The plan text inside a plan comment's markers (normalized), or null when the markers are gone. */
export function planFromComment(body) {
  const s = String(body ?? '');
  const a = s.indexOf(START);
  const b = s.indexOf(END, a + START.length);
  if (a < 0 || b < 0) return null;
  return normalizePlan(s.slice(a + START.length, b));
}

/**
 * The comment a plan version is posted as. images: [{ caption, url }] (null url: not uploaded, left out);
 * approveLabel: the label that approves it.
 */
export function planComment({ version, text, images = [], agent, approveLabel, mockupsMissing, replies = [] }) {
  // the planner's answers to your questions go under the plan, outside its markers: not part of what gets built
  const answered = replies.length ? repliesMarkdown(replies) : '';
  const said = answered.length > MAX_REPLIES ? `${answered.slice(0, MAX_REPLIES)}…\n\n_(cut: every answer is on the factory dashboard)_` : answered;
  let plan = normalizePlan(text);
  if (plan.length > MAX_BODY - said.length) plan = `${plan.slice(0, MAX_BODY - said.length)}\n\n…(cut: the whole plan is on the factory dashboard)`;
  const shown = images.filter((m) => m.url);
  return joinLines([
    `## Factory plan v${version}`,
    '',
    `<sub>By ${agent}. **Discuss:** reply on this issue (the factory revises the plan), or use Discuss on the dashboard to talk to the agent. **Approve:** add the \`${approveLabel}\` label, or Approve on the dashboard. You may also edit the plan below: the text as it stands when you approve is what gets built.</sub>`,
    '',
    START,
    plan,
    END,
    ...(said ? ['', said] : []),
    ...(shown.length ? ['', '### Images', '', ...shown.map((m) => `**${m.caption || m.name}**\n\n![${m.caption || m.name}](${m.url})\n`)] : []),
    mockupsMissing ? '\n_No mockups this time: image generation was not available, so the UI section describes the layout in words._' : '',
  ]);
}

/** What an older plan comment becomes once a newer version is posted. */
export function supersededComment({ version, text, newUrl }) {
  return joinLines([
    `## ~~Factory plan v${version}~~`,
    '',
    `Superseded by the next version: ${newUrl}`,
    '',
    `<details><summary>Plan v${version}</summary>`,
    '',
    normalizePlan(text).slice(0, MAX_BODY),
    '',
    '</details>',
  ]);
}

/**
 * The images a planner's report lists that may be attached: existing image files, really inside one of `dirs` (its
 * run folder, the issue's earlier plan images), within the size limit; at most MAX_PLAN_IMAGES. A path that points
 * anywhere else (a symlink out included) is dropped: the report is the agent's word, and these files go to GitHub.
 */
export function planImages(list, dirs) {
  const roots = dirs.filter((d) => fs.existsSync(d)).map((d) => fs.realpathSync(d));
  const out = [];
  for (const m of Array.isArray(list) ? list : []) {
    if (out.length >= MAX_PLAN_IMAGES) break;
    if (!m || typeof m.file !== 'string' || !IMAGE.test(m.file)) continue;
    let real;
    try {
      real = fs.realpathSync(m.file);
    } catch {
      continue;
    }
    if (!roots.some((r) => real.startsWith(`${r}${path.sep}`))) continue;
    const st = fs.statSync(real);
    if (!st.isFile() || st.size > MAX_IMAGE_BYTES) continue;
    out.push({ file: real, caption: String(m.caption ?? '').slice(0, 200) });
  }
  return out;
}

// ---------- open questions ----------
// The planner reports its open questions as a list (plan.md → "questions"); the factory writes the plan's "Open
// questions" section from that list, so GitHub, the builder and the dashboard's answer panel read the same questions.

export const MAX_QUESTIONS = 12;
const MAX_OPTIONS = 6;
const LETTERS = 'ABCDEF';

/**
 * The planner's questions, made safe to keep and show: [{ id, question, why, options: [{ label, detail }], recommended }],
 * `recommended` an option's index or null. Ids are the factory's own (q1, q2…), whatever the report said. Anything
 * that isn't a question with text is dropped; an old report's number of questions gives an empty list. Every string
 * goes through `clean` (the factory's redaction).
 */
export function planQuestions(list, clean = (s) => s) {
  if (!Array.isArray(list)) return [];
  const cut = (s, n) => clean(oneLine(s, n));
  const out = [];
  for (const q of list) {
    if (out.length >= MAX_QUESTIONS) break;
    const question = cut(typeof q === 'string' ? q : q?.question, 500);
    if (!question) continue;
    const options = (Array.isArray(q?.options) ? q.options : [])
      .map((o) => (typeof o === 'string' ? { label: cut(o, 160), detail: '' } : { label: cut(o?.label, 160), detail: cut(o?.detail, 400) }))
      .filter((o) => o.label)
      .slice(0, MAX_OPTIONS);
    const r = Number.isInteger(q?.recommended) && q.recommended >= 0 && q.recommended < options.length ? q.recommended : null;
    out.push({ id: `q${out.length + 1}`, question, why: cut(q?.why, 400), options, recommended: r });
  }
  return out;
}

/** The plan's "Open questions" section, written from the list. */
export function questionsMarkdown(questions) {
  return joinLines([
    '### Open questions',
    ...questions.map((q, i) => joinLines([
      `${i + 1}. **${q.question}**${q.why ? ` ${q.why}` : ''}`,
      ...q.options.map((o, k) => `   - **${LETTERS[k]}.** ${o.label}${o.detail ? `: ${o.detail}` : ''}${k === q.recommended ? ' _(recommended)_' : ''}`),
    ])),
  ]);
}

/**
 * The plan with its "Open questions" section written from the list: the planner's own section (if it wrote one) is
 * replaced, and the section goes after the Summary. With no questions left, the section goes: a revision that copied
 * the last version's section forward doesn't keep questions you already answered. (An old report that only counted
 * its questions has no list: its caller leaves its text as written.)
 */
export function withQuestions(text, questions) {
  const lines = text.split('\n'); // already normalized: the caller's plan text
  const isHead = (l) => /^#{1,3}\s/.test(l);
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^#{1,3}\s+open questions\s*$/i.test(lines[i])) {
      while (i + 1 < lines.length && !isHead(lines[i + 1])) i++;
      continue;
    }
    kept.push(lines[i]);
  }
  if (!questions.length) return normalizePlan(kept.join('\n').replace(/\n{3,}/g, '\n\n'));
  const summary = kept.findIndex((l) => /^#{1,3}\s+summary\s*$/i.test(l));
  let at = 0;
  if (summary >= 0) {
    at = summary + 1;
    while (at < kept.length && !isHead(kept[at])) at++;
  }
  const section = questionsMarkdown(questions).split('\n');
  return normalizePlan([...kept.slice(0, at), ...(at ? [''] : []), ...section, '', ...kept.slice(at)].join('\n').replace(/\n{3,}/g, '\n\n'));
}

export const MAX_ANSWER = 2000;
export const MAX_NOTE = 4000;

/**
 * Your answers as one markdown list, for the planner and for the comment on the issue. answers: { [id]: { choice, text } }
 * with choice an option's index, 'planner' (the planner decides: its recommendation, or its call) or null (nothing
 * picked: the same). Throws on an answer that names no question or option, so a stale form isn't read as something else.
 */
export function answersText(questions, answers = {}, note = '', rec = 'your recommendation') {
  if (answers === null || typeof answers !== 'object' || Array.isArray(answers)) throw new Error('answers must be an object');
  for (const id of Object.keys(answers)) if (!questions.some((q) => q.id === id)) throw new Error(`no question ${id}: reload the plan`);
  if (String(note).length > MAX_NOTE) throw new Error(`the note is longer than ${MAX_NOTE} characters`);
  const items = questions.map((q, i) => {
    const a = answers[q.id] ?? {};
    const text = String(a.text ?? '').trim();
    if (text.length > MAX_ANSWER) throw new Error(`answer ${i + 1} is longer than ${MAX_ANSWER} characters`);
    const choice = a.choice == null || a.choice === 'planner' ? null : a.choice;
    if (choice !== null && !(Number.isInteger(choice) && choice >= 0 && choice < q.options.length)) throw new Error(`answer ${i + 1} picks no option: reload the plan`);
    const picked = choice === null ? '' : `**${LETTERS[choice]}.** ${q.options[choice].label}${choice === q.recommended ? ` (${rec})` : ''}`;
    return `${i + 1}. ${q.question}\n   → ${answerLine(q, picked, text.replace(/\s*\n\s*/g, ' '), rec)}`;
  });
  const extra = String(note ?? '').trim();
  return joinLines([...items, extra ? `\nAnything else: ${extra}` : '']);
}

/** One answer: the option picked and your words, either, or the planner's call. */
function answerLine(q, picked, said, rec) {
  if (picked && said) return `${picked}. ${said}`;
  if (picked || said) return picked || said;
  return q.recommended === null ? 'Planner decides' : `Planner decides: go with ${rec} (**${LETTERS[q.recommended]}.** ${q.options[q.recommended].label})`;
}

/** The comment your answers (and comments on passages, if any: `review`) are posted as on the issue. */
export function answersComment({ version, text, by = 'the manager', review = false }) {
  return joinLines([`## ${review ? 'Review of' : 'Answers to'} plan v${version}`, '', `<sub>From ${by}, on the factory dashboard. The planner writes the next version with ${review ? 'it' : 'them'}.</sub>`, '', text]);
}

// ---------- plan mode: a feature asked for in the CEO chat ----------

export const MAX_REQUEST = 8000;
const MAX_TITLE = 120;

/**
 * What the CEO drafted for a plan request in the chat: a title for the issue, a line on what it understood, and its
 * discovery questions (as the planner's). Nothing usable from the CEO: the request's first line, and no questions.
 */
export function planIntake(raw, request, clean = (s) => s) {
  const title = clean(oneLine(raw?.title ?? '', MAX_TITLE)) || clean(oneLine(request, MAX_TITLE)) || 'A feature from the CEO chat';
  return { title, summary: clean(oneLine(raw?.summary ?? '', 600)), questions: planQuestions(raw?.questions, clean) };
}

/** The issue a finished intake is filed as: your request, then the questions with your answers. */
export function intakeIssueBody({ request, summary, answers, asked = true }) {
  return joinLines([
    String(request).trim(),
    summary ? `\n**As the CEO understood it:** ${summary}` : '',
    answers ? `\n### ${asked ? 'Questions and answers' : 'More from the manager'}\n\n${answers}` : '',
    '',
    "<sub>Asked for in plan mode on the factory dashboard: the CEO drafted the questions, the manager answered them, and a planner writes the plan before anyone builds it.</sub>",
  ]);
}

/** The last `n` chat messages, and every older plan request not filed or dropped: its questions don't scroll away unanswered. */
export function recentChat(chat, n) {
  return chat.filter((c, i) => i >= chat.length - n || (c.mode === 'plan' && !c.intake?.filed && !c.dropped));
}

// ---------- comments on passages: select text in the plan, Ask about it or Request a change ----------
// They're kept in the browser until you send them, with your answers if questions are open: one round, one comment.

const MAX_COMMENTS = 30;
const MAX_QUOTE = 1000; // the dashboard's MAX_QUOTE
const KINDS = { ask: 'Question', change: 'Change' };

/**
 * Your comments, checked: [{ n, kind, quote, text }], n their number in the round. Throws on one that isn't a question
 * or a change with a passage and your words, so a broken form isn't read as something else.
 */
export function planComments(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error('comments must be a list');
  if (list.length > MAX_COMMENTS) throw new Error(`at most ${MAX_COMMENTS} comments in one round`);
  return list.map((c, i) => {
    const kind = c?.kind;
    if (!Object.hasOwn(KINDS, kind)) throw new Error(`comment ${i + 1} is neither a question nor a change`);
    const quote = oneLine(c.quote, Infinity);
    const text = String(c.text ?? '').trim();
    if (!quote || !text) throw new Error(`comment ${i + 1} needs the passage and your words`);
    if (quote.length > MAX_QUOTE) throw new Error(`comment ${i + 1} quotes more than ${MAX_QUOTE} characters`);
    if (text.length > MAX_ANSWER) throw new Error(`comment ${i + 1} is longer than ${MAX_ANSWER} characters`);
    return { n: i + 1, kind, quote, text };
  });
}

/** Your comments as one numbered markdown list, for the planner and for the comment on the issue; `note` ends it. */
export function commentsText(comments, note = '') {
  if (String(note).length > MAX_NOTE) throw new Error(`the note is longer than ${MAX_NOTE} characters`);
  const extra = String(note).trim();
  return joinLines([...comments.map((c) => `${c.n}. **${KINDS[c.kind]}** on “${c.quote}”\n   ${oneLine(c.text, Infinity)}`), extra ? `\nAnything else: ${extra}` : '']);
}

/**
 * One round of your review as markdown: your answers to the open questions, your comments on passages, or both. Throws
 * when it is longer than one GitHub comment takes (30 comments at their longest are), before anything is posted.
 */
export function reviewText({ answers = '', comments = '' }) {
  const text = comments ? joinLines([answers ? `### Answers\n\n${answers}\n` : '', `### Comments on the plan\n\n${comments}`]) : answers;
  if (text.length > MAX_BODY) throw new Error(`your review is longer than one GitHub comment (${MAX_BODY} characters): shorten or remove some comments`);
  return text;
}

/**
 * The planner's answers to your questions on passages: [{ quote, text, answer }] in your order, answer '' when its
 * report had none for one. replies: the report's [{ comment: n, answer }].
 */
export function planReplies(replies, asked, clean = (s) => s) {
  const list = Array.isArray(replies) ? replies : [];
  return asked.filter((c) => c.kind === 'ask').map((c) => {
    const r = list.find((x) => Number(x?.comment) === c.n);
    return { quote: c.quote, text: c.text, answer: clean(str(r?.answer, MAX_NOTE)) };
  });
}

/** The planner's answers, as the plan comment shows them under the plan. */
function repliesMarkdown(replies) {
  return joinLines(['### Your questions, answered', '', ...replies.map((r, i) => `${i + 1}. On “${oneLine(r.quote, 200)}”: ${oneLine(r.text, 300)}\n   → ${r.answer ? oneLine(r.answer, Infinity) : '_No answer in this version._'}`)]);
}

// ---------- planned first? the labels, else the CEO's call at triage ----------

/**
 * Whether an issue gets a plan before it is built, by its labels: the no-plan label skips it (it wins over both), the
 * plan label asks for it. null: neither label, so the CEO decides at triage.
 */
export function planCall(labels, { plan, noPlan }) {
  if (labels.includes(noPlan)) return false;
  if (labels.includes(plan)) return true;
  return null;
}

/** The CEO's reason for a plan first ("plan" in its report: why, or just true), one line; '' when it wants none. */
export const planWhy = (plan, fallback) => (plan ? oneLine(typeof plan === 'string' && plan.trim() ? plan : fallback || 'a bigger change', 200) : '');

// ---------- an approved plan built in phases: one issue each ----------

export const MAX_PHASES = 12; // more reads as a plan that lost its shape: it is built as one issue

/**
 * The phases of a plan's "### Phases" section, each under "#### Phase N: title" (planner.md), in order: { n, title,
 * body, dependsOn }. n counts from 1 in that order; dependsOn lists earlier phases, from the phase's "Depends on" line
 * (by the numbers it names; "none" for none), or the phase before it when there is no such line.
 */
export function planPhases(text) {
  const found = [];
  let section = false;
  let fence = false;
  for (const line of String(text ?? '').split('\n')) {
    const head = !fence && line.match(/^(#{1,4})\s+(.*?)\s*#*\s*$/);
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (head && head[1].length < 4) {
      section = head[1].length === 3 && /^phases\b/i.test(head[2]);
      continue;
    }
    if (!section) continue;
    const phase = head && head[2].match(/^phase\s+(\d+)\s*[:.\-–—]?\s*(.*)$/i);
    if (phase) found.push({ named: Number(phase[1]), title: phase[2], lines: [] });
    else found.at(-1)?.lines.push(line);
  }
  if (found.length > MAX_PHASES) return [];
  return found.map((p, i) => {
    const n = i + 1;
    const body = p.lines.join('\n').trim();
    const line = body.split('\n').find((l) => /^\W*depends\s+on\b/i.test(l)); // "**Depends on:** Phase 1", not a task that mentions it
    // the numbers it names are the plan's own: each read as the first earlier phase so named
    const earlier = (named) => found.slice(0, i).findIndex((q) => q.named === named) + 1;
    const dependsOn = line ? [...new Set([...line.replace(/^.*?\bdepends\s+on\b/i, '').matchAll(/\d+/g)].map((m) => earlier(Number(m[0]))).filter(Boolean))] : i ? [i] : [];
    return { n, title: oneLine(p.title.replace(/[*_`]/g, ''), 120) || `Phase ${n}`, body, dependsOn };
  });
}

const LANE = 0.3; // how wide a line passing a row of phases is, next to a phase's 1

/**
 * Where each phase goes in the build-order diagram, top to bottom: { width, rows, nodes: [{ n, row, x, after }],
 * edges: [{ from, to, row, xs }] }. A phase sits one row below the last phase it waits for, so phases that can run at
 * the same time share a row or have no line between them. `x` is a centre, in phase widths from the left; `after` lists
 * what it waits for directly. A line already implied by others (1 → 3 beside 1 → 2 → 3) is left out. An edge has one x
 * per row from its phase's `row` down: a line that passes a row gets a lane there, so it never runs behind a phase.
 */
export function phaseMap(phases) {
  const at = new Map();
  const above = new Map(); // phase → every phase it waits for, through others too
  const rows = [];
  for (const { n, dependsOn } of phases) {
    const deps = (dependsOn ?? []).filter((d) => at.has(d)); // only earlier phases (planPhases)
    const after = deps.filter((d) => !deps.some((o) => above.get(o).has(d)));
    above.set(n, new Set(deps.flatMap((d) => [d, ...above.get(d)])));
    const node = { n, after, w: 1, row: Math.max(-1, ...after.map((d) => at.get(d).row)) + 1, from: [] };
    at.set(n, node);
    (rows[node.row] ??= []).push(node);
  }
  const edges = [];
  for (const node of at.values()) {
    for (const d of node.after) {
      const path = [at.get(d)];
      for (let row = path[0].row + 1; row < node.row; row++) {
        const lane = { n: node.n, w: LANE, row, from: [path.at(-1)] };
        rows[row].push(lane);
        path.push(lane);
      }
      node.from.push(path.at(-1));
      edges.push({ from: d, to: node.n, path: [...path, node] });
    }
  }
  const widthOf = (row) => row.reduce((sum, s) => sum + s.w, 0);
  const width = Math.max(0, ...rows.map(widthOf));
  for (const row of rows) {
    // each wants to sit under what it comes from; neighbours that would overlap share the middle of what they want
    for (const s of row) s.want = s.from.length ? s.from.reduce((sum, f) => sum + f.x, 0) / s.from.length : width / 2;
    row.sort((a, b) => a.want - b.want || a.n - b.n);
    const blocks = [];
    let left = 0;
    for (const s of row) {
      s.left = left;
      left += s.w;
      let block = { slots: [s], start: s.want - s.w / 2 - s.left };
      while (blocks.length && blocks.at(-1).start > block.start) {
        const prev = blocks.pop(), size = prev.slots.length + block.slots.length;
        block = { slots: [...prev.slots, ...block.slots], start: (prev.start * prev.slots.length + block.start * block.slots.length) / size };
      }
      blocks.push(block);
    }
    for (const { slots, start } of blocks) for (const s of slots) s.x = Math.min(Math.max(start, 0), width - left) + s.left + s.w / 2;
  }
  return {
    width, rows: rows.length,
    nodes: [...at.values()].map(({ n, row, x, after }) => ({ n, row, x, after })),
    edges: edges.map(({ from, to, path }) => ({ from, to, row: path[0].row, xs: path.map((s) => s.x) })),
  };
}

/** How a phase's issue body starts: what finds one filed before its number was saved. */
export const phaseMark = (parent, n) => `Part of #${parent}: phase ${n} of `;

/** A phase's issue: its title, and a body that says what it is part of, what it waits for, and what to build. */
export function phaseIssue({ parent, phase, total, deps = [] }) {
  return {
    title: oneLine(`${phase.title} (phase ${phase.n} of ${total}, #${parent.issue})`, 200),
    body: joinLines([
      `${phaseMark(parent.issue, phase.n)}${total}`,
      deps.length ? `Depends on ${deps.map((d) => `#${d}`).join(', ')}` : '',
      '',
      `### Phase ${phase.n}: ${phase.title}`,
      '',
      phase.body || '_The phase has no text in the plan._',
      '',
      `The whole plan (v${parent.plan.version}) was approved on #${parent.issue}${parent.plan.commentUrl ? `: ${parent.plan.commentUrl}` : ''}. Its builder gets all of it and builds this phase only; the other phases are their own issues, and #${parent.issue} closes when every one of them is merged.`,
      '',
      '<sub>Filed by the software factory from the approved plan.</sub>',
    ]),
  };
}
