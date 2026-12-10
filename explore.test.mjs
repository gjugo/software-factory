import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkDocs, cleanLesson, cleanSelection, createExplorer, docHost, explorePrompt, importedNames, importStem, importsTarget, javaUsers, pickExample, placeGuide, scriptUsers, tsAliases } from './explore.mjs';
import { secretDenies } from './source.mjs';
import { run } from './util.mjs';
import { suggestFileLens } from './visual.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });

/**
 * A tree laid out like a project with a root repo: its own repo (gitignoring the child) and a child repo web, each
 * with tracked files, an untracked one, a gitignored secret, a tracked symlink, a big file and a binary one.
 */
function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-'));
  const ui = path.join(root, 'web');
  fs.mkdirSync(path.join(ui, 'src/components'), { recursive: true });
  fs.writeFileSync(path.join(root, 'README.md'), '# hub\n');
  fs.writeFileSync(path.join(root, '.gitignore'), 'web/\n.mcp.json\ndbhub-*.toml\n');
  fs.writeFileSync(path.join(root, '.mcp.json'), '{"key":"sk-workspace"}');
  fs.writeFileSync(path.join(root, 'dbhub-local.toml'), 'dsn = "postgres://u:pw@x"');
  fs.writeFileSync(path.join(ui, 'src/components/dialog.tsx'), "'use client'\nexport function Dialog() {\n  return <div data-slot=\"dialog\" />\n}\n");
  fs.writeFileSync(path.join(ui, 'big.txt'), 'x'.repeat(1_000_001));
  fs.writeFileSync(path.join(ui, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
  fs.symlinkSync('/etc/hosts', path.join(ui, 'hosts-link'));
  fs.writeFileSync(path.join(ui, '.gitignore'), '.env*\ntarget/\nnode_modules/\n');
  fs.writeFileSync(path.join(ui, '.env.local'), 'SECRET=1');
  fs.mkdirSync(path.join(ui, 'target/classes'), { recursive: true });
  fs.writeFileSync(path.join(ui, 'target/classes/application-prod.properties'), 'db.password=pw'); // inside an ignored folder
  fs.mkdirSync(path.join(ui, 'node_modules/lexer'), { recursive: true });
  fs.writeFileSync(path.join(ui, 'node_modules/lexer/tokenizer.js'), 'module.exports = {}');
  for (const r of [root, ui]) {
    git(r, 'init', '-q', '-b', 'main');
    git(r, 'add', '-A');
    git(r, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  }
  fs.writeFileSync(path.join(ui, 'src/components/draft.tsx'), 'untracked'); // never added
  return root;
}
const PATHS = { hub: '', web: 'web' };
/** A project of two repos, hub at the root and web inside it, read from `root` as if it were the default branches. */
const fixture = (root, runtime = {}) => {
  const def = () => ({ name: 'Acme', root: 'hub', repos: [{ name: 'hub', github: 'acme/hub', defaultBranch: 'main' }, { name: 'web', github: 'acme/web', defaultBranch: 'main' }], runtime });
  return {
    project: () => 'Acme: acme/hub, acme/web',
    source: { main: async () => ({ root, repos: Object.keys(PATHS), paths: PATHS, shas: { hub: 'a1', web: 'b2' }, key: `k-${root}`, deny: secretDenies(def(), root, PATHS), release: () => {} }) },
    def,
  };
};

test('the tree lists only what git tracks, with each repo’s branch', async () => {
  const root = workspace();
  const ex = createExplorer({ ...fixture(root), dir: fs.mkdtempSync(path.join(os.tmpdir(), 'exh-')) });
  const { repos: [ws, ui] } = await ex.tree();
  assert.deepEqual(ws.files, ['.gitignore', 'README.md']);
  assert.equal(ws.branch, 'main');
  assert.ok(ui.files.includes('src/components/dialog.tsx'));
  assert.ok(!ui.files.includes('src/components/draft.tsx'), 'untracked files are not listed');
  assert.ok(!ui.files.includes('.env.local'), 'gitignored files are not listed');
});

test('a file is read only when git tracks it: no untracked, traversal, symlinked, big or binary files', async () => {
  const root = workspace();
  const ex = createExplorer({ ...fixture(root), dir: fs.mkdtempSync(path.join(os.tmpdir(), 'exh-')), redact: (s) => s.replace('dialog"', 'redacted"') });
  const f = await ex.file('web', 'src/components/dialog.tsx');
  assert.match(f.text, /export function Dialog/);
  assert.match(f.text, /data-slot="redacted"/, 'what the file shows is redacted');
  assert.match(f.blob, /^[0-9a-f]{40}$/);
  const refused = async (repo, p, why) => assert.rejects(ex.file(repo, p), why);
  await refused('web', 'src/components/draft.tsx', /only files git tracks/);
  await refused('web', '.env.local', /only files git tracks/);
  await refused('hub', '.mcp.json', /only files git tracks/);
  await refused('hub', 'web/.env.local', /only files git tracks/);
  await refused('web', '../.mcp.json', /not a file path/);
  await refused('web', '/etc/hosts', /not a file path/);
  await refused('web', 'src/./components/dialog.tsx', /not a file path/);
  await refused('web', 'hosts-link', /can’t be shown/);
  await refused('web', 'big.txt', /can’t be shown/);
  await refused('web', 'logo.png', /binary/);
  await refused('api', 'x', /no such repo/);
});

test('docHost takes https pages on official documentation sites only', () => {
  assert.equal(docHost('https://react.dev/reference/react/useEffect'), 'react.dev');
  assert.equal(docHost('https://www.postgresql.org/docs/current/sql-select.html'), 'www.postgresql.org');
  assert.equal(docHost('http://react.dev/learn'), null);
  assert.equal(docHost('https://react.dev.evil.com/x'), null);
  assert.equal(docHost('https://evilreact.dev/x'), null);
  assert.equal(docHost('https://user:pw@react.dev/x'), null);
  assert.equal(docHost('javascript:alert(1)'), null);
  assert.equal(docHost('https://medium.com/react-hooks'), null);
});

test('checkDocs drops links off the official sites and pages that are gone, and marks ones it couldn’t check', async () => {
  const seen = [];
  const fetchFn = async (url, { method }) => {
    seen.push(`${method} ${url}`);
    if (url.includes('gone')) return { status: 404, ok: false };
    if (url.includes('nohead')) return method === 'HEAD' ? { status: 405, ok: false } : { status: 200, ok: true };
    if (url.includes('offline')) throw new Error('ENOTFOUND');
    return { status: 200, ok: true };
  };
  const docs = await checkDocs([
    { title: 'useEffect', url: 'https://react.dev/reference/react/useEffect' },
    { title: 'Blog', url: 'https://blog.example.com/useeffect' },
    { title: 'Gone', url: 'https://nextjs.org/docs/gone' },
  ], { fetchFn });
  assert.deepEqual(docs, [{ title: 'useEffect', url: 'https://react.dev/reference/react/useEffect', checked: true }]);
  assert.ok(!seen.some((s) => s.includes('blog.example.com')), 'a link off the list is never fetched');
  const more = await checkDocs([{ title: 'A', url: 'https://quarkus.io/nohead' }, { title: 'B', url: 'https://quarkus.io/offline' }, { title: 'C', url: 'https://quarkus.io/x' }, { title: 'D', url: 'https://quarkus.io/y' }], { fetchFn });
  assert.deepEqual(more.map((d) => [d.title, d.checked]), [['A', true], ['B', false], ['C', true]], 'a HEAD refusal retries with GET; at most three links');
});

test('checkDocs follows a redirect only while it stays on the official sites', async () => {
  const seen = [];
  const moved = (to) => ({ status: 302, ok: false, headers: new Headers({ location: to }) });
  const fetchFn = async (url, { method, redirect }) => {
    seen.push(`${method} ${url} ${redirect}`);
    if (url === 'https://react.dev/old') return moved('/reference/react/useEffect');
    if (url === 'https://nextjs.org/docs/away') return moved('http://127.0.0.1:4100/api/state');
    return { status: 200, ok: true };
  };
  const docs = await checkDocs([{ title: 'Moved', url: 'https://react.dev/old' }, { title: 'Away', url: 'https://nextjs.org/docs/away' }], { fetchFn });
  assert.deepEqual(docs.map((d) => [d.title, d.checked]), [['Moved', true], ['Away', false]], 'followed on the site; off it, left unchecked');
  assert.ok(seen.includes('HEAD https://react.dev/reference/react/useEffect manual'), 'a redirect on the site is followed');
  assert.ok(!seen.some((s) => s.includes('127.0.0.1')), 'a redirect off the official sites is never fetched');
});

test('checkDocs keeps a verdict, but tries a link it couldn’t check again next time', async () => {
  let online = false;
  let calls = 0;
  const fetchFn = async () => {
    calls++;
    if (!online) throw new Error('ENOTFOUND');
    return { status: 200, ok: true };
  };
  const cache = new Map();
  const link = [{ title: 'Guide', url: 'https://quarkus.io/guides/cdi' }];
  assert.equal((await checkDocs(link, { fetchFn, cache }))[0].checked, false);
  online = true;
  assert.equal((await checkDocs(link, { fetchFn, cache }))[0].checked, true, 'checked again once the network is back');
  await checkDocs(link, { fetchFn, cache });
  assert.equal(calls, 2, 'a confirmed link is not fetched again');
});

test('explorePrompt numbers the file’s lines and fences a selection so its backticks can’t end the block', () => {
  const p = explorePrompt({ repo: { name: 'web', path: 'web', branch: 'main' }, file: 'src/a.ts', text: 'const a = 1\nconst b = `x`', selection: { text: 'x ``` y', from: 2, to: 2 }, question: 'why?' });
  assert.match(p, /`web\/src\/a\.ts` in web \(branch main\)/);
  assert.match(p, / {3}2 {2}const b = `x`/);
  assert.match(p, /````\nx ``` y\n````/);
  assert.match(p, /## The question \(about the selected code\)\n\nwhy\?$/);
  const long = explorePrompt({ repo: { name: 'hub', path: '' }, file: 'big.md', text: 'x'.repeat(50_000), mode: 'teach' });
  assert.match(long, /read the parts you need with Read \(`big\.md`\)/);
  assert.match(long, /## Teach me/);
});

test('cleanSelection and cleanLesson keep what the view can show', () => {
  assert.equal(cleanSelection({ text: '   \n ' }), null);
  assert.deepEqual(cleanSelection({ text: 'a\n', from: 3, to: 1 }), { text: 'a', from: 3, to: 3 });
  assert.equal(cleanSelection({ text: 'x'.repeat(9000) }).text.length, 8000);
  const l = cleanLesson({ concept: 'useEffect', plain: 'p', here: 'h', example: { lang: 'TSX"><', code: 'a\n\n' } });
  assert.equal(l.example.lang, 'tsx');
  assert.equal(l.example.code, 'a');
});

test('ask and Teach me: the model gets the code with secrets out of reach, and the file keeps its thread', async () => {
  const root = workspace();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'exh-'));
  const argsFile = path.join(home, 'args.json');
  const stub = path.join(home, 'claude.cjs');
  fs.writeFileSync(stub, `#!/usr/bin/env node
const fs = require('fs');
let input = ''; process.stdin.on('data', (c) => (input += c)).on('end', () => {
  fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), input }));
  const teach = process.argv.includes('--json-schema');
  const out = teach
    ? { structured_output: { concept: 'A component', kind: 'framework', plain: 'p', here: 'see \`web/src/components/dialog.tsx:2\`', example: { lang: 'tsx', code: 'x' }, docs: [{ title: 'Components', url: 'https://react.dev/learn/your-first-component' }, { title: 'Blog', url: 'https://dev.to/x' }] }, total_cost_usd: 0.02 }
    : { result: 'It renders a div. sk-workspace', total_cost_usd: 0.01 };
  process.stdout.write(JSON.stringify(out));
});
`);
  fs.chmodSync(stub, 0o755);
  let cost = 0;
  const ex = createExplorer({
    ...fixture(root, { localFiles: [{ repo: 'web', path: 'config/application.properties' }] }), dir: home, claude: stub,
    askSystem: 'ask', teachSystem: 'teach', redact: (s) => s.replaceAll('sk-workspace', '[redacted]'), onCost: (usd) => (cost += usd),
    fetchFn: async () => ({ status: 200, ok: true }),
  });
  const a = await ex.ask({ repo: 'web', path: 'src/components/dialog.tsx', question: 'What does it render?', selection: { text: 'return <div />', from: 3, to: 3 } });
  const call = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
  assert.equal(fs.realpathSync(call.cwd), fs.realpathSync(root), 'the model reads from the tree’s root');
  assert.match(call.input, /## The project\n\nAcme/);
  assert.match(call.input, /hub at the root, web in web\//, 'the prompt says where each repo is');
  assert.equal(call.args[call.args.indexOf('--tools') + 1], 'Read,Grep,Glob');
  const deny = call.args.slice(call.args.indexOf('--disallowedTools') + 1);
  for (const rule of ['Read(**/.env*)', 'Read(**/.mcp.json)', 'Read(**/test-accounts*.json)', `Read(/${path.join(root, 'web/config/application.properties')})`]) {
    assert.ok(deny.includes(rule), `denied: ${rule}`);
  }
  assert.match(call.input, /## The selected code \(`web\/src\/components\/dialog\.tsx`, line 3\)/);
  assert.equal(a.thread.at(-1).a, 'It renders a div. [redacted]', 'answers are redacted');

  const t = await ex.ask({ repo: 'web', path: 'src/components/dialog.tsx', teach: true });
  const lesson = t.thread.at(-1).lesson;
  assert.equal(lesson.concept, 'A component');
  assert.deepEqual(lesson.docs, [{ title: 'Components', url: 'https://react.dev/learn/your-first-component', checked: true }]);
  assert.equal(Math.round(cost * 100), 3);
  // the thread is kept: the file comes back with it
  const f = await ex.file('web', 'src/components/dialog.tsx');
  assert.equal(f.thread.length, 2);
  await assert.rejects(ex.ask({ repo: 'web', path: 'src/components/dialog.tsx', question: '  ' }), /type a question first/);
  await assert.rejects(ex.ask({ repo: 'web', path: 'src/components/draft.tsx', question: 'x' }), /only files git tracks/);
});

test('Teach me redacts each text of a lesson on its own, so a secret holding a quote or a backslash is caught', async () => {
  const root = workspace();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'exh-'));
  const secret = 'pw"9\\x';
  const out = { structured_output: { concept: 'Config', plain: `The password is ${secret} here`, here: 'h', example: { lang: 'ts', code: `const p = ${JSON.stringify(secret)}` }, docs: [] }, total_cost_usd: 0 };
  const stub = path.join(home, 'claude.cjs');
  fs.writeFileSync(stub, `#!/usr/bin/env node\nprocess.stdin.on('data', () => {}).on('end', () => process.stdout.write(${JSON.stringify(JSON.stringify(out))}));\n`);
  fs.chmodSync(stub, 0o755);
  const ex = createExplorer({ ...fixture(root), dir: home, claude: stub, teachSystem: 'teach', redact: (s) => s.replaceAll(secret, '[redacted]') });
  const { lesson } = (await ex.ask({ repo: 'web', path: 'src/components/dialog.tsx', teach: true })).thread.at(-1);
  assert.equal(lesson.plain, 'The password is [redacted] here');
  assert.ok(!JSON.stringify(lesson).includes('pw\\"9'), 'nowhere in the lesson');
});

test('a repo git couldn’t list is listed again next time, not kept as missing', async () => {
  const root = workspace();
  const ex = createExplorer({ ...fixture(root), dir: fs.mkdtempSync(path.join(os.tmpdir(), 'exh-')) });
  fs.renameSync(path.join(root, 'web'), path.join(root, 'web-away'));
  assert.equal((await ex.tree()).repos[1].error, 'not checked out');
  fs.renameSync(path.join(root, 'web-away'), path.join(root, 'web'));
  const { repos: [, ui] } = await ex.tree(); // the same tree (its key hasn't changed)
  assert.ok(ui.files.includes('src/components/dialog.tsx'), 'listed again once git can');
});

test('importStem: an index file by its folder, a root index by its own name', () => {
  assert.equal(importStem('src/components/ui/index.ts'), 'ui');
  assert.equal(importStem('src/money.ts'), 'money');
  assert.equal(importStem('index.js'), 'index', 'not ".", which git grep finds on nearly every line');
});

test('run keeps a character whole when the output splits it across two chunks', async () => {
  const r = await run(process.execPath, ['-e', "const b = Buffer.from('ü'); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 100)"]);
  assert.equal(r.stdout, 'ü');
});

test('placeGuide moves each key part onto the line its name is on, and drops one it can’t find', () => {
  const text = [
    "import { Dialog } from './dialog'", // 1: names Dialog, but isn't it
    "'use client'",
    '',
    '// Dialog wraps the overlay', // 4: a comment isn't it either
    'export function Dialog() {', // 5
    '  return <div />',
    '}',
    '',
    'const helper = () => 1', // 9
  ].join('\n');
  const g = placeGuide({
    summary: 'A dialog.', stack: ['React', ''],
    items: [
      { name: 'helper', line: 40, what: 'Adds one', why: 'w' }, // far off: found where it is declared
      { name: 'Dialog()', line: 3, end: 5, kind: 'component', what: 'Shows a dialog', why: 'w', concept: 'A component' }, // 2 lines off
      { name: 'ghost', line: 6, what: 'Not in the file', why: 'w' },
      { name: 'Dialog', line: 5, what: 'The same line again', why: 'w' },
      { name: 'x', line: 9, kind: 'nonsense', what: 'w', why: 'w' },
    ],
  }, text);
  assert.deepEqual(g.items.map((i) => [i.name, i.line, i.end]), [['Dialog()', 5, 7], ['helper', 9, 9]]);
  assert.equal(g.items[0].kind, 'component');
  assert.deepEqual(g.stack, ['React']);
  assert.equal(g.dropped, 3);
});

test('placeGuide puts a part on its declaration, not on a use of it nearer the line the model gave', () => {
  const text = [
    'export function Form() {', // 1
    '  function handleSubmit(e) {', // 2: the declaration
    '    e.preventDefault()',
    '  }',
    '  return <form onSubmit={handleSubmit} />', // 5: a use
    '}',
    'class OrderResource {', // 7
    '  public Response create(Order o) {', // 8
    '    return create(o, true)', // 9: a call
    '  }',
    '}',
  ].join('\n');
  const g = placeGuide({ items: [{ name: 'handleSubmit', line: 6, what: 'w', why: 'w' }, { name: 'create', line: 10, what: 'w', why: 'w' }] }, text);
  assert.deepEqual(g.items.map((i) => [i.name, i.line, i.end]), [['handleSubmit', 2, 4], ['create', 8, 10]]);
});

test('placeGuide keeps the model’s first parts when it names too many', () => {
  const text = Array.from({ length: 12 }, (_, i) => `const p${i} = ${i}`).join('\n');
  const g = placeGuide({ items: Array.from({ length: 12 }, (_, i) => ({ name: `p${11 - i}`, line: 12 - i, what: 'w', why: 'w' })) }, text);
  assert.deepEqual(g.items.map((i) => i.name), ['p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10', 'p11']);
});

test('Key parts: placed on their lines, redacted, kept until the file changes, and asked again on force', async () => {
  const root = workspace();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'exh-'));
  const calls = path.join(home, 'calls');
  const stub = path.join(home, 'claude.cjs');
  fs.writeFileSync(stub, `#!/usr/bin/env node
const fs = require('fs');
let input = ''; process.stdin.on('data', (c) => (input += c)).on('end', () => {
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: process.argv.slice(2), input }) + '\\n');
  process.stdout.write(JSON.stringify({ structured_output: { summary: 'A dialog. sk-workspace', stack: ['React'], items: [{ name: 'Dialog', line: 4, end: 4, kind: 'component', what: 'Draws the dialog', why: 'w' }, { name: 'Nowhere', line: 1, what: 'x', why: 'y' }] }, total_cost_usd: 0.05 }));
});
`);
  fs.chmodSync(stub, 0o755);
  let cost = 0;
  const ex = createExplorer({
    ...fixture(root), dir: home, claude: stub, guideSystem: 'guide-role',
    redact: (s) => s.replaceAll('sk-workspace', '[redacted]'), onCost: (usd) => (cost += usd),
  });
  const at = { repo: 'web', path: 'src/components/dialog.tsx' };
  const [g, again] = await Promise.all([ex.guide(at), ex.guide(at)]);
  const sent = () => fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(sent().length, 1, 'two presses at once share one call');
  assert.deepEqual(again, g);
  const call = sent()[0];
  assert.equal(call.args[call.args.indexOf('--system-prompt') + 1], 'guide-role');
  assert.ok(call.args.includes('--json-schema'));
  assert.match(call.input, /## Key parts/);
  assert.match(call.input, /\n {3}2 {2}export function Dialog/, 'the model gets the code with line numbers');
  assert.deepEqual(g.items.map((i) => [i.name, i.line]), [['Dialog', 2]], 'moved onto its line; the one not in the file is dropped');
  assert.equal(g.summary, 'A dialog. [redacted]');
  const opened = await ex.file(at.repo, at.path);
  assert.equal(g.blob, opened.blob, 'tied to the file as the view shows it');
  assert.deepEqual(opened.guide, g, 'the file comes with its key parts once they are known');

  assert.deepEqual(await ex.guide(at), g, 'an unchanged file is answered from the record');
  assert.equal(sent().length, 1);
  await ex.guide({ ...at, force: true });
  assert.equal(sent().length, 2, 'force asks again');
  fs.writeFileSync(path.join(root, 'web/src/components/dialog.tsx'), "'use client'\n\nexport function Dialog() {\n  return null\n}\n");
  const changed = await ex.guide(at);
  assert.equal(sent().length, 3, 'a changed file is asked about again');
  assert.deepEqual(changed.items.map((i) => i.line), [3]);
  assert.equal(Math.round(cost * 100), 15);
  await assert.rejects(ex.guide({ repo: 'web', path: 'src/components/draft.tsx' }), /only files git tracks/);
});

test('importsTarget resolves relative paths and tsconfig aliases to the file, and nothing longer', () => {
  const aliases = tsAliases('{ "compilerOptions": { // paths\n "paths": { "@/*": ["./src/*"], "~lib/*": ["lib/*"] } } }');
  assert.deepEqual(aliases, [['@/', 'src/'], ['~lib/', 'lib/']]);
  const t = 'src/components/ui/alert-dialog.tsx';
  assert.ok(importsTarget('@/components/ui/alert-dialog', 'src/app/page.tsx', t, aliases));
  assert.ok(importsTarget('../ui/alert-dialog', 'src/components/shared/confirm.tsx', t, aliases));
  assert.ok(importsTarget('./alert-dialog.tsx', 'src/components/ui/x.tsx', t, aliases));
  assert.ok(!importsTarget('@/components/ui/alert-dialog-extra', 'src/app/page.tsx', t, aliases));
  assert.ok(!importsTarget('./alert-dialog', 'src/app/page.tsx', t, aliases), 'a file of that name in another folder');
  assert.ok(!importsTarget('alert-dialog', 'src/app/page.tsx', t, aliases), 'a package, not a path');
  assert.ok(importsTarget('~lib/money', 'src/x.ts', 'lib/money/index.ts', aliases), 'a folder import reaches its index');
});

test('importedNames lists what an import brings in; a re-export brings in nothing', () => {
  assert.deepEqual(importedNames("import Dialog, { Root, Trigger as Open, type Props } from './dialog'"), ['Dialog', 'Root', 'Open', 'Props']);
  assert.deepEqual(importedNames("import * as AlertDialogPrimitive from 'radix-ui'"), ['AlertDialogPrimitive']);
  assert.deepEqual(importedNames("import {\n  A,\n  B,\n} from '@/x'"), ['A', 'B']);
  assert.deepEqual(importedNames("const { a, b: c } = require('./x')"), ['a', 'c']);
  assert.deepEqual(importedNames("export { A } from './x'"), []);
});

test('scriptUsers lists the files that import it, with the lines that use what they import', () => {
  const files = {
    'src/components/ui/dialog.tsx': 'export function Dialog() {}\nexport function DialogTitle() {}\n',
    'src/app/page.tsx': "import { Button } from '@/components/ui/button'\nimport {\n  Dialog,\n  DialogTitle as Title,\n} from '@/components/ui/dialog'\n\n// Dialog in a comment\nexport default function Page() {\n  return <Dialog><Title>Hi</Title></Dialog>\n}\n",
    // the name in a string, not an import: not a user
    'src/components/other.tsx': 'export const slot = <div data-slot="dialog" />\n',
    'src/components/ui/index.ts': "export { Dialog } from './dialog'\n",
    // more uses than the page: the page is still the example
    'src/components/ui/dialog.test.tsx': "import { Dialog } from './dialog'\ntest('x', () => render(<Dialog />))\ntest('y', () => render(<Dialog open />))\n",
  };
  const hits = [];
  for (const [f, t] of Object.entries(files)) t.split('\n').forEach((l, i) => l.includes('dialog') && hits.push(`${f}:${i + 1}:${l}`));
  const users = scriptUsers({ target: 'src/components/ui/dialog.tsx', hits, read: (f) => files[f], aliases: [['@/', 'src/']] });
  assert.deepEqual(users.map((u) => u.path).sort(), ['src/app/page.tsx', 'src/components/ui/dialog.test.tsx', 'src/components/ui/index.ts']);
  const page = users.find((u) => u.path === 'src/app/page.tsx');
  assert.deepEqual(page.names, ['Dialog', 'Title']);
  assert.deepEqual(page.uses.map((u) => u.line), [9], 'not the import itself, not the comment');
  const index = users.find((u) => u.path === 'src/components/ui/index.ts');
  assert.ok(index.reexport);
  assert.deepEqual(pickExample(users), { path: 'src/app/page.tsx', line: 9 }, 'a use in the app before one in a test');
});

test('tsAliases takes baseUrl into account; importsTarget reads an ESM .js specifier as its .ts file', () => {
  assert.deepEqual(tsAliases('{ "compilerOptions": { "baseUrl": "src", "paths": { "@/*": ["*"], "~ui/*": ["./components/ui/*"] } } }'), [['@/', 'src/'], ['~ui/', 'src/components/ui/']]);
  assert.deepEqual(tsAliases('{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["*"] } } }'), [['@/', '']]);
  assert.ok(importsTarget('./money.js', 'src/x.ts', 'src/money.ts'));
  assert.ok(!importsTarget('./money.css', 'src/x.ts', 'src/money.ts'));
});

test('scriptUsers joins every import of the file, keeps a dynamic import on its own line, and skips what it cannot read', () => {
  const files = {
    'src/a.ts': "import type { Money } from './money'\nimport { add } from './money'\nconst m: Money = add(1, 2)\n",
    'src/b.ts': "const x = 1\nconst y = 2\nexport async function load() {\n  return import('./money')\n}\n",
  };
  const hits = [...Object.entries(files).flatMap(([f, t]) => t.split('\n').map((l, i) => l.includes('money') && `${f}:${i + 1}:${l}`).filter(Boolean)), "src/big.ts:1:import { add } from './money'"];
  const users = scriptUsers({ target: 'src/money.ts', hits, read: (f) => files[f] ?? null, aliases: [] });
  assert.deepEqual(users.map((u) => u.path), ['src/a.ts', 'src/b.ts'], 'an unreadable file is left out, not a crash');
  assert.deepEqual(users[0].names, ['Money', 'add']);
  assert.deepEqual(users[0].uses.map((u) => u.line), [3]);
  assert.deepEqual(users[1].uses, [{ line: 4, text: "  return import('./money')" }], 'the lines above a dynamic import are not its statement');
});

test('javaUsers finds the classes that see it (import, its package, a wildcard) and their variables of its type', () => {
  const files = {
    'src/main/java/a/order/OrderService.java': 'package a.order;\npublic class OrderService {}\n',
    'src/main/java/a/api/OrderResource.java': 'package a.api;\nimport a.order.OrderService;\nclass OrderResource {\n  private final OrderService orders;\n  Object list() { return orders.list(); }\n}\n',
    'src/main/java/a/order/OrderJob.java': 'package a.order;\nclass OrderJob {\n  void run(OrderService svc) { svc.tick(); }\n}\n',
    'src/main/java/a/other/Wild.java': 'package a.other;\nimport a.order.*;\nclass Wild { OrderService s; }\n',
    // another class of the same name in another package: not this one
    'src/main/java/b/OrderService.java': 'package b;\npublic class OrderService {}\n',
    'src/main/java/b/Uses.java': 'package b;\nclass Uses { OrderService s; }\n',
  };
  const hits = [];
  for (const [f, t] of Object.entries(files)) t.split('\n').forEach((l, i) => /\bOrderService\b/.test(l) && hits.push(`${f}:${i + 1}:${l}`));
  const target = 'src/main/java/a/order/OrderService.java';
  const users = javaUsers({ target, text: files[target], hits, read: (f) => files[f] });
  assert.deepEqual(users.map((u) => u.path).sort(), ['src/main/java/a/api/OrderResource.java', 'src/main/java/a/order/OrderJob.java', 'src/main/java/a/other/Wild.java']);
  const res = users.find((u) => u.path.endsWith('OrderResource.java'));
  assert.deepEqual(res.names, ['OrderService', 'orders']);
  assert.deepEqual(res.uses.map((u) => u.line), [4, 5], 'the field and the call through it, not the import');
  assert.deepEqual(pickExample(users), { path: 'src/main/java/a/api/OrderResource.java', line: 5 });
});

test('suggestFileLens: resources draw their flow, components and Java types their structure, other Java its calls', () => {
  assert.equal(suggestFileLens('src/main/java/a/api/OrderResource.java'), 'flow');
  assert.equal(suggestFileLens('src/app/api/orders/route.ts'), 'flow');
  assert.equal(suggestFileLens('src/components/ui/alert-dialog.tsx'), 'structure');
  assert.equal(suggestFileLens('src/main/java/a/Order.java', '@Entity\npublic class Order {}'), 'structure');
  assert.equal(suggestFileLens('src/main/java/a/OrderService.java', '@ApplicationScoped\npublic class OrderService {}'), 'calls');
  assert.equal(suggestFileLens('src/lib/format.ts'), 'dependencies');
});

test('usages: the repo’s tracked importers, an example with its code, and nothing for files it can’t follow', async () => {
  const root = workspace();
  const ui = path.join(root, 'web');
  fs.writeFileSync(path.join(ui, 'tsconfig.json'), '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }');
  fs.mkdirSync(path.join(ui, 'src/app'), { recursive: true });
  fs.writeFileSync(path.join(ui, 'src/app/page.tsx'), "import { Dialog } from '@/components/dialog'\n\nexport default function Page() {\n  return <Dialog />\n}\n");
  git(ui, 'add', 'tsconfig.json', 'src/app/page.tsx'); // draft.tsx stays untracked
  git(ui, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'page');
  fs.writeFileSync(path.join(ui, 'src/components/draft.tsx'), "import { Dialog } from './dialog'\nexport const D = () => <Dialog />\n"); // untracked
  const ex = createExplorer({ ...fixture(root), dir: fs.mkdtempSync(path.join(os.tmpdir(), 'exh-')) });
  const u = await ex.usages('web', 'src/components/dialog.tsx');
  assert.equal(u.supported, true);
  assert.deepEqual(u.users.map((x) => [x.path, x.uses.map((l) => l.line)]), [['src/app/page.tsx', [4]]], 'an untracked file is not a user');
  assert.deepEqual({ ...u.example, code: undefined }, { path: 'src/app/page.tsx', line: 4, from: 1, code: undefined });
  assert.equal(u.example.code.split('\n').length, 5, 'up to the file’s last line, not past it');
  assert.match(u.example.code, /return <Dialog \/>/);
  assert.deepEqual(await ex.usages('hub', 'README.md'), { supported: false, users: [] });
  assert.equal(u.reached, null);
  assert.equal((await ex.usages('web', 'src/app/page.tsx')).reached, 'route', 'a Next.js page is reached by its folder, not an import');
  await assert.rejects(ex.usages('web', 'src/components/draft.tsx'), /only files git tracks/);
});

test('a diagram of a file: nodes checked against tracked files, its own parts marked, kept until the file changes', async () => {
  const root = workspace();
  const ui = path.join(root, 'web');
  fs.writeFileSync(path.join(ui, 'src/components/page.tsx'), "import { Dialog } from './dialog'\n\nexport function Page() {\n  return <Dialog />\n}\n");
  fs.writeFileSync(path.join(ui, 'src/components/draft.tsx'), 'export function Draft() {}\n'); // names it, but untracked
  git(ui, 'add', 'src/components/page.tsx');
  git(ui, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'page');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'exh-'));
  const calls = path.join(home, 'calls');
  const stub = path.join(home, 'claude.cjs');
  const graph = {
    nodes: [
      { id: 'a', kind: 'component', name: 'Dialog', file: 'web/src/components/dialog.tsx', line: 2 },
      { id: 'b', kind: 'component', name: 'Page', file: 'web/src/components/page.tsx', line: 3 },
      { id: 's', kind: 'module', name: 'key', file: '.mcp.json' }, // gitignored: never vouched for
      { id: 'u', kind: 'component', name: 'Draft', file: 'web/src/components/draft.tsx', line: 1 }, // untracked
    ],
    edges: [{ from: 'b', to: 'a', kind: 'renders' }],
    note: 'Leaves out sk-workspace',
  };
  fs.writeFileSync(stub, `#!/usr/bin/env node
const fs = require('fs');
let input = ''; process.stdin.on('data', (c) => (input += c)).on('end', () => {
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: process.argv.slice(2), input }) + '\\n');
  process.stdout.write(JSON.stringify({ structured_output: ${JSON.stringify(graph)}, total_cost_usd: 0.1 }));
});
`);
  fs.chmodSync(stub, 0o755);
  const ex = createExplorer({ ...fixture(root), dir: home, claude: stub, visualSystem: 'visual-role', redact: (s) => s.replaceAll('sk-workspace', '[redacted]') });
  const at = { repo: 'web', path: 'src/components/dialog.tsx', lens: 'structure' };
  const [one, two] = await Promise.all([ex.visualize(at), ex.visualize(at)]);
  const sent = () => fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(sent().length, 1, 'two presses at once share one drawing');
  assert.deepEqual(two, one);
  const call = sent()[0];
  assert.equal(call.args[call.args.indexOf('--system-prompt') + 1], 'visual-role');
  assert.match(call.input, /Draw the STRUCTURE around this file/);
  const v = one.visuals.structure;
  assert.deepEqual(v.nodes.map((n) => [n.name, n.state]), [['Dialog', 'here'], ['Page', null]], 'the file’s own part is marked; secret and untracked files are dropped');
  assert.equal(v.dropped.nodes, 2);
  assert.match(v.mermaid, /n2 --> n1|n2 -->\|"renders"\| n1/);
  assert.match(v.mermaid, /class n1 here/);
  assert.equal(v.note, 'Leaves out [redacted]');
  assert.equal(v.nodes[0].word, undefined, 'only what the view needs');
  assert.deepEqual([v.nodes[1].repo, v.nodes[1].rel], ['web', 'src/components/page.tsx'], 'a click knows which file to open');

  assert.deepEqual((await ex.file(at.repo, at.path)).visuals, one.visuals, 'the file comes with its diagrams');
  await ex.visualize(at);
  assert.equal(sent().length, 1, 'an unchanged file is answered from the record');
  const sel = await ex.visualize({ ...at, selection: { text: 'export function Dialog() {', from: 2, to: 2 } });
  assert.equal(sent().length, 2);
  assert.match(sent()[1].input, /around the selected lines/);
  assert.deepEqual(Object.keys(sel.visuals).sort(), ['structure', 'structure:2-2'], 'a selection’s diagram is kept beside the file’s');
  await ex.visualize({ ...at, force: true });
  assert.equal(sent().length, 3, 'force draws again');
  fs.writeFileSync(path.join(ui, 'src/components/dialog.tsx'), "'use client'\n\nexport function Dialog() {\n  return null\n}\n");
  assert.deepEqual((await ex.file(at.repo, at.path)).visuals, {}, 'a changed file has no diagrams yet');
  await assert.rejects(ex.visualize({ ...at, lens: 'nonsense' }), /no such view/);
  await assert.rejects(ex.visualize({ ...at, selection: { text: 'x' } }), /select some lines/);
});

test('a diagram of a file keeps a package node on a folder git tracks files in, as the Changes view does', async () => {
  const root = workspace();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'exh-'));
  const graph = {
    nodes: [
      { id: 'a', kind: 'component', name: 'Dialog', file: 'web/src/components/dialog.tsx', line: 2 },
      { id: 'p', kind: 'package', name: 'components', file: 'web/src/components' },
      { id: 'q', kind: 'package', name: 'target', file: 'web/target' }, // on disk, but gitignored
    ],
    edges: [{ from: 'p', to: 'a', kind: 'has' }],
  };
  const stub = path.join(home, 'claude.cjs');
  fs.writeFileSync(stub, `#!/usr/bin/env node\nprocess.stdin.on('data', () => {}).on('end', () => process.stdout.write(${JSON.stringify(JSON.stringify({ structured_output: graph, total_cost_usd: 0 }))}));\n`);
  fs.chmodSync(stub, 0o755);
  const ex = createExplorer({ ...fixture(root), dir: home, claude: stub, visualSystem: 'visual' });
  const v = (await ex.visualize({ repo: 'web', path: 'src/components/dialog.tsx', lens: 'dependencies' })).visuals.dependencies;
  assert.deepEqual(v.nodes.map((n) => n.name), ['Dialog', 'components'], 'a tracked folder is kept; an ignored one is not');
  assert.equal(v.dropped.nodes, 1);
});
