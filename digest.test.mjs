import assert from 'node:assert/strict';
import test from 'node:test';
import { classify, diffForModel, digestKey, markMoves, normalize, parseDiff, repoKey, whitespaceOnly } from './digest.mjs';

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

test('repoKey shortens collie repos', () => {
  assert.equal(repoKey('eon-ideas/collie-api'), 'api');
  assert.equal(repoKey('eon-ideas/collie'), 'ws');
  assert.equal(repoKey('eon-ideas/collie-admin'), 'admin');
});

test('parseDiff reads files, statuses, hunks and line numbers', () => {
  const files = parseDiff(DIFF, 'eon-ideas/collie-ui');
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
`, 'eon-ideas/collie-api');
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
`, 'eon-ideas/collie-ui');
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
`, 'eon-ideas/collie-api');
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
