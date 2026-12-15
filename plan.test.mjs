import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { check } from './bin/guard.mjs';
import { answersText, commentsText, intakeIssueBody, MAX_QUESTIONS, phaseIssue, planCall, planComment, phaseMap, planPhases, planWhy, planIntake, planFromComment, planComments, planImages, planQuestions, planReplies, recentChat, reviewText, supersededComment, withQuestions } from './plan.mjs';
import { buildTask, ceoTask, planTask, qaTask } from './prompts.mjs';
import { sessionEnv } from './terminal.mjs';

const PLAN = '### Summary\nAdd a filter.\n\n### Open questions\n1. Which default? A or B. Recommend A.';

test('a plan comment gives back the plan it was made from', () => {
  const body = planComment({ version: 2, text: PLAN, agent: 'ana', approveLabel: 'factory:plan-approved', images: [] });
  assert.equal(planFromComment(body), PLAN);
  assert.match(body, /## Factory plan v2/);
  assert.match(body, /factory:plan-approved/);
});

test('your edit on GitHub is what planFromComment returns; line endings and trailing spaces are not an edit', () => {
  const body = planComment({ version: 1, text: PLAN, agent: 'ana', approveLabel: 'x', images: [] });
  assert.equal(planFromComment(body.replace(/\n/g, '  \r\n')), PLAN);
  const edited = body.replace('Recommend A.', 'Recommend A. Manager: B.');
  assert.equal(planFromComment(edited), PLAN.replace('Recommend A.', 'Recommend A. Manager: B.'));
});

test('a comment whose markers were deleted has no plan to read', () => {
  assert.equal(planFromComment('## Factory plan v1\n\njust text'), null);
});

test('only uploaded images are shown, with their captions', () => {
  const body = planComment({ version: 1, text: PLAN, agent: 'ana', approveLabel: 'x', images: [{ name: '01.png', caption: 'Proposed, desktop', url: 'https://x/01.png?raw=true' }, { name: '02.png', caption: 'Not uploaded', url: null }] });
  assert.match(body, /!\[Proposed, desktop\]\(https:\/\/x\/01\.png\?raw=true\)/);
  assert.doesNotMatch(body, /Not uploaded/);
});

test('a superseded plan keeps its text, folded, with a link to the next one', () => {
  const body = supersededComment({ version: 1, text: PLAN, newUrl: 'https://github.com/o/r/issues/1#issuecomment-9' });
  assert.match(body, /~~Factory plan v1~~/);
  assert.match(body, /issuecomment-9/);
  assert.match(body, /<details>/);
});

test('planImages keeps image files inside the allowed folders only, symlinks out included', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-test-'));
  const run = path.join(root, 'run');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(run);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(run, 'a.png'), 'png');
  fs.writeFileSync(path.join(run, 'notes.txt'), 'txt');
  fs.writeFileSync(path.join(outside, 'secret.png'), 'png');
  fs.symlinkSync(path.join(outside, 'secret.png'), path.join(run, 'link.png'));
  const got = planImages(
    [
      { file: path.join(run, 'a.png'), caption: 'ok' },
      { file: path.join(run, 'notes.txt') },
      { file: path.join(outside, 'secret.png') },
      { file: path.join(run, 'link.png') },
      { file: path.join(run, '..', 'outside', 'secret.png') },
      { file: path.join(run, 'missing.png') },
      null,
    ],
    [run],
  );
  assert.deepEqual(got.map((g) => path.basename(g.file)), ['a.png']);
  fs.rmSync(root, { recursive: true, force: true });
});

test("the planner may write in its run's output folder, not in the repos", () => {
  const env = { FACTORY_ROLE: 'plan', FACTORY_WORKDIR: '/m/work/shop', FACTORY_TMP: '/m/tmp', FACTORY_OUT: '/runs/r1/out' };
  assert.equal(check({ tool_name: 'Write', tool_input: { file_path: '/runs/r1/out/home.txt' } }, env), null);
  assert.match(check({ tool_name: 'Write', tool_input: { file_path: '/runs/r2/out/x.txt' } }, env), /don't change files/);
  assert.match(check({ tool_name: 'Edit', tool_input: { file_path: '/m/work/shop/web/app/page.tsx' } }, env), /don't change files/);
  assert.match(check({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }, env), /don't commit/);
});

test('a key meant for another role is taken out of the session environment', () => {
  const env = sessionEnv({ OPENAI_API_KEY: 'sk-x', PATH: '/bin' }, { OPENAI_API_KEY: null });
  assert.equal('OPENAI_API_KEY' in env, false);
  assert.equal(env.PATH, '/bin');
  assert.equal(sessionEnv({ PATH: '/bin' }, { OPENAI_API_KEY: 'sk-x' }).OPENAI_API_KEY, 'sk-x');
});

test("a revision shows the planner only the manager's replies since its last version", () => {
  const job = {
    issue: 7, title: 'Filters', body: 'b', url: 'u',
    plan: { version: 1, text: PLAN, seenUntil: 100, images: [] },
    comments: [
      { author: 'gj', at: 50, body: 'old question answered before v1', factory: false },
      { author: 'factory', at: 120, body: 'plan comment', factory: true },
      { author: 'gj', at: 150, body: '1: B please', factory: false },
    ],
  };
  const t = planTask(job, { resumed: true, discuss: false, note: '' });
  assert.match(t, /1: B please/);
  assert.doesNotMatch(t, /old question answered/);
});

const ASK = [
  { question: 'Which default?', why: 'It decides the first view.', options: ['Newest first', { label: 'Oldest first', detail: 'as today' }], recommended: 1 },
  { question: 'Anything to rename?', options: [] },
];

test('the planner\'s questions get the factory\'s ids, and a recommendation that names no option is dropped', () => {
  const q = planQuestions([...ASK, { question: '  ' }, 'Plain text?', { question: 'Bad pick', options: ['a'], recommended: 4 }]);
  assert.deepEqual(q.map((x) => x.id), ['q1', 'q2', 'q3', 'q4']);
  assert.deepEqual(q[0].options, [{ label: 'Newest first', detail: '' }, { label: 'Oldest first', detail: 'as today' }]);
  assert.equal(q[0].recommended, 1);
  assert.equal(q[3].recommended, null);
  assert.deepEqual(planQuestions(3), [], 'an old report counted its questions');
  assert.equal(planQuestions(Array.from({ length: 20 }, (_, i) => `Q${i}?`)).length, MAX_QUESTIONS);
});

test('the Open questions section is written from the list, after the Summary, in place of the planner\'s own', () => {
  const text = withQuestions('### Summary\nAdd a filter.\n\n### Approach\nA query param.\n\n### Open questions\n1. stale', planQuestions(ASK));
  assert.match(text, /^### Summary\nAdd a filter\.\n\n### Open questions\n1\. \*\*Which default\?\*\* It decides the first view\.\n {3}- \*\*A\.\*\* Newest first\n {3}- \*\*B\.\*\* Oldest first: as today _\(recommended\)_\n2\. \*\*Anything to rename\?\*\*\n\n### Approach/);
  assert.doesNotMatch(text, /stale/);
});

test('a revision with every question answered loses the Open questions section it copied forward', () => {
  const v2 = withQuestions(`${PLAN}\n   - **A.** Newest first _(recommended)_\n\n### Approach\nA query param.`, []);
  assert.equal(v2, '### Summary\nAdd a filter.\n\n### Approach\nA query param.');
});

test('answers read as the option picked, your words, or the planner\'s recommendation', () => {
  const q = planQuestions(ASK);
  const text = answersText(q, { q1: { choice: 0, text: 'and say so' } }, 'Ship it soon.');
  assert.match(text, /1\. Which default\?\n {3}→ \*\*A\.\*\* Newest first\. and say so/);
  assert.match(text, /2\. Anything to rename\?\n {3}→ Planner decides$/m);
  assert.match(text, /Anything else: Ship it soon\./);
  assert.match(answersText(q, { q1: { choice: 'planner' } }), /→ Planner decides: go with your recommendation \(\*\*B\.\*\* Oldest first\)/);
  assert.match(answersText(q, { q1: { choice: 1 } }), /Oldest first \(your recommendation\)/);
});

test('an answer to no question, or an option that isn\'t there, is refused rather than misread', () => {
  const q = planQuestions(ASK);
  assert.throws(() => answersText(q, { q9: { choice: 0 } }), /no question q9/);
  assert.throws(() => answersText(q, { q1: { choice: 2 } }), /picks no option/);
  assert.throws(() => answersText(q, { q2: { choice: 0 } }), /picks no option/);
  assert.throws(() => answersText(q, { q1: { text: 'x'.repeat(2001) } }), /longer than/);
  assert.throws(() => answersText(q, []), /must be an object/);
});

test('a revision from the answer panel hands the planner your answers', () => {
  const job = { issue: 7, title: 'Filters', body: 'b', url: 'u', plan: { version: 1, text: PLAN, seenUntil: 0, images: [] }, comments: [] };
  const answers = answersText(planQuestions(ASK), { q1: { choice: 0 } });
  const t = planTask(job, { resumed: true, discuss: false, note: '', answers });
  assert.match(t, /answers to your open questions[\s\S]*→ \*\*A\.\*\* Newest first/);
  assert.match(t, /a question left to you: decide it/);
});

test('a planner report whose plan draws a Mermaid diagram is read whole', async () => {
  const { parseReport } = await import('./util.mjs');
  const report = { summary: 's', plan: '### Approach\n```mermaid\nflowchart LR\n  A --> B\n```\n', questions: [] };
  assert.deepEqual(parseReport(`Planned it.\n\`\`\`json\n${JSON.stringify(report)}\n\`\`\``), report);
  assert.deepEqual(parseReport('```json\n{"a":1}```'), { a: 1 }, 'a block closed on its last line');
});

// ---------- plan mode ----------

test('a plan intake keeps the CEO title and questions, and falls back to the request without them', () => {
  const raw = { title: 'Provider rating', summary: 'rate after delivery', questions: [{ question: 'Who rates?', options: [{ label: 'Anyone' }, { label: 'Buyers' }], recommended: 1 }] };
  const i = planIntake(raw, 'add ratings');
  assert.equal(i.title, 'Provider rating');
  assert.equal(i.questions[0].id, 'q1');
  assert.equal(i.questions[0].recommended, 1);
  const none = planIntake(undefined, 'Add a provider rating\nto order history');
  assert.equal(none.title, 'Add a provider rating to order history');
  assert.deepEqual(none.questions, []);
});

test('intake answers name the recommendation as the CEO’s, not the planner’s', () => {
  const qs = planQuestions([{ question: 'Who rates?', options: [{ label: 'Anyone' }, { label: 'Buyers' }], recommended: 1 }]);
  const text = answersText(qs, {}, '', 'the recommendation');
  assert.match(text, /Planner decides: go with the recommendation \(\*\*B\.\*\* Buyers\)/);
  const body = intakeIssueBody({ request: 'Add ratings', summary: 'ratings', answers: text });
  assert.match(body, /^Add ratings\n/);
  assert.match(body, /### Questions and answers\n\n1\. Who rates\?/);
});

test('the CEO task keeps plan requests apart from messages that may file issues', () => {
  const task = ceoTask({ inbox: [], chat: [{ id: 'cab12', mode: 'plan', text: 'ratings\nfor providers' }], board: '(empty)', workers: 1, maxWorkers: 4 });
  assert.match(task, /No message from the manager: do not file new issues/);
  assert.match(task, /\[plan request cab12\]\n> ratings\n> for providers/);
});

test('a plan request waiting for answers is kept when the chat is cut, and goes once filed', () => {
  const chat = [{ id: 'p1', mode: 'plan', text: 'ratings', intake: { questions: [] } }, { id: 'p2', mode: 'plan', text: 'x', intake: { filed: { issue: 3 } } }];
  for (let i = 0; i < 50; i++) chat.push({ from: 'ceo', text: `note ${i}` });
  const kept = recentChat(chat, 40);
  assert.equal(kept.length, 41);
  assert.equal(kept[0].id, 'p1');
  assert.ok(!kept.some((c) => c.id === 'p2'));
});

test('a dropped plan request scrolls away like any message', () => {
  const chat = [{ id: 'p1', mode: 'plan', text: 'ratings', intake: { questions: [] }, dropped: true }, { id: 'p3', mode: 'plan', text: 'y', dropped: true }];
  for (let i = 0; i < 50; i++) chat.push({ from: 'ceo', text: `note ${i}` });
  assert.deepEqual(recentChat(chat, 40).filter((c) => c.mode === 'plan'), []);
});

test('comments on passages: checked, numbered, and written as one list', () => {
  const c = planComments([{ kind: 'change', quote: '  Add a\n filter  ', text: 'Only on the list page' }, { kind: 'ask', quote: 'per user', text: 'Why per user?\nNot per team?' }]);
  assert.deepEqual(c.map((x) => [x.n, x.kind, x.quote]), [[1, 'change', 'Add a filter'], [2, 'ask', 'per user']]);
  const md = commentsText(c);
  assert.match(md, /^1\. \*\*Change\*\* on “Add a filter”\n {3}Only on the list page$/m);
  assert.match(md, /^2\. \*\*Question\*\* on “per user”\n {3}Why per user\? Not per team\?$/m);
  assert.deepEqual(planComments(undefined), []);
  assert.throws(() => planComments([{ kind: 'shout', quote: 'x', text: 'y' }]), /neither a question nor a change/);
  assert.throws(() => planComments([{ kind: 'ask', quote: ' ', text: 'y' }]), /needs the passage/);
  assert.throws(() => planComments([{ kind: 'ask', quote: 'x'.repeat(1001), text: 'y' }]), /more than 1000/);
  assert.throws(() => planComments({}), /must be a list/);
  assert.throws(() => planComments(Array(31).fill({ kind: 'ask', quote: 'x', text: 'y' })), /at most 30/);
});

test('a review round: answers alone stay as they were; comments add their own section', () => {
  assert.equal(reviewText({ answers: '1. Q\n   → A' }), '1. Q\n   → A');
  const both = reviewText({ answers: '1. Q\n   → A', comments: '1. **Change** on “x”\n   y' });
  assert.match(both, /^### Answers\n\n1\. Q/);
  assert.match(both, /### Comments on the plan\n\n1\. \*\*Change\*\*/);
  assert.doesNotMatch(reviewText({ comments: 'c' }), /### Answers/);
  // 30 comments at their longest don't fit in one GitHub comment: refused before anything is posted
  const long = commentsText(planComments(Array(30).fill({ kind: 'change', quote: 'q'.repeat(1000), text: 't'.repeat(2000) })));
  assert.throws(() => reviewText({ comments: long }), /longer than one GitHub comment/);
});

test("the planner's replies: matched to your questions by number, shown under the plan outside its markers", () => {
  const asked = planComments([{ kind: 'change', quote: 'a', text: 'b' }, { kind: 'ask', quote: 'per user', text: 'Why?' }, { kind: 'ask', quote: 'cache', text: 'How long?' }]);
  const r = planReplies([{ comment: 2, answer: 'Saved views are per user.' }, { comment: 1, answer: 'not a question' }], asked);
  assert.deepEqual(r, [{ quote: 'per user', text: 'Why?', answer: 'Saved views are per user.' }, { quote: 'cache', text: 'How long?', answer: '' }]);
  assert.deepEqual(planReplies(undefined, []), []);
  const body = planComment({ version: 3, text: PLAN, agent: 'ana', approveLabel: 'x', replies: r });
  assert.equal(planFromComment(body), PLAN);
  assert.match(body, /### Your questions, answered\n\n1\. On “per user”: Why\?\n {3}→ Saved views are per user\./);
  assert.match(body, /→ _No answer in this version\._/);
  assert.doesNotMatch(planComment({ version: 3, text: PLAN, agent: 'ana', approveLabel: 'x' }), /answered/);
});

test('planCall: the no-plan label wins, the plan label asks, neither leaves it to the CEO', () => {
  const L = { plan: 'factory:plan', noPlan: 'factory:no-plan' };
  assert.equal(planCall(['factory', 'factory:plan'], L), true);
  assert.equal(planCall(['factory', 'factory:no-plan'], L), false);
  assert.equal(planCall(['factory:plan', 'factory:no-plan'], L), false);
  assert.equal(planCall(['factory', 'factory:plan-approved', 'factory:ready'], L), null);
  assert.equal(planCall([], L), null);
});

test('planWhy: the CEO gives its reason, or true with the note as the reason; nothing wants no plan', () => {
  assert.equal(planWhy('a new data model\nacross api and web'), 'a new data model across api and web');
  assert.equal(planWhy(true, 'touches three screens'), 'touches three screens');
  assert.equal(planWhy(true), 'a bigger change');
  assert.equal(planWhy('  ', ''), 'a bigger change');
  assert.equal(planWhy(false, 'note'), '');
  assert.equal(planWhy(undefined), '');
  assert.ok(planWhy('x'.repeat(500)).length <= 201);
});

const PHASED = [
  '### Summary', 'Ratings.', '', '### Phases',
  '#### Phase 1: Rating API', 'Goal: store ratings.', '- [ ] `api/rating.ts`', '**Depends on:** none', '',
  '```mermaid', 'flowchart LR', '### not a section', '#### Phase 9: not a phase', '```',
  '#### Phase 2: **Rating UI**', '- [ ] web form; it depends on phase 7 of the old work', '',
  '#### Phase 3 — Admin view', 'Depends on: Phase 1 and Phase 2', '',
  '### Risks', '#### Phase 4: outside the section',
].join('\n');

test("an approved plan's phases come from its Phases section, with what each waits for", () => {
  const phases = planPhases(PHASED);
  assert.deepEqual(phases.map((p) => [p.n, p.title, p.dependsOn]), [[1, 'Rating API', []], [2, 'Rating UI', [1]], [3, 'Admin view', [1, 2]]]);
  assert.match(phases[0].body, /^Goal: store ratings\.[\s\S]*#### Phase 9: not a phase\n```$/); // a fence keeps its headings
  assert.match(phases[1].body, /depends on phase 7/); // a task that mentions it is not the Depends on line
  assert.deepEqual(planPhases('### Phases\nOne phase: all of it.'), []);
  assert.equal(planPhases('### Phases\n#### Phase 1: A\n').length, 1);
  // its own numbers, read as earlier phases only: a typo or a later phase is no dependency
  assert.deepEqual(planPhases('### Phases\n#### Phase 2: A\n#### Phase 5: B\nDepends on: 2, 5, 8').map((p) => [p.n, p.dependsOn]), [[1, []], [2, [1]]]);
  assert.deepEqual(planPhases(`### Phases\n${Array.from({ length: 13 }, (_, i) => `#### Phase ${i + 1}: P`).join('\n')}`), []);
});

test("a phase's issue says what it is part of and what it waits for", () => {
  const [, ui] = planPhases(PHASED);
  const parent = { issue: 41, plan: { version: 3, commentUrl: 'https://github.com/o/r/issues/41#issuecomment-1' } };
  const { title, body } = phaseIssue({ parent, phase: ui, total: 3, deps: [42] });
  assert.equal(title, 'Rating UI (phase 2 of 3, #41)');
  assert.match(body, /^Part of #41: phase 2 of 3\nDepends on #42\n\n### Phase 2: Rating UI\n\n- \[ \] web form/);
  assert.match(body, /approved on #41: https:\/\/github\.com\/o\/r\/issues\/41#issuecomment-1\./);
  assert.doesNotMatch(phaseIssue({ parent, phase: ui, total: 3 }).body, /Depends on #/);
});

test("a phase's sessions get the whole approved plan, scoped to their phase", () => {
  const parent = { issue: 41, plan: { version: 3, text: '### Summary\nRatings everywhere.', approved: { at: 1 }, images: [] } };
  const child = { issue: 43, title: 'Rating UI (phase 2 of 3, #41)', body: 'Part of #41', prs: [], round: 0, part: { of: 41, n: 2, total: 3, title: 'Rating UI' } };
  for (const text of [buildTask(child, parent), qaTask(child, parent)]) {
    assert.match(text, /phase 2 of 3 of the plan the manager approved on #41 \(v3\)/);
    assert.match(text, /covers phase 2 only \("Rating UI"\)/);
    assert.match(text, /Ratings everywhere\./);
    assert.doesNotMatch(text, /every phase of it/);
  }
  assert.doesNotMatch(buildTask(child, { ...parent, plan: { ...parent.plan, approved: null } }), /Ratings everywhere/);
  assert.match(buildTask({ ...parent, title: 'Ratings', body: '', prs: [] }), /Follow it, every phase of it/);
});

test("a together-phase's sessions are told its PRs target the feature branch, with the earlier phases in it", () => {
  const parent = { issue: 41, phases: [], feature: { branch: 'factory/feature-41-ratings' }, plan: { version: 3, text: '### Summary\nRatings.', approved: { at: 1 }, images: [] } };
  const child = { issue: 43, title: 'Rating UI', body: '', prs: [], round: 0, part: { of: 41, n: 2, total: 3, title: 'Rating UI' } };
  assert.match(buildTask(child, parent), /pull requests target factory\/feature-41-ratings, not the default branch, and the phases that landed before it are already in that branch/);
  assert.doesNotMatch(buildTask(child, { ...parent, feature: undefined }), /feature branch/);
});

test('a report written wrong says why it can’t be read; one left out says nothing', async () => {
  const { readReport } = await import('./util.mjs');
  const broken = 'Fails.\n```json\n{"verdict":"fail","security":{"notTested":["x"]}}}\n```\nTest results: …';
  const r = readReport(broken);
  assert.equal(r.report, null);
  assert.match(r.error, /^the report's JSON doesn't parse: Unexpected non-whitespace character after JSON/);
  assert.deepEqual(readReport('```json\n{"a":1}\n```'), { report: { a: 1 }, error: null });
  assert.deepEqual(readReport('No report.'), { report: null, error: null });
  const { whyNoReport } = await import('./project.mjs');
  assert.equal(whyNoReport({ error: '', text: broken }), r.error);
  assert.equal(whyNoReport({ error: 'timeout', text: broken }), 'timeout');
  assert.equal(whyNoReport({ error: '', text: 'Done.' }), 'no JSON');
});

// ---------- the build order of the phases ----------

const mapOf = (...deps) => phaseMap(deps.map((dependsOn, i) => ({ n: i + 1, dependsOn })));

test('phaseMap: a phase sits below what it waits for, parallel phases share a row', () => {
  const m = mapOf([], [1], [2], [3], [2]); // 5 waits for 2 only, so it runs beside 3
  assert.deepEqual(m.nodes.map((p) => [p.n, p.row]), [[1, 0], [2, 1], [3, 2], [4, 3], [5, 2]]);
  assert.equal(m.width, 2);
  const x = Object.fromEntries(m.nodes.map((p) => [p.n, p.x]));
  assert.deepEqual([x[1], x[2], x[3], x[5]], [1, 1, 0.5, 1.5]);
  assert.equal(x[4], x[3]); // under the one it waits for, not between 3 and 5
});

test('phaseMap: a chain is one column, independent phases one row', () => {
  assert.deepEqual(mapOf([], [1], [2]).nodes.map((p) => [p.row, p.x]), [[0, 0.5], [1, 0.5], [2, 0.5]]);
  assert.deepEqual(mapOf([], [], []).nodes.map((p) => [p.row, p.x]), [[0, 0.5], [0, 1.5], [0, 2.5]]);
  assert.deepEqual(phaseMap([]), { width: 0, rows: 0, nodes: [], edges: [] });
  assert.deepEqual(phaseMap([{ n: 1 }, { n: 2, dependsOn: [1, 9] }]).nodes.map((p) => p.after), [[], [1]]); // no list, an unknown phase
});

test('phaseMap: a line others imply is left out', () => {
  assert.deepEqual(mapOf([], [1], [1, 2]).edges.map((e) => [e.from, e.to]), [[1, 2], [2, 3]]);
  assert.deepEqual(mapOf([], [1], [2], [1, 3]).nodes[3].after, [3]); // implied through two others
});

test('phaseMap: nothing overlaps, and a line passing a row never runs behind a phase', () => {
  // every plan of 5 phases
  for (let bits = 0; bits < 1 << 10; bits++) {
    let b = bits;
    const deps = [1, 2, 3, 4, 5].map((n) => Array.from({ length: n - 1 }, (_, i) => i + 1).filter(() => { const on = b & 1; b >>= 1; return on; }));
    const m = mapOf(...deps);
    const at = new Map(m.nodes.map((p) => [p.n, p]));
    for (const p of m.nodes) {
      assert.ok(p.x >= 0.5 - 1e-9 && p.x <= m.width - 0.5 + 1e-9, `${JSON.stringify(deps)}: ${p.n} inside`);
      for (const q of m.nodes) if (q.n > p.n && q.row === p.row) assert.ok(Math.abs(p.x - q.x) >= 1 - 1e-9, `${JSON.stringify(deps)}: ${p.n} and ${q.n} apart`);
    }
    for (const e of m.edges) {
      assert.equal(e.row + e.xs.length - 1, at.get(e.to).row);
      e.xs.slice(1, -1).forEach((x, i) => {
        for (const p of m.nodes) if (p.row === e.row + 1 + i) assert.ok(Math.abs(p.x - x) >= 0.6, `${JSON.stringify(deps)}: ${e.from} to ${e.to} clears ${p.n}`);
      });
    }
  }
});
