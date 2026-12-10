import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { askPrompt, classify, cleanSelection, createDigests, diffForModel, digestKey, digestPrompt, markMoves, normalize, parseDiff, repoKey, SIMPLER, whitespaceOnly } from './digest.mjs';

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,5 @@ export function a() {
 const x = 1;
-const y = 2;
+const y = 3;
+const z = 4;

 return x;
@@ -20,2 +21,2 @@
-old tail
+new tail
\\ No newline at end of file
diff --git a/img/logo.png b/img/logo.png
new file mode 100644
index 0000000..abc
Binary files /dev/null and b/img/logo.png differ
diff --git a/old name.md b/new name.md
similarity index 100%
rename from old name.md
rename to new name.md
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
index 333..0000000
--- a/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-one
-two
diff --git a/fresh.ts b/fresh.ts
new file mode 100644
index 0000000..444
--- /dev/null
+++ b/fresh.ts
@@ -0,0 +1 @@
+hello
`;

test('repoKey is the repo name without its owner', () => {
  assert.equal(repoKey('acme/shop-api'), 'shop-api');
  assert.equal(repoKey('someone/web'), 'web');
});

test('parseDiff reads files, statuses, hunks and line numbers', () => {
  const files = parseDiff(DIFF, 'acme/ui');
  assert.deepEqual(files.map((f) => [f.path, f.status]), [
    ['src/a.ts', 'modified'],
    ['img/logo.png', 'added'],
    ['new name.md', 'renamed'],
    ['gone.ts', 'deleted'],
    ['fresh.ts', 'added'],
  ]);
  const [a, png, ren, gone, fresh] = files;
  assert.deepEqual(a.hunks.map((h) => h.id), ['ui:H1', 'ui:H2']);
  assert.equal(a.hunks[0].header, 'export function a() {');
  assert.equal(a.additions, 3);
  assert.equal(a.deletions, 2);
  // the blank context line inside the hunk is kept, with both line numbers
  assert.deepEqual(a.hunks[0].lines.map((l) => [l.t, l.s, l.o, l.n]), [
    [' ', 'const x = 1;', 1, 1],
    ['-', 'const y = 2;', 2, undefined],
    ['+', 'const y = 3;', undefined, 2],
    ['+', 'const z = 4;', undefined, 3],
    [' ', '', 3, 4],
    [' ', 'return x;', 4, 5],
  ]);
  assert.equal(a.hunks[1].lines.at(-1).noEol, true);
  assert.equal(png.binary, true);
  assert.equal(png.hunks.length, 1, 'a binary file gets one empty hunk so it can be grouped');
  assert.equal(ren.oldPath, 'old name.md');
  assert.equal(ren.hunks[0].lines.length, 0);
  assert.equal(gone.path, 'gone.ts', '+++ /dev/null keeps the path');
  assert.equal(gone.deletions, 2);
  assert.deepEqual(fresh.hunks[0].lines, [{ t: '+', s: 'hello', n: 1 }]);
  assert.deepEqual(files.flatMap((f) => f.hunks.map((h) => h.id)), ['ui:H1', 'ui:H2', 'ui:H3', 'ui:H4', 'ui:H5', 'ui:H6']);
});

test('a hunk ends at its line counts, so a following file header is not read as context', () => {
  const files = parseDiff(`diff --git a/x b/x
--- a/x
+++ b/x
@@ -1 +1 @@
-a
+b
diff --git a/y b/y
--- a/y
+++ b/y
@@ -1 +1 @@
-c
+d
`, 'acme/api');
  assert.equal(files.length, 2);
  assert.equal(files[0].hunks[0].lines.length, 2);
});

test('whitespaceOnly spots reindentation, not real edits', () => {
  const h = (lines) => ({ lines });
  assert.equal(whitespaceOnly(h([{ t: '-', s: 'if (a) {' }, { t: '+', s: '  if (a)  {' }])), true);
  assert.equal(whitespaceOnly(h([{ t: '-', s: 'if (a) {' }, { t: '+', s: 'if (b) {' }])), false);
  assert.equal(whitespaceOnly(h([{ t: ' ', s: 'same' }])), false);
});

test('markMoves marks a block cut from one place and pasted in another', () => {
  const block = ['function helper(value) {', '  const doubled = value * 2;', '  return doubled + offset;'];
  const from = { id: 'api:H1', lines: block.map((s) => ({ t: '-', s })) };
  const to = { id: 'api:H2', lines: [{ t: ' ', s: 'ctx line here' }, ...block.map((s) => ({ t: '+', s: `  ${s}` }))] };
  const edit = { id: 'api:H3', lines: [{ t: '-', s: 'const total = sum(items);' }, { t: '+', s: 'const total = sum(items, tax);' }] };
  const pure = markMoves([from, to, edit]);
  assert.deepEqual([...pure].sort(), ['api:H1', 'api:H2']);
  assert.ok(to.lines.filter((l) => l.t === '+').every((l) => l.m));
  assert.ok(!edit.lines.some((l) => l.m));
});

test('markMoves ignores short runs: two matching lines are a coincidence, not a move', () => {
  const a = { id: 'a', lines: [{ t: '-', s: 'return response;' }, { t: '-', s: 'logger.info(done);' }] };
  const b = { id: 'b', lines: [{ t: '+', s: 'return response;' }, { t: '+', s: 'logger.info(done);' }] };
  assert.equal(markMoves([a, b]).size, 0);
});

test('classify puts lockfiles, binaries and whitespace in noise and leaves the rest to group', () => {
  const files = parseDiff(`diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml
--- a/pnpm-lock.yaml
+++ b/pnpm-lock.yaml
@@ -1 +1 @@
-a: 1
+a: 2
diff --git a/src/b.ts b/src/b.ts
--- a/src/b.ts
+++ b/src/b.ts
@@ -1 +1 @@
-if (x) {
+  if (x) {
@@ -10 +10 @@
-return 1;
+return 2;
`, 'acme/ui');
  const { noise, rest } = classify(files);
  assert.deepEqual(noise, [{ category: 'lockfile', hunks: ['ui:H1'] }, { category: 'whitespace', hunks: ['ui:H2'] }]);
  assert.deepEqual(rest, ['ui:H3']);
});

test('classify keeps reindented YAML and Python for the model: indentation is meaning there', () => {
  const files = parseDiff(`diff --git a/cloudbuild/deploy.yaml b/cloudbuild/deploy.yaml
--- a/cloudbuild/deploy.yaml
+++ b/cloudbuild/deploy.yaml
@@ -1 +1 @@
-memory: 512Mi
+  memory: 512Mi
diff --git a/tools/run.py b/tools/run.py
--- a/tools/run.py
+++ b/tools/run.py
@@ -1 +1 @@
-    delete_all()
+delete_all()
`, 'acme/api');
  const { noise, rest } = classify(files);
  assert.deepEqual(noise, []);
  assert.deepEqual(rest, ['api:H1', 'api:H2']);
});

test('normalize accounts for every hunk exactly once', () => {
  const rest = ['api:H1', 'api:H2', 'ui:H1', 'ui:H2'];
  const out = {
    overview: { what: 'W', why: 'Y', how: 'H' },
    groups: [
      { title: 'Endpoint', kind: 'feature', risk: 'high', why: 'w', how: 'h', hunks: ['api:H1', 'nope:H9', 'ui:H1'], keyHunks: ['ui:H1', 'api:H2'], notes: [{ hunk: 'api:H1', note: 'auth check' }, { hunk: 'ui:H2', note: 'not mine' }] },
      { title: 'Dup', kind: 'weird', risk: 'extreme', why: '', how: '', hunks: ['api:H1'] },
      { title: 'Tests', kind: 'test', risk: 'low', why: '', how: '', hunks: ['api:H2'] },
    ],
    lookClosely: [{ hunk: 'api:H1', reason: 'r' }, { hunk: 'x:H1', reason: 'bad' }],
  };
  const r = normalize(out, rest);
  assert.deepEqual(r.groups.map((g) => [g.id, g.title, g.hunks]), [
    ['g1', 'Endpoint', ['api:H1', 'ui:H1']],
    ['g2', 'Tests', ['api:H2']],
    ['g3', 'Other changes', ['ui:H2']],
  ]);
  assert.deepEqual(r.groups[0].keyHunks, ['ui:H1'], 'a key hunk must belong to its group');
  assert.deepEqual(r.groups[1].keyHunks, ['api:H2'], 'no key hunks named: the first hunk');
  assert.deepEqual(r.notes, { 'api:H1': 'auth check' });
  assert.deepEqual(r.lookClosely, [{ hunk: 'api:H1', reason: 'r' }]);
  const all = r.groups.flatMap((g) => g.hunks).sort();
  assert.deepEqual(all, [...rest].sort());
});

test('normalize survives garbage', () => {
  const r = normalize(null, ['a:H1']);
  assert.deepEqual(r.groups.map((g) => g.hunks), [['a:H1']]);
  assert.equal(r.overview.what, '');
});

test('diffForModel stubs the biggest files first when the diff is too long', () => {
  const big = { repo: 'r', path: 'big.ts', status: 'modified', additions: 300, deletions: 0, hunks: [1, 2, 3, 4].map((i) => ({ id: `r:H${i}`, header: '', oldStart: i, oldLines: 0, newStart: i, newLines: 100, lines: Array.from({ length: 100 }, (_, k) => ({ t: '+', s: `line ${i}.${k} with some text` })) })) };
  const small = { repo: 'r', path: 'small.ts', status: 'modified', additions: 1, deletions: 0, hunks: [{ id: 'r:H5', header: '', oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: [{ t: '+', s: 'tiny' }] }] };
  const ids = ['r:H1', 'r:H2', 'r:H3', 'r:H4', 'r:H5'];
  const full = diffForModel([big, small], ids, 1e9);
  assert.equal(full.truncated, false);
  const cut = diffForModel([big, small], ids, 9000);
  assert.equal(cut.truncated, true);
  assert.match(cut.text, /\[r:H3\].*not shown/);
  assert.match(cut.text, /\+tiny/, 'the small file stays in full');
  assert.ok(cut.text.length <= 9000);
});

test('digestKey changes with a push and not with order', () => {
  const a = { repo: 'x/api', number: 1, headSha: 'aaa' };
  const b = { repo: 'x/ui', number: 2, headSha: 'bbb' };
  assert.equal(digestKey([a, b]), digestKey([b, a]));
  assert.notEqual(digestKey([a, b]), digestKey([a, { ...b, headSha: 'ccc' }]));
});

test('askPrompt gives the group, its diff only, the conversation so far and the question', () => {
  const files = parseDiff(DIFF, 'acme/ui');
  const d = { prs: [{ repo: 'acme/ui', number: 7, title: 'Guide ticks' }], overview: { what: 'W', why: 'Y', how: 'H' }, files };
  const group = { title: 'Tail change', why: 'because', how: '', hunks: ['ui:H2'] };
  const thread = [{ q: 'first?', a: 'first answer' }, { q: 'unanswered?', error: 'boom' }];
  const p = askPrompt({ d, group, thread, question: 'what about the tail?', hunk: 'ui:H2' });
  assert.match(p, /acme\/ui#7: Guide ticks/);
  assert.match(p, /The part being reviewed: Tail change\n\nWhy: because\nHow: not stated/);
  assert.match(p, /\[ui:H2\]/);
  assert.doesNotMatch(p, /\[ui:H1\]/, 'only the group\'s hunks');
  assert.match(p, /Q: first\?\nA: first answer/);
  assert.doesNotMatch(p, /unanswered/, 'a question without an answer is not history');
  assert.match(p, /## The question \(about hunk \[ui:H2\]\)\n\nwhat about the tail\?$/);

  assert.doesNotMatch(p, /## The project/);
  const withCode = askPrompt({ d, group, question: 'q', project: 'Shop: acme/shop, acme/ui', source: { repos: ['shop', 'ui'], paths: { shop: '', ui: 'ui' } } });
  assert.match(withCode, /^## The project\n\nShop: acme\/shop, acme\/ui\n\n## The change/);
  assert.match(withCode, /leave it: shop at the root, ui in ui\/\. Read, Grep and Glob/, 'where each checked-out repo is');
});

test('askPrompt puts selected code in a fence of its own and names where it is', () => {
  const files = parseDiff(DIFF, 'acme/ui');
  const d = { prs: [{ repo: 'acme/ui', number: 7, title: 'Guide ticks' }], files };
  const group = { title: 'Tail change', hunks: ['ui:H2'] };
  const path2 = files.find((f) => f.hunks.some((h) => h.id === 'ui:H2')).path;
  const selection = { hunk: 'ui:H2', text: '+const a = ```x```\n-old()', side: 'new', from: 12, to: 13, part: 'a' };
  const thread = [{ q: 'before?', a: 'yes', hunk: 'ui:H2', sel: { hunk: 'ui:H2', text: 'x', from: 3, to: 3 } }];
  const p = askPrompt({ d, group, thread, question: 'why this?', hunk: 'ui:H2', selection });
  assert.ok(p.includes(`selected in acme/ui ${path2}, lines 12–13 after the change`));
  assert.ok(p.includes('````\n+const a = ```x```\n-old()\n````'), 'the fence is longer than any backtick run inside');
  assert.match(p, /Within it, specifically: "a"/);
  assert.match(p, /Q \(about selected code in \[ui:H2\], line 3\): before\?/);
  assert.match(p, /## The question \(about the selected code\)\n\nwhy this\?$/);
});

test('cleanSelection keeps code and sane line numbers, nothing else', () => {
  assert.equal(cleanSelection({ hunk: 'ui:H1', text: '  \n ' }), null);
  assert.equal(cleanSelection(null), null);
  assert.deepEqual(cleanSelection({ hunk: 'ui:H1', text: '  x()  \n', side: 'weird', from: 9, to: 4, extra: 1 }), { hunk: 'ui:H1', text: '  x()', side: 'new', from: 9, to: 9 });
  assert.deepEqual(cleanSelection({ hunk: 'ui:H1', text: 'x', side: 'old', from: '3', part: '  y ' }), { hunk: 'ui:H1', text: 'x', side: 'old', part: 'y' });
  assert.equal(cleanSelection({ hunk: 'ui:H1', text: 'a'.repeat(9000) }).text.length, 8000);
  // a long run of spaces before the end must not stall the server (a trailing-whitespace regex backtracks quadratically)
  const t0 = Date.now();
  cleanSelection({ hunk: 'ui:H1', text: ' '.repeat(200_000) + 'x' });
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0} ms`);
});

test('ask keeps a thread per group next to the digest and refuses a group the digest does not have', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-ask-'));
  // a stand-in for claude: the digest call (with --json-schema) gets one group; a question gets its prompt's last line back
  const stub = path.join(dir, 'claude.cjs');
  fs.writeFileSync(stub, `#!/usr/bin/env node
let input = ''; process.stdin.on('data', (c) => (input += c)).on('end', () => {
  const schema = process.argv.includes('--json-schema');
  const out = { overview: { what: 'w', why: 'y', how: 'h' }, groups: [{ title: 'All of it', kind: 'fix', risk: 'low', why: '', how: '', hunks: ['ui:H1', 'ui:H2', 'ui:H4', 'ui:H5'] }] };
  const tools = process.argv[process.argv.indexOf('--tools') + 1];
  const where = require('node:fs').existsSync('marker.txt') ? ' [read the code with ' + tools + ']' : '';
  const picked = input.includes('## The selected code') ? ' [picked]' : '';
  process.stdout.write(JSON.stringify(schema ? { structured_output: out, total_cost_usd: 0.01 } : { result: 'Answer to: ' + input.trim().split('\\n').pop() + ' secret-x' + where + picked, total_cost_usd: 0.02 }));
});
`);
  fs.chmodSync(stub, 0o755);
  const gh = {
    prInfo: async () => ({ number: 7, url: 'u', title: 'T', body: '', author: { login: 'a' }, state: 'OPEN', headRefOid: 'abc', headRefName: 'b' }),
    prDiff: async () => DIFF,
  };
  let cost = 0;
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'marker.txt'), '');
  const source = { checkout: async () => ({ root: src, repos: ['ui'], paths: { ui: '' } }) };
  const digests = createDigests({ gh, dir, system: 's', askSystem: 'a', claude: stub, source, redact: (s) => s.replace('secret-x', '***'), onCost: (u) => (cost += u) });
  const refs = [{ repo: 'acme/ui', number: 7 }];
  const d = await digests.generate('t', refs);
  const out = await digests.ask('t', refs, { group: 'g1', question: 'why the tail?', hunk: 'ui:H2' });
  assert.deepEqual(out.asking, []);
  assert.equal(out.chats.g1.length, 1);
  assert.equal(out.chats.g1[0].hunk, 'ui:H2');
  assert.equal(out.chats.g1[0].a, 'Answer to: why the tail? *** [read the code with Read,Grep,Glob]', 'answers are redacted; the model ran in the checkout with read-only tools');
  const simple = await digests.ask('t', refs, { group: 'g1', simple: true });
  assert.equal(simple.chats.g1[1].q, SIMPLER);
  assert.equal(simple.chats.g1[1].simple, true);
  assert.equal(cost.toFixed(2), '0.05');
  // kept on disk per digest, and the view carries it
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${d.key}.${d.generatedAt}.chat.json`), 'utf8')).g1.length, 2);
  assert.equal((await digests.view('t', refs)).chats.g1.length, 2);
  await assert.rejects(digests.ask('t', refs, { group: 'g9', question: 'x' }), /not in the summary/);
  await assert.rejects(digests.ask('t', refs, { group: 'g1', question: '   ' }), /type a question/);
  // a hunk from outside the group is dropped, not passed on
  const other = await digests.ask('t', refs, { group: 'g1', question: 'q', hunk: 'ui:H99' });
  assert.equal(other.chats.g1.at(-1).hunk, undefined);
  // selected code goes to the model and stays in the thread, redacted; code picked outside the group is dropped
  const sel = await digests.ask('t', refs, { group: 'g1', question: 'this line?', selection: { hunk: 'ui:H2', text: '+token = secret-x', side: 'new', from: 3, to: 3 } });
  assert.match(sel.chats.g1.at(-1).a, /\[picked\]$/);
  assert.deepEqual(sel.chats.g1.at(-1).sel, { hunk: 'ui:H2', text: '+token = ***', side: 'new', from: 3, to: 3 });
  assert.equal(sel.chats.g1.at(-1).hunk, 'ui:H2');
  const outside = await digests.ask('t', refs, { group: 'g1', question: 'that?', selection: { hunk: 'ui:H99', text: 'x' } });
  assert.equal(outside.chats.g1.at(-1).sel, undefined);
  assert.doesNotMatch(outside.chats.g1.at(-1).a, /\[picked\]/);
  // two questions about one group at once: the second is refused, not answered alongside
  const both = await Promise.allSettled([digests.ask('t', refs, { group: 'g1', question: 'a?' }), digests.ask('t', refs, { group: 'g1', question: 'b?' })]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.match(String(both.find((r) => r.status === 'rejected').reason), /still being answered/);
});

test('source checks out each PR repo at its head, laid out like a work folder, and keeps a few trees', async () => {
  const { createSource } = await import('./source.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-src-'));
  const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
  // a "GitHub" remote with a PR head ref, and the workspace's local checkout of it
  const remote = path.join(tmp, 'remote.git');
  const work = path.join(tmp, 'seed');
  fs.mkdirSync(work);
  sh(work, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(work, 'a.ts'), 'old\n');
  sh(work, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'x', '--allow-empty');
  sh(work, 'add', '.');
  sh(work, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base');
  fs.writeFileSync(path.join(work, 'a.ts'), 'new\n');
  sh(work, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'pr');
  const head = sh(work, 'rev-parse', 'HEAD');
  execFileSync('git', ['clone', '-q', '--bare', work, remote]);
  sh(remote, 'update-ref', 'refs/pull/7/head', head);
  sh(remote, 'update-ref', 'refs/heads/main', `${head}~1`);
  const local = path.join(tmp, 'mine', 'web');
  execFileSync('git', ['clone', '-q', remote, local]); // your checkout: its origin is what the source clones
  const def = { repos: [{ name: 'shop', github: 'o/shop' }, { name: 'web', github: 'o/web', local }], root: 'shop' };
  const source = createSource({ dir: path.join(tmp, 'project'), def: () => def });
  const d = (key) => ({ key, prs: [{ repo: 'o/web', number: 7, headSha: head }] });
  const s = await source.checkout(d('k1'));
  assert.deepEqual(s.repos, ['web']);
  assert.deepEqual(s.paths, { web: 'web' }, 'a repo nested in the root sits in its folder');
  assert.equal(fs.readFileSync(path.join(s.root, 'web', 'a.ts'), 'utf8'), 'new\n', 'the PR head, not main');
  const again = await Promise.all([source.checkout(d('k1')), source.checkout(d('k1'))]);
  assert.equal(again[0].root, s.root);
  s.release();
  again.forEach((x) => x.release());
  const held = await source.checkout(d('k2')); // still being read while newer trees arrive
  for (const k of ['k3', 'k4', 'k5', 'k6']) (await source.checkout(d(k))).release();
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'project', 'digest-src', 'trees')).sort(), ['k2', 'k3', 'k4', 'k5', 'k6'], 'the oldest released tree goes; one in use stays on top of the newest');
  held.release();
});

test('normalize keeps a card per pull request and a short story, only about these pull requests', () => {
  const prs = [{ repo: 'acme/ws', number: 118 }, { repo: 'acme/api', number: 102 }];
  const out = {
    groups: [],
    prs: [{ pr: 'acme/api#102', what: 'API', why: 'fee' }, { pr: 'acme/api#102', what: 'again', why: '' }, { pr: 'evil/x#1', what: 'x', why: 'x' }],
    story: [{ prs: ['acme/api#102', 'evil/x#1', 'acme/api#102'], text: 'First the API.' }, { prs: [], text: '' }, ...Array.from({ length: 8 }, (_, i) => ({ prs: [], text: `step ${i}` }))],
  };
  const n = normalize(out, [], prs);
  assert.deepEqual(n.prCards, [{ pr: 'acme/ws#118', what: '', why: '' }, { pr: 'acme/api#102', what: 'API', why: 'fee' }]);
  assert.deepEqual(n.story[0], { prs: ['acme/api#102'], text: 'First the API.' });
  assert.equal(n.story.length, 6);
  assert.equal(normalize(out, [], prs.slice(0, 1)).story, undefined, 'one pull request: no story');
});

test('digestPrompt shows the children for the story and asks for it; their hunks are not to group', () => {
  const own = parseDiff(DIFF, 'acme/ws');
  const kids = parseDiff(DIFF, 'acme/api');
  const { rest, noise } = classify(own);
  const prs = [{ repo: 'acme/ws', number: 118, title: 'docs', body: '' }, { repo: 'acme/api', number: 102, title: 'api', body: '' }];
  const p = digestPrompt({ prs, files: own, rest, noise, childFiles: kids, maxChars: 100_000 });
  const [before, after] = p.split('## The diff to group');
  assert.match(before, /## The other pull requests' diffs[^\n]*do not group[\s\S]*\[api:H1\]/);
  assert.match(before, /## The story[\s\S]*acme\/api#102/);
  assert.doesNotMatch(after, /\[api:H/);
  assert.doesNotMatch(digestPrompt({ prs: prs.slice(0, 1), files: own, rest, noise, maxChars: 100_000 }), /## The story|other pull requests/);
});

test('a parent PR with children: only its own diff is grouped, the story is kept, and the whole change can be asked about', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-family-'));
  const stub = path.join(dir, 'claude.cjs');
  fs.writeFileSync(stub, `#!/usr/bin/env node
let input = ''; process.stdin.on('data', (c) => (input += c)).on('end', () => {
  const schema = process.argv.includes('--json-schema');
  const family = schema && JSON.parse(process.argv[process.argv.indexOf('--json-schema') + 1]).required.includes('story');
  const out = { overview: { what: 'w', why: 'y', how: 'h' }, groups: [{ title: 'All', kind: 'docs', risk: 'low', why: '', how: '', hunks: ['ws:H1', 'ws:H2', 'ws:H4', 'ws:H5', 'api:H1'] }],
    prs: [{ pr: 'acme/api#102', what: 'fee in the API', why: 'the new fee' }], story: [{ prs: ['acme/api#102'], text: 'First the API.' }] };
  process.stdout.write(JSON.stringify(schema ? { structured_output: family ? out : { ...out, prs: undefined, story: undefined }, total_cost_usd: 0 } : { result: input.includes('[api:H1]') ? 'saw the API diff' : 'no API diff', total_cost_usd: 0 }));
});
`);
  fs.chmodSync(stub, 0o755);
  const gh = {
    prInfo: async (repo, n) => ({ number: n, url: 'u', title: 'T', body: '', author: { login: 'a' }, state: 'OPEN', headRefOid: `h${n}`, headRefName: 'b' }),
    prDiff: async () => DIFF,
  };
  const digests = createDigests({ gh, dir, system: 's', askSystem: 'a', claude: stub });
  const refs = [{ repo: 'acme/ws', number: 118 }, { repo: 'acme/api', number: 102 }];
  const d = await digests.generate('acme/ws#118', refs, {}, { grouped: refs[0] });
  assert.deepEqual(d.groups[0].hunks, ['ws:H1', 'ws:H2', 'ws:H4', 'ws:H5'], 'a child hunk is never grouped here');
  assert.ok(d.files.every((f) => f.repo === 'acme/ws'));
  assert.ok(d.childFiles.length && d.childFiles.every((f) => f.repo === 'acme/api'));
  assert.equal(d.stats.files, d.files.length);
  assert.equal(d.story[0].text, 'First the API.');
  assert.equal(d.prCards[1].what, 'fee in the API');
  const whole = await digests.ask('acme/ws#118', refs, { group: 'all', question: 'what came first?' });
  assert.equal(whole.chats.all[0].a, 'saw the API diff');
  const v = await digests.view('acme/ws#118', refs);
  assert.equal(v.digest.childFiles, undefined, 'the children’s diffs are not sent to the browser');
  assert.ok(v.digest.story);
  // a child unlinked: the last summary shows, marked as about another set of pull requests
  const fewer = await digests.view('acme/ws#118', refs.slice(0, 1));
  assert.equal(fewer.stale, true);
  assert.equal(fewer.staleWhy, 'prs');
  // one pull request: there is no whole change to ask about
  const single = [{ repo: 'acme/ui', number: 7 }];
  await digests.generate('u', single);
  await assert.rejects(digests.ask('u', single, { group: 'all', question: 'x' }), /not in the summary/);
});
