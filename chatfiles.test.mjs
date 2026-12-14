import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { attachmentsSection, chatFile, chatRefs, checkFiles, MAX_FILES_BYTES, pickImages, pruneChatFiles, servedType, storeFiles } from './chatfiles.mjs';
import { createProject } from './project.mjs';

const FACTORY = path.dirname(fileURLToPath(import.meta.url));
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const SAMPLES = {
  'a.png': PNG,
  'a.jpg': Buffer.from('ffd8ffe000104a464946', 'hex'),
  'a.jpeg': Buffer.from('ffd8ffe000104a464946', 'hex'),
  'a.gif': Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1'),
  'a.webp': Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 ')]),
  'a.pdf': Buffer.from('%PDF-1.7\n%…'),
  'a.txt': Buffer.from('plain text ✓'),
  'a.md': Buffer.from('# Title\n'),
  'a.json': Buffer.from('{"a":1}'),
  'a.csv': Buffer.from('a,b\n1,2\n'),
  'a.log': Buffer.from('12:00 started\n'),
};
const file = (name, bytes = SAMPLES[name] ?? PNG) => ({ name, data: b64(bytes) });
const UUID = '0b6f6a7e-3c1d-4c8e-9a51-2f4d5e6a7b8c';
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-chatfiles-')));

test('checkFiles takes every allowed type, with the type from the table', () => {
  const names = Object.keys(SAMPLES);
  const out = [...checkFiles(names.slice(0, 6).map((n) => file(n))), ...checkFiles(names.slice(6).map((n) => file(n)))];
  assert.deepEqual(out.map((f) => f.ext), ['png', 'jpg', 'jpg', 'gif', 'webp', 'pdf', 'txt', 'md', 'json', 'csv', 'log']);
  assert.deepEqual(out.map((f) => f.type), ['image/png', 'image/jpeg', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain', 'text/markdown', 'application/json', 'text/csv', 'text/plain']);
  assert.deepEqual(checkFiles(undefined), []);
  assert.deepEqual(checkFiles(null), []);
  assert.deepEqual(checkFiles([]), []);
  assert.equal(checkFiles([file('SHOT.PNG', PNG)])[0].ext, 'png'); // the extension's case doesn't matter
});

test('checkFiles refuses what is not on the table or does not match its name, naming the file', () => {
  assert.throws(() => checkFiles([file('export.zip', Buffer.from('PK\x03\x04'))]), /^Error: export\.zip: this type can't be attached/);
  assert.throws(() => checkFiles([file('x.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))]), /x\.svg: this type can't be attached/);
  assert.throws(() => checkFiles([file('x.html', Buffer.from('<script>alert(1)</script>'))]), /x\.html: this type can't be attached/);
  assert.throws(() => checkFiles([file('noext', Buffer.from('hi'))]), /noext: this type can't be attached/);
  assert.throws(() => checkFiles([file('x.png', Buffer.from('<html><script>alert(1)</script>'))]), /x\.png isn't a png file/);
  assert.throws(() => checkFiles([file('x.webp', Buffer.from('RIFF\x00\x00\x00\x00WAVEfmt '))]), /x\.webp isn't a webp file/);
  assert.throws(() => checkFiles([file('x.pdf', PNG)]), /x\.pdf isn't a pdf file/);
  assert.throws(() => checkFiles([file('x.txt', Buffer.from('a\x00b'))]), /x\.txt isn't a text file/);
  assert.throws(() => checkFiles([file('x.log', Buffer.from([0xc3, 0x28]))]), /x\.log isn't a text file/); // not UTF-8
  assert.throws(() => checkFiles([{ name: 'x.png', data: '%%%' }]), /x\.png: its content isn't base64/);
  assert.throws(() => checkFiles([{ name: 'x.png' }]), /x\.png: its content isn't base64/);
  assert.throws(() => checkFiles([file('x.txt', Buffer.alloc(0))]), /x\.txt is empty/);
  assert.throws(() => checkFiles([{ name: 7, data: b64(PNG) }]), /file 1: a file needs a name/);
  assert.throws(() => checkFiles(['x.png']), /file 1: a file needs a name/);
});

test('checkFiles holds a message to 10 files, 20 MB in total, and a list', () => {
  assert.equal(checkFiles(Array.from({ length: 10 }, (_, i) => file(`${i}.png`))).length, 10);
  assert.throws(() => checkFiles(Array.from({ length: 11 }, (_, i) => file(`${i}.png`))), /^Error: at most 10 files in one message$/);
  assert.throws(() => checkFiles({ name: 'x.png', data: b64(PNG) }), /files must be a list/);
  assert.throws(() => checkFiles('x.png'), /files must be a list/);
  const full = Buffer.concat([PNG, Buffer.alloc(MAX_FILES_BYTES - PNG.length)]);
  assert.equal(checkFiles([file('big.png', full)])[0].bytes.length, MAX_FILES_BYTES); // one file may use all of it
  assert.throws(() => checkFiles([file('big.png', Buffer.concat([full, Buffer.alloc(1)]))]), /^Error: big\.png is 21 MB: a message takes at most 20 MB of files$/);
  const half = Buffer.concat([PNG, Buffer.alloc(MAX_FILES_BYTES / 2 - PNG.length)]);
  assert.throws(() => checkFiles([file('a.png', half), file('b.png', half), file('c.txt', Buffer.from('x'))]), /^Error: with c\.txt the files come to 21 MB/);
});

test('storeFiles names the files itself and keeps the original name for display only', () => {
  const dir = path.join(tmp(), 'chat-files');
  const files = checkFiles([file('../x.png', PNG), file('/etc/passwd.txt', Buffer.from('root')), file('a/b.png', PNG), file('notes\u0007\u001b[31m.md', Buffer.from('# hi'))]);
  const out = storeFiles(dir, UUID, files);
  assert.deepEqual(out, [
    { name: 'x.png', type: 'image/png', size: PNG.length, file: '01.png' },
    { name: 'passwd.txt', type: 'text/plain', size: 4, file: '02.txt' },
    { name: 'b.png', type: 'image/png', size: PNG.length, file: '03.png' },
    { name: 'notes[31m.md', type: 'text/markdown', size: 4, file: '04.md' },
  ]);
  assert.deepEqual(fs.readdirSync(dir), [UUID]);
  assert.deepEqual(fs.readdirSync(path.join(dir, UUID)), ['01.png', '02.txt', '03.png', '04.md']);
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), 'x.png')));
  assert.equal(checkFiles([file(`${'n'.repeat(200)}.png`)])[0].name, `${'n'.repeat(116)}.png`);
  assert.throws(() => storeFiles(dir, '../evil', files), /bad message id/);
  assert.throws(() => storeFiles(dir, UUID, files), /EEXIST/); // never into a folder that exists
  assert.equal(fs.readdirSync(path.join(dir, UUID)).length, 4); // and that folder is left alone
});

test('storeFiles removes the message folder when a write fails, and refuses a chat-files that is a symlink', () => {
  const root = tmp();
  const dir = path.join(root, 'chat-files');
  const bad = [{ name: 'a.png', ext: 'png', type: 'image/png', bytes: PNG }, { name: 'b.png', ext: 'png', type: 'image/png', bytes: null }];
  assert.throws(() => storeFiles(dir, UUID, bad));
  assert.deepEqual(fs.readdirSync(dir), []);
  const elsewhere = tmp();
  const linked = path.join(root, 'linked');
  fs.symlinkSync(elsewhere, linked);
  assert.throws(() => storeFiles(linked, UUID, checkFiles([file('a.png')])), /isn't a plain folder/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('chatFile answers only for a file listed on a message still in the chat, never through a symlink', () => {
  const dir = path.join(tmp(), 'chat-files');
  const files = storeFiles(dir, UUID, checkFiles([file('a.png'), file('b.log', Buffer.from('x'))]));
  const chat = [{ id: UUID, from: 'manager', text: '', files }];
  assert.equal(chatFile(dir, chat, UUID, '01.png'), path.join(dir, UUID, '01.png'));
  assert.equal(chatFile(dir, chat, UUID, '02.log'), path.join(dir, UUID, '02.log'));
  const other = '1b6f6a7e-3c1d-4c8e-9a51-2f4d5e6a7b8c';
  assert.equal(chatFile(dir, chat, other, '01.png'), null); // unknown id
  assert.equal(chatFile(dir, chat, UUID, '03.png'), null); // not on the message
  assert.equal(chatFile(dir, chat, UUID, '02.png'), null);
  assert.equal(chatFile(dir, chat, '..', '01.png'), null);
  assert.equal(chatFile(dir, chat, UUID, '../state.json'), null);
  assert.equal(chatFile(dir, [{ id: '..', files: [{ file: '01.png' }] }], '..', '01.png'), null);
  assert.equal(chatFile(dir, [{ id: UUID, files: [{ file: '../../x' }] }], UUID, '../../x'), null);
  assert.equal(chatFile(dir, [], UUID, '01.png'), null); // pruned from the chat
  assert.equal(chatFile(dir, [{ id: UUID, from: 'manager', text: 'old, no files' }], UUID, '01.png'), null);

  // a symlink planted in the folder, for a file that is listed
  const secret = path.join(path.dirname(dir), 'secret.txt');
  fs.writeFileSync(secret, 'key');
  fs.rmSync(path.join(dir, UUID, '02.log'));
  fs.symlinkSync(secret, path.join(dir, UUID, '02.log'));
  assert.equal(chatFile(dir, chat, UUID, '02.log'), null);
  // and a message folder that is itself a symlink
  const away = tmp();
  fs.writeFileSync(path.join(away, '01.png'), PNG);
  fs.rmSync(path.join(dir, UUID), { recursive: true });
  fs.symlinkSync(away, path.join(dir, UUID));
  assert.equal(chatFile(dir, chat, UUID, '01.png'), null);
});

test('servedType: images and PDFs as themselves, every text type as plain text', () => {
  assert.equal(servedType('01.png'), 'image/png');
  assert.equal(servedType('01.jpg'), 'image/jpeg');
  assert.equal(servedType('01.pdf'), 'application/pdf');
  for (const ext of ['txt', 'md', 'json', 'csv', 'log']) assert.equal(servedType(`01.${ext}`), 'text/plain; charset=utf-8');
  assert.equal(servedType('01.html'), null);
});

test('pruneChatFiles deletes only the folders of messages no longer in the chat', () => {
  const root = tmp();
  const dir = path.join(root, 'chat-files');
  const kept = '2b6f6a7e-3c1d-4c8e-9a51-2f4d5e6a7b8c';
  storeFiles(dir, UUID, checkFiles([file('a.png')]));
  storeFiles(dir, kept, checkFiles([file('a.png')]));
  const outside = tmp();
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'x');
  fs.symlinkSync(outside, path.join(dir, 'planted'));
  assert.equal(pruneChatFiles(dir, [{ from: 'ceo', text: 'hi' }, { id: kept, from: 'manager', text: 'x' }]), 2);
  assert.deepEqual(fs.readdirSync(dir), [kept]);
  assert.deepEqual(fs.readdirSync(outside), ['keep.txt']); // a symlink is removed, never followed
  assert.equal(pruneChatFiles(path.join(root, 'none'), []), 0);
});

/** A project with a fake gh, for its routes. */
function project({ DRY = true, gh = new Proxy({}, { get: () => async () => undefined }), redact = (s) => s } = {}) {
  const home = tmp();
  const dir = path.join(home, 'projects', 'demo');
  fs.mkdirSync(dir, { recursive: true });
  const def = { slug: 'demo', name: 'Demo', label: 'factory', issues: { mode: 'one', repo: 'o/api' }, repos: [{ name: 'api', github: 'o/api', defaultBranch: 'main' }] };
  const dirs = { logs: path.join(home, 'logs'), runs: path.join(home, 'runs') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const ctx = {
    config: { agents: ['ana'], port: 1, sessionMinutes: {}, maxFixRounds: 3, autoMerge: false, explore: {}, digest: {}, claude: 'false', model: '' },
    FACTORY, HOME: home, DRY, dirs, redact, IMPECCABLE: '', health: { tools: [] }, MAX_WORKERS: 1, runs: new Map(), busy: {},
    preview: { current: () => null, stop: async () => undefined, index: 1 },
    stopping: () => false, activeAgents: () => ['ana'], agentIndex: () => 1, changed: () => undefined, scheduleTick: () => undefined,
    trimRuns: () => undefined, secretsFor: () => ({}), takenBases: () => new Set(), setWorkers: () => undefined,
    gh,
  };
  return { p: createProject(def, ctx), dir, ctx, def };
}

test('POST /api/ceo stores checked files on the message, and writes nothing when a check fails', () => {
  const { p, dir } = project();
  const send = (b) => p.routes['POST /api/ceo'](b);
  const folders = () => (fs.existsSync(path.join(dir, 'chat-files')) ? fs.readdirSync(path.join(dir, 'chat-files')).length : 0);
  const chat = () => p.snapshot().chat;

  for (const bad of [
    { text: 'see', files: [file('a.png'), file('x.zip', Buffer.from('PK'))] },
    { text: 'see', files: [file('a.png'), file('x.png', Buffer.from('<html>'))] },
    { text: 'see', files: Array.from({ length: 11 }, (_, i) => file(`${i}.png`)) },
    { text: 'see', files: 'a.png' },
    { text: 'x'.repeat(100000), files: [file('a.png')] },
    { text: '   ' },
  ]) {
    assert.throws(() => send(bad));
    assert.equal(folders(), 0);
    assert.equal(chat().length, 0);
  }

  send({ text: 'plain' });
  assert.equal(folders(), 0);
  assert.match(chat()[0].id, /^[0-9a-f-]{36}$/); // every manager message has an id now
  assert.equal(chat()[0].mode, undefined);
  assert.equal(chat()[0].files, undefined);

  send({ text: '', files: [file('shot.png'), file('../../server.log', Buffer.from('err'))] }); // files alone are a message
  const m = chat()[1];
  assert.deepEqual(m.files, [{ name: 'shot.png', type: 'image/png', size: PNG.length, file: '01.png' }, { name: 'server.log', type: 'text/plain', size: 3, file: '02.log' }]);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'chat-files', m.id)), ['01.png', '02.log']);
  assert.equal(p.chatFile(m.id, '01.png'), path.join(dir, 'chat-files', m.id, '01.png'));
  assert.equal(p.chatFile(chat()[0].id, '01.png'), null);

  send({ text: 'plan it', mode: 'plan', files: [file('a.png')] });
  assert.equal(chat()[2].mode, 'plan');
  assert.equal(folders(), 2);
});

test('a project prunes attachment folders no message names when it loads', () => {
  const home = project();
  const stray = path.join(home.dir, 'chat-files', UUID);
  fs.mkdirSync(stray, { recursive: true });
  fs.writeFileSync(path.join(stray, '01.png'), PNG);
  createProject(home.def, home.ctx);
  assert.deepEqual(fs.readdirSync(path.join(home.dir, 'chat-files')), []);
});

test('a filed issue takes only refs to images of the run’s messages, each once', () => {
  const chat = [
    { id: UUID, text: 'see', files: [{ name: 'a.png', type: 'image/png', size: 9, file: '01.png' }, { name: 'b.log', type: 'text/plain', size: 3, file: '02.log' }] },
    { from: 'manager', text: 'an old message: no id, no files' },
    { id: '2b6f6a7e-3c1d-4c8e-9a51-2f4d5e6a7b8c', mode: 'plan', text: 'x', files: [{ name: 'c.webp', type: 'image/webp', size: 9, file: '01.webp' }] },
  ];
  const refs = chatRefs(chat, '/p/chat-files');
  assert.deepEqual(refs.map((r) => [r.ref, r.image, r.path]), [['m1.1', true, `/p/chat-files/${UUID}/01.png`], ['m1.2', false, `/p/chat-files/${UUID}/02.log`], ['m3.1', true, '/p/chat-files/2b6f6a7e-3c1d-4c8e-9a51-2f4d5e6a7b8c/01.webp']]);
  // a text file, another run's ref (m4: this run has three messages), made-up ones and a duplicate
  const { images, dropped } = pickImages(refs, ['m1.1', 'm1.2', 'm4.1', 'm2.1', '../../etc/passwd', 'm3.1', ' m1.1 ', 7]);
  assert.deepEqual(images.map((a) => a.ref), ['m1.1', 'm3.1']);
  assert.deepEqual(dropped, ['m1.2', 'm4.1', 'm2.1', '../../etc/passwd', '7']);
  assert.deepEqual(pickImages(refs, undefined), { images: [], dropped: [] });
  assert.deepEqual(pickImages(refs, 'm1.1'), { images: [], dropped: [] }); // not a list: nothing
});

test('the attachments section links the uploaded images, and leaves out a failed upload', () => {
  assert.equal(attachmentsSection([{ name: 'shot [1].png', url: 'https://u/1' }, { name: 'b.png', url: null }]), '\n\n### Attachments\n\n![shot 1.png](https://u/1)');
  assert.equal(attachmentsSection([{ name: 'b.png', url: null }]), '');
  assert.equal(attachmentsSection([]), '');
});

test('a plan request is filed with every image it carries: uploaded, linked, redacted, kept for its sessions', async () => {
  const calls = [];
  const gh = new Proxy({}, {
    get: (_, name) => async (...args) => {
      calls.push([name, ...args]);
      if (name === 'createIssue') return 41;
      if (name === 'uploadEvidence') {
        if (args[1].endsWith('03.gif')) throw new Error('HTTP 502');
        return `https://github.com/o/api/blob/factory-evidence/${args[1]}?raw=true`;
      }
      return undefined;
    },
  });
  const { p, dir } = project({ DRY: false, gh, redact: (s) => String(s).replaceAll('sk-SECRET', '[redacted]') });
  const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
  p.routes['POST /api/ceo']({ text: 'ratings', mode: 'plan', files: [file('shot.png'), file('server.log', Buffer.from('key sk-SECRET')), file('anim.gif', GIF)] });
  const c = p.snapshot().chat[0];
  c.intake = { title: 'Ratings', summary: 'the log shows sk-SECRET', questions: [] };
  await p.routes['POST /api/ceo/intake']({ id: c.id, answers: {} });

  const uploads = calls.filter((x) => x[0] === 'uploadEvidence');
  assert.deepEqual(uploads.map((x) => [x[1], x[2]]), [['o/api', `chat/${c.id}/01.png`], ['o/api', `chat/${c.id}/03.gif`]]); // the log is never uploaded
  const [, repo, { body }] = calls.find((x) => x[0] === 'createIssue');
  assert.equal(repo, 'o/api');
  assert.match(body, new RegExp(`\\n\\n### Attachments\\n\\n!\\[shot\\.png\\]\\(https://github\\.com/o/api/blob/factory-evidence/chat/${c.id}/01\\.png\\?raw=true\\)$`));
  assert.doesNotMatch(body, /anim\.gif|sk-SECRET/); // the failed upload is left out; the whole body is redacted
  assert.ok(p.snapshot().activity.some((a) => /could not attach anim\.gif to "Ratings": HTTP 502/.test(a.text)));

  const job = p.snapshot().jobs.find((j) => j.issue === 41);
  const copies = path.join(dir, 'evidence', job.id, 'chat');
  assert.deepEqual(job.attachments, [
    { name: 'shot.png', file: path.join(copies, '01.png'), url: `https://github.com/o/api/blob/factory-evidence/chat/${c.id}/01.png?raw=true` },
    { name: 'anim.gif', file: path.join(copies, '02.gif'), url: null },
  ]);
  assert.deepEqual(fs.readFileSync(path.join(copies, '01.png')), PNG);
  assert.equal(p.evidenceFile(job.id, 'chat', '02.gif'), path.join(copies, '02.gif'));
});

test('a dry run files nothing and says how many images it would attach', async () => {
  const calls = [];
  const gh = new Proxy({}, { get: (_, name) => async (...args) => void calls.push([name, ...args]) });
  const { p } = project({ gh });
  p.routes['POST /api/ceo']({ text: 'ratings', mode: 'plan', files: [file('shot.png'), file('a.log')] });
  const c = p.snapshot().chat[0];
  c.intake = { title: 'Ratings', summary: '', questions: [] };
  await p.routes['POST /api/ceo/intake']({ id: c.id, answers: {} });
  assert.deepEqual(calls.filter((x) => ['uploadEvidence', 'createIssue'].includes(x[0])), []);
  assert.deepEqual(p.snapshot().activity.slice(0, 2).map((a) => a.text), ['dry run: would attach 1 image to "Ratings"', 'dry run: would file "Ratings" in o/api for a plan']);
});
