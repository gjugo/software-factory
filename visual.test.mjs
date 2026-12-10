import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDigests, parseDiff } from './digest.mjs';
import { checkoutFiles } from './source.mjs';
import { addLayouts, bodyEnd, cleanPath, diffIndex, endpointWord, headStart, identOf, safe, suggestLens, toMermaid, verifyGraph } from './visual.mjs';

// a checkout laid out like a root repo with children: web with a Next.js app, api with a service
const TREE = {
  'web/src/app/layout.tsx': 'export default function RootLayout({ children }) {\n  return <html>{children}</html>;\n}\n',
  'web/src/app/(shop)/layout.tsx': 'export default function ShopLayout({ children }) {\n  return <main>{children}</main>;\n}\n',
  'web/src/app/(shop)/orders/page.tsx': "import { OrderList } from '@/components/OrderList';\nexport default function OrdersPage() {\n  return <OrderList />;\n}\n",
  'web/src/components/OrderList.tsx': "import { OrderRow } from './OrderRow';\nexport function OrderList() {\n  const rows = [];\n  return rows.map((r) => <OrderRow r={r} />);\n}\n",
  'web/src/components/OrderRow.tsx': 'export function OrderRow({ r }) {\n  return <li>{r.total}</li>;\n}\n',
  'api/src/main/java/shop/OrderService.java': 'public class OrderService extends BaseService implements Charging {\n  private OrderRepository repo;\n  public void charge(Order o) {\n    repo.save(o);\n  }\n}\n',
};

function checkout() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-'));
  for (const [p, t] of Object.entries(TREE)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), t);
  }
  return root;
}

// OrderRow changed on line 2; OrderList's line 3 removed a `legacyRows` line
const DIFF = `diff --git a/src/components/OrderRow.tsx b/src/components/OrderRow.tsx
--- a/src/components/OrderRow.tsx
+++ b/src/components/OrderRow.tsx
@@ -1,3 +1,3 @@
 export function OrderRow({ r }) {
-  return <li>{r.sum}</li>;
+  return <li>{r.total}</li>;
 }
diff --git a/src/components/OrderList.tsx b/src/components/OrderList.tsx
--- a/src/components/OrderList.tsx
+++ b/src/components/OrderList.tsx
@@ -2,5 +2,4 @@ import { OrderRow } from './OrderRow';
 export function OrderList() {
   const rows = [];
-  function legacyRows() {}
   return rows.map((r) => <OrderRow r={r} />);
`;
const repoPath = (r) => ({ 'acme/web': 'web', 'acme/api': 'api', 'acme/hub': '' })[r];
const PATHS = { hub: '', web: 'web', api: 'api' };

test('identOf and endpointWord find the name the code uses', () => {
  assert.equal(identOf('PaymentService.charge()'), 'charge');
  assert.equal(identOf('<Header>'), 'Header');
  assert.equal(identOf('export default function Page'), 'Page');
  // an argument list or type arguments never stand for the name: their last identifier is a parameter or a type
  assert.equal(identOf('OrderService.charge(Order order)'), 'charge');
  assert.equal(identOf('Repository<Map<String, Order>>'), 'Repository');
  assert.equal(identOf('<Header />'), 'Header');
  assert.equal(endpointWord('POST /api/orders/{id}'), 'orders');
  assert.equal(endpointWord('GET /api/providers/:id/services'), 'services');
});

test('bodyEnd and headStart find a declaration\'s extent when the model gives only its line', () => {
  const java = ['/**', ' * The fee.', ' */', '@ApplicationScoped', 'public class Fee {', '  int x;', '  void f() {', '  }', '}', 'class B {}'];
  assert.equal(headStart(java, 5), 1, 'its doc comment and annotations belong to it');
  assert.equal(headStart(java, 10), 10);
  assert.equal(bodyEnd(java, 5), 9);
  assert.equal(bodyEnd(['export function T() {', '  return <a href={x}>', '  </a>;', '}', 'const y = 1'], 1), 4);
  assert.equal(bodyEnd(['const a = 1', 'b', 'c', 'd', 'e {', '}'], 1), 1, 'no block opens near it: just its line');
  assert.equal(bodyEnd(['const a = 1', 'b', 'c {', '}'], 1), 4, 'a block opening on the third line is its own');
  assert.equal(bodyEnd(['const a = 1', 'b', 'c', 'd {', '}'], 1), 1, 'one opening on the fourth line is not');
  // an arrow component with destructured props: the balanced `{ r }` does not end it, its `(` body does
  assert.equal(bodyEnd(['export const Row = ({ r }: Props) => (', '  <li>', '    {r.total}', '  </li>', ');', 'const y = 1'], 1), 5);
});

test('a node given only its line is changed by an edit in its body or its doc comment', () => {
  const root = checkout();
  const code = checkoutFiles(root);
  // OrderService: an edit inside charge() (line 4) and nothing on its declaration line
  const diff = `diff --git a/src/main/java/shop/OrderService.java b/src/main/java/shop/OrderService.java
--- a/src/main/java/shop/OrderService.java
+++ b/src/main/java/shop/OrderService.java
@@ -3,3 +3,3 @@ public class OrderService extends BaseService implements Charging {
   public void charge(Order o) {
-    repo.store(o);
+    repo.save(o);
   }
`;
  const index = diffIndex(parseDiff(diff, 'acme/api'), repoPath);
  const file = 'api/src/main/java/shop/OrderService.java';
  const g = verifyGraph({ nodes: [{ id: 's', kind: 'class', name: 'OrderService', file, line: 1 }, { id: 'c', kind: 'method', name: 'charge', file, line: 3 }], edges: [] }, { lens: 'calls', ...code, index });
  assert.deepEqual(g.nodes.map((n) => [n.name, n.state, n.endLine]), [['OrderService', 'modified', 6], ['charge', 'modified', 5]]);
});

test('a module is changed by a removal at the end of its file', () => {
  const file = 'web/src/components/OrderRow.tsx';
  // three lines at the head and no newline after the last: the removal counts at line 4, past the file's end
  const head = 'export function OrderRow({ r }) {\n  return <li>{r.total}</li>;\n}';
  const diff = `diff --git a/src/components/OrderRow.tsx b/src/components/OrderRow.tsx
--- a/src/components/OrderRow.tsx
+++ b/src/components/OrderRow.tsx
@@ -1,4 +1,3 @@
 export function OrderRow({ r }) {
   return <li>{r.total}</li>;
 }
-export const legacy = 1;
`;
  const index = diffIndex(parseDiff(diff, 'acme/web'), repoPath);
  const g = verifyGraph({ nodes: [{ id: 'm', kind: 'module', name: 'OrderRow', file }], edges: [] }, { lens: 'dependencies', read: (p) => (p === file ? head : null), index });
  assert.equal(g.nodes[0].state, 'modified');
});

test('cleanPath keeps paths inside the checkout only', () => {
  assert.equal(cleanPath('./web/src/a.ts'), 'web/src/a.ts');
  assert.equal(cleanPath('web/../api/x'), 'api/x');
  for (const bad of ['/etc/passwd', '../x', 'a/../../x', '', '.', 'a\\b']) assert.equal(cleanPath(bad), null, bad);
});

test('verifyGraph keeps what the code shows, fixes lines, marks changes, and calls unproven edges inferred', () => {
  const root = checkout();
  const code = checkoutFiles(root);
  const index = diffIndex(parseDiff(DIFF, 'acme/web'), repoPath);
  const out = {
    nodes: [
      { id: 'page', kind: 'page', name: 'OrdersPage', file: 'web/src/app/(shop)/orders/page.tsx' },
      { id: 'list', kind: 'component', name: 'OrderList', file: 'web/src/components/OrderList.tsx', line: 40, endLine: 5 },
      { id: 'row', kind: 'component', name: '<OrderRow>', file: 'web/src/components/OrderRow.tsx', line: 1, endLine: 3 },
      { id: 'ghost', kind: 'component', name: 'GhostThing', file: 'web/src/components/OrderRow.tsx' }, // not in that file
      { id: 'nofile', kind: 'component', name: 'Floating' }, // only tables, externals and actors may lack a file
      { id: 'escape', kind: 'module', name: 'passwd', file: '../../etc/passwd' },
      { id: 'legacy', kind: 'function', name: 'legacyRows', file: 'web/src/components/OrderList.tsx', removed: true },
      { id: 'fake-removed', kind: 'function', name: 'neverThere', file: 'web/src/components/OrderList.tsx', removed: true },
      { id: 'db', kind: 'table', name: 'order' },
      { id: 'list', kind: 'component', name: 'Duplicate id' },
    ],
    edges: [
      { from: 'page', to: 'list', kind: 'renders' },
      { from: 'list', to: 'row', kind: 'renders' },
      { from: 'row', to: 'list', kind: 'renders' }, // OrderRow never names OrderList
      { from: 'list', to: 'row', kind: 'renders' }, // twice
      { from: 'list', to: 'ghost', kind: 'renders' }, // to a dropped node
      { from: 'list', to: 'list', kind: 'calls' },
    ],
  };
  const g = verifyGraph(out, { lens: 'structure', ...code, index });
  assert.deepEqual(g.nodes.map((n) => n.name), ['OrdersPage', 'OrderList', '<OrderRow>', 'legacyRows', 'order']);
  assert.deepEqual(g.dropped, { nodes: 5, edges: 3 });
  const [page, list, row, legacy, db] = g.nodes;
  assert.equal(list.line, 2, 'the line is moved to where the name is');
  assert.equal(list.endLine, 5, 'an end not believed (before the moved start) is found from the braces');
  assert.equal(row.state, 'modified');
  assert.deepEqual(row.hunks, ['web:H1']);
  assert.equal(page.state, null, 'a file the diff does not touch is unchanged');
  assert.deepEqual([legacy.state, legacy.hunks], ['removed', ['web:H2']]);
  assert.equal(db.inferred, true);
  assert.deepEqual(g.edges.map((e) => [e.from, e.to, e.inferred]), [[page.id, list.id, false], [list.id, row.id, false], [row.id, list.id, true]]);
});

test('verifyGraph keeps only class members the file names, and checks flow steps', () => {
  const root = checkout();
  const code = checkoutFiles(root);
  const file = 'api/src/main/java/shop/OrderService.java';
  const out = {
    nodes: [
      { id: 's', kind: 'class', name: 'OrderService', file, members: ['charge(Order o)', 'refundAll()', 'repo'] },
      { id: 'u', kind: 'actor', name: 'User' },
      { id: 'r', kind: 'class', name: 'OrderRepository', file },
    ],
    edges: [],
    steps: [
      { from: 'u', to: 's', label: 'checkout' },
      { from: 's', to: 'r', label: 'save(order)' },
      { from: 'r', to: 's', label: 'Order', reply: true },
      { from: 's', to: 'nobody', label: 'x' },
    ],
  };
  const g = verifyGraph(out, { lens: 'flow', ...code, index: new Map() });
  assert.deepEqual(g.nodes[0].members, ['charge(Order o)', 'repo']);
  assert.deepEqual(g.steps.map((s) => [s.label, s.inferred]), [['checkout', true], ['save(order)', false], ['Order', false]]);
});

test('addLayouts wraps a page in every Next.js layout above it, from the root down', () => {
  const root = checkout();
  const code = checkoutFiles(root);
  const g = verifyGraph({ nodes: [{ id: 'p', kind: 'page', name: 'OrdersPage', file: 'web/src/app/(shop)/orders/page.tsx' }], edges: [] }, { lens: 'structure', ...code, index: new Map() });
  addLayouts(g, { ...code, index: new Map() });
  assert.deepEqual(g.nodes.map((n) => [n.kind, n.name]), [['page', 'OrdersPage'], ['layout', 'RootLayout'], ['layout', 'ShopLayout']]);
  const name = (id) => g.nodes.find((n) => n.id === id).name;
  assert.deepEqual(g.edges.map((e) => [name(e.from), name(e.to), e.kind, e.inferred]), [['RootLayout', 'ShopLayout', 'wraps', false], ['ShopLayout', 'OrdersPage', 'wraps', false]]);
  // a layout the model already named is reused, not drawn twice
  const again = addLayouts(g, { ...code, index: new Map() });
  assert.equal(again.nodes.length, 3);
  assert.equal(again.edges.length, 2);
});

test('safe leaves nothing that can end a Mermaid label or shape', () => {
  assert.equal(safe('a"] --> evil["x'), 'a ] --› evil[ x', 'no quote is left to end the label');
  assert.equal(safe('<img src=x onerror=alert(1)>'), '‹img src=x onerror=alert(1)›');
  assert.equal(safe('a;b#c|d`e{f}g&h\nnext'), 'a b c d e f g h next');
  assert.equal(safe('List<Order>'), 'List‹Order›');
});

test('toMermaid draws React trees as a flowchart, classes as a class diagram, a flow as a sequence', () => {
  const tree = { nodes: [{ id: 'n1', kind: 'layout', name: 'RootLayout', file: 'web/src/app/layout.tsx', line: 1, state: null }, { id: 'n2', kind: 'component', name: 'Row"]', file: 'web/src/c/Row.tsx', line: 4, state: 'modified' }], edges: [{ from: 'n1', to: 'n2', kind: 'wraps', label: '', inferred: false }], steps: [] };
  const t = toMermaid(tree, 'structure', PATHS);
  assert.equal(t.kind, 'flowchart');
  assert.match(t.text, /^flowchart TB/);
  assert.match(t.text, /n2\["Row \]<br\/><small>changed · component · web\/…\/c\/Row\.tsx:4<\/small>"\]/);
  assert.match(t.text, /n1 ==> n2/);
  const route = toMermaid({ nodes: [{ id: 'n1', kind: 'page', name: 'Shop', file: 'web/src/app/[locale]/(shop)/page.tsx', line: 1 }], edges: [], steps: [] }, 'structure', PATHS);
  assert.match(route.text, /page · web\/…\/\[locale\]\/\(shop\)\/page\.tsx</, 'a route file is named by its route');
  assert.match(t.text, /class n2 modified/);

  const classes = { nodes: [{ id: 'n1', kind: 'class', name: 'OrderService', members: ['charge(Order o)'], state: 'added' }, { id: 'n2', kind: 'class', name: 'BaseService', members: [] }], edges: [{ from: 'n1', to: 'n2', kind: 'extends', label: '', inferred: false }], steps: [] };
  const c = toMermaid(classes, 'structure');
  assert.equal(c.kind, 'class');
  assert.match(c.text, /class n1\["OrderService"\] \{\n {4}charge\(Order o\)\n {2}\}/);
  assert.match(c.text, /n2 <\|-- n1/);
  assert.match(c.text, /cssClass "n1" added/);
  assert.match(c.text, /cssClass "n1" nidn1/, 'each node has a class the dashboard finds it by, without a hyphen (cssClass refuses one)');
  assert.match(t.text, /class n2 nidn2/);

  const flow = { nodes: [{ id: 'n1', kind: 'actor', name: 'User' }, { id: 'n2', kind: 'endpoint', name: 'POST /api/orders', state: 'added' }], edges: [], steps: [{ from: 'n1', to: 'n2', label: 'submit; drop', reply: false, inferred: true }, { from: 'n2', to: 'n1', label: '201', reply: true }] };
  const s = toMermaid(flow, 'flow');
  assert.equal(s.kind, 'sequence');
  assert.match(s.text, /actor n1 as User\n {2}participant n2 as POST \/api\/orders \(new\)/);
  assert.match(s.text, /n1->>n2: submit drop \?\n {2}n2-->>n1: 201$/);
});

test('suggestLens follows the digest, else guesses from the files', () => {
  const fileOf = (id) => ({ a: { path: 'src/app/x/page.tsx' }, b: { path: 'src/main/java/hr/OrderResource.java' }, c: { path: 'src/main/java/hr/OrderService.java' }, d: { path: 'README.md' } })[id];
  assert.equal(suggestLens({ lens: 'calls', hunks: ['a'] }, fileOf), 'calls');
  assert.equal(suggestLens({ hunks: ['a'] }, fileOf), 'structure');
  assert.equal(suggestLens({ hunks: ['a', 'b'] }, fileOf), 'flow');
  assert.equal(suggestLens({ hunks: ['c'] }, fileOf), 'calls');
  assert.equal(suggestLens({ kind: 'docs', hunks: ['d'] }, fileOf), 'dependencies');
});

test('visualize draws a group from the checkout, keeps it next to the digest, and fails when nothing is real', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-visual-'));
  const root = checkout();
  // a stand-in for claude: the digest groups everything; a diagram names OrderList and OrderRow, or only ghosts
  const stub = path.join(dir, 'claude.cjs');
  fs.writeFileSync(stub, `#!/usr/bin/env node
let input = ''; process.stdin.on('data', (c) => (input += c)).on('end', () => {
  const tools = process.argv[process.argv.indexOf('--tools') + 1];
  const deny = process.argv.includes('--disallowedTools') ? process.argv[process.argv.indexOf('--disallowedTools') + 1] : 'nothing denied';
  const digest = { overview: { what: 'w', why: 'y', how: 'h' }, groups: [{ title: 'Rows', kind: 'fix', risk: 'low', why: '', how: '', hunks: ['web:H1', 'web:H2'], lens: 'structure' }] };
  const ghosts = input.includes('the DEPENDENCIES');
  const visual = { nodes: ghosts ? [{ id: 'x', kind: 'module', name: 'nope', file: 'web/none.ts' }] : [
    { id: 'p', kind: 'page', name: 'OrdersPage', file: 'web/src/app/(shop)/orders/page.tsx' },
    { id: 'l', kind: 'component', name: 'OrderList', file: 'web/src/components/OrderList.tsx' },
    { id: 'r', kind: 'component', name: 'OrderRow', file: 'web/src/components/OrderRow.tsx', endLine: 3 },
  ], edges: [{ from: 'p', to: 'l', kind: 'renders' }, { from: 'l', to: 'r', kind: 'renders' }], note: 'secret-x ' + tools + ' ' + deny };
  const out = input.includes('## What to draw') ? visual : digest;
  process.stdout.write(JSON.stringify({ structured_output: out, total_cost_usd: 0.03 }));
});
`);
  fs.chmodSync(stub, 0o755);
  const gh = {
    prInfo: async () => ({ number: 7, url: 'u', title: 'T', body: '', author: { login: 'a' }, state: 'OPEN', headRefOid: 'abc', headRefName: 'b' }),
    prDiff: async () => DIFF,
  };
  let released = 0;
  const source = { checkout: async () => ({ root, repos: ['web'], paths: { web: 'web' }, ...checkoutFiles(root), dirOf: repoPath, deny: ['Read(**/.env*)'], release: () => released++ }) };
  const digests = createDigests({ gh, dir, system: 's', askSystem: 'a', visualSystem: 'v', claude: stub, source, redact: (s) => s.replace('secret-x', '***') });
  const refs = [{ repo: 'acme/web', number: 7 }];
  const d = await digests.generate('t', refs);
  assert.equal((await digests.view('t', refs)).digest.groups[0].lens, 'structure', 'the digest suggests the view');

  // two viewers open the same diagram at once: one draws it, the other is told it is on its way, not refused
  const [out, second] = await Promise.all([digests.visualize('t', refs, { group: 'g1', lens: 'structure' }), digests.visualize('t', refs, { group: 'g1', lens: 'structure' })]);
  assert.deepEqual(second.drawing, ['g1:structure']);
  const v = out.visuals['g1:structure'];
  assert.equal(v.kind, 'flowchart');
  assert.deepEqual(v.nodes.map((n) => n.name), ['OrdersPage', 'OrderList', 'OrderRow', 'RootLayout', 'ShopLayout'], 'the layouts above the page are added');
  assert.equal(v.nodes.find((n) => n.name === 'OrderRow').state, 'modified');
  assert.match(v.mermaid, /n4 ==> n5\n {2}n5 ==> n1/);
  assert.equal(v.note, '*** Read,Grep,Glob Read(**/.env*)', 'redacted; the model read the checkout with read-only tools, secret files denied');
  assert.equal(released, 1);
  assert.deepEqual(out.drawing, []);
  assert.ok(fs.existsSync(path.join(dir, `${d.key}.${d.generatedAt}.visual.json`)));
  assert.equal((await digests.view('t', refs)).visuals['g1:structure'].kind, 'flowchart');

  // kept: asked again without force, the model is not called
  fs.writeFileSync(stub, '#!/bin/sh\nexit 1\n');
  assert.equal((await digests.visualize('t', refs, { group: 'g1', lens: 'structure' })).visuals['g1:structure'].kind, 'flowchart');
  const failed = await digests.visualize('t', refs, { group: 'g1', lens: 'calls' });
  assert.match(failed.visuals['g1:calls'].error, /claude/);

  await assert.rejects(digests.visualize('t', refs, { group: 'g9', lens: 'flow' }), /not in the summary/);
  await assert.rejects(digests.visualize('t', refs, { group: 'g1', lens: 'treemap' }), /no such view/);
});

test('visualize says so when nothing the model named is in the code', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-visual-'));
  const stub = path.join(dir, 'claude.cjs');
  fs.writeFileSync(stub, `#!/usr/bin/env node
let input = ''; process.stdin.on('data', (c) => (input += c)).on('end', () => {
  const out = input.includes('## What to draw') ? { nodes: [{ id: 'x', kind: 'module', name: 'nope', file: 'web/none.ts' }], edges: [] } : { overview: { what: 'w', why: 'y', how: 'h' }, groups: [{ title: 'Rows', kind: 'fix', risk: 'low', why: '', how: '', hunks: ['web:H1', 'web:H2'] }] };
  process.stdout.write(JSON.stringify({ structured_output: out, total_cost_usd: 0 }));
});
`);
  fs.chmodSync(stub, 0o755);
  const gh = { prInfo: async () => ({ number: 7, url: 'u', title: 'T', body: '', author: { login: 'a' }, state: 'OPEN', headRefOid: 'abc', headRefName: 'b' }), prDiff: async () => DIFF };
  const source = { checkout: async () => { const root = checkout(); return { root, repos: ['web'], paths: { web: 'web' }, ...checkoutFiles(root), dirOf: repoPath }; } };
  const digests = createDigests({ gh, dir, system: 's', askSystem: 'a', visualSystem: 'v', claude: stub, source });
  const refs = [{ repo: 'acme/web', number: 7 }];
  await digests.generate('t', refs);
  const out = await digests.visualize('t', refs, { group: 'g1', lens: 'dependencies' });
  assert.match(out.visuals['g1:dependencies'].error, /nothing the model named could be found/);
});
