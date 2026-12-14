// Attachments on the manager's chat messages: what may be attached, how it is stored, and which stored file may be
// served back. Pure rules over a folder, so they are tested without a server.
//
// Files live in <project>/chat-files/<message id>/01.png, 02.log, …: the folder is a server-made UUID and the names
// are an index and the extension from TYPES, never anything from the request. A file is served only while its message
// is in the chat, and pruneChatFiles deletes the folders of the messages that left it.
import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_FILES = 10;
export const MAX_FILES_BYTES = 20 * 1024 * 1024;
const MAX_NAME = 120;

const TEXT = 'text/plain; charset=utf-8';
/** extension → the stored extension, the MIME type recorded on the message, and the content check. */
const TYPES = {
  png: { ext: 'png', type: 'image/png', magic: [[0, '89504e47']] },
  jpg: { ext: 'jpg', type: 'image/jpeg', magic: [[0, 'ffd8ff']] },
  gif: { ext: 'gif', type: 'image/gif', magic: [[0, '47494638']] }, // GIF8
  webp: { ext: 'webp', type: 'image/webp', magic: [[0, '52494646'], [8, '57454250']] }, // RIFF....WEBP
  pdf: { ext: 'pdf', type: 'application/pdf', magic: [[0, '255044462d']] }, // %PDF-
  txt: { ext: 'txt', type: 'text/plain' },
  md: { ext: 'md', type: 'text/markdown' },
  json: { ext: 'json', type: 'application/json' },
  csv: { ext: 'csv', type: 'text/csv' },
  log: { ext: 'log', type: 'text/plain' },
};
TYPES.jpeg = TYPES.jpg;
const typeOf = (ext) => (Object.hasOwn(TYPES, ext) ? TYPES[ext] : null);
const STORED = Object.keys(TYPES).filter((k) => TYPES[k].ext === k);
const ALLOWED = STORED.join(', ');
const STORED_NAME = new RegExp(`^\\d{2}\\.(${STORED.join('|')})$`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const mb = (n) => `${Math.ceil(n / (1024 * 1024))} MB`;

/** The original name, for display only: its last path part, no control characters, at most 120 characters (the extension kept). */
function displayName(name) {
  const base = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  const ext = path.extname(base);
  return base.length <= MAX_NAME ? base : base.slice(0, Math.max(0, MAX_NAME - ext.length)) + ext.slice(0, MAX_NAME);
}

function sameContent(t, bytes) {
  if (t.magic) return t.magic.every(([at, hex]) => bytes.subarray(at, at + hex.length / 2).toString('hex') === hex);
  return !bytes.includes(0) && isUtf8(bytes);
}

/**
 * The attachments of a message, checked: [{ name, ext, type, bytes }]. `list` is the request's `files` (absent, or an
 * array of { name, data: base64 }). The type comes from the extension and the content must match it; the client's
 * MIME type is never read. Throws a message the composer shows as it is, naming the file.
 */
export function checkFiles(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error('files must be a list');
  if (list.length > MAX_FILES) throw new Error(`at most ${MAX_FILES} files in one message`);
  let total = 0;
  return list.map((f, i) => {
    const name = typeof f?.name === 'string' ? displayName(f.name) : '';
    if (!name) throw new Error(`file ${i + 1}: a file needs a name`);
    const t = typeOf(path.extname(name).slice(1).toLowerCase());
    if (!t) throw new Error(`${name}: this type can't be attached (${ALLOWED})`);
    if (typeof f.data !== 'string' || f.data.length % 4 !== 0 || !BASE64.test(f.data)) throw new Error(`${name}: its content isn't base64`);
    const bytes = Buffer.from(f.data, 'base64');
    if (!bytes.length) throw new Error(`${name} is empty`);
    total += bytes.length;
    if (bytes.length > MAX_FILES_BYTES) throw new Error(`${name} is ${mb(bytes.length)}: a message takes at most ${mb(MAX_FILES_BYTES)} of files`);
    if (total > MAX_FILES_BYTES) throw new Error(`with ${name} the files come to ${mb(total)}: a message takes at most ${mb(MAX_FILES_BYTES)} of files`);
    if (!sameContent(t, bytes)) throw new Error(t.magic ? `${name} isn't a ${t.ext} file: its content doesn't match its name` : `${name} isn't a text file: it must be UTF-8 with no NUL bytes`);
    return { name, ext: t.ext, type: t.type, bytes };
  });
}

/** `dir` is a real folder, not a symlink (lstat), or absent. Throws when it is anything else. */
function realFolder(dir) {
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
  if (!st.isDirectory()) throw new Error(`${dir} isn't a plain folder`); // lstat: a symlink is never a directory
  return true;
}

/**
 * Writes checked files (from checkFiles) to `<dir>/<id>/01.ext`, … and returns what the message records:
 * [{ name, type, size, file }]. `dir` is the project's chat-files folder; it must be a plain folder inside its parent.
 * On a failure the message's folder is removed and the error thrown, so nothing is left half-written.
 */
export function storeFiles(dir, id, files) {
  if (!UUID.test(id)) throw new Error('bad message id');
  if (!realFolder(dir)) fs.mkdirSync(dir);
  // defence in depth: the project folder itself may sit behind a symlink, but chat-files must be its own child
  if (fs.realpathSync(dir) !== path.join(fs.realpathSync(path.dirname(dir)), path.basename(dir))) throw new Error('chat-files is outside the project');
  const folder = path.join(dir, id);
  fs.mkdirSync(folder); // throws if it exists: it is never someone else's folder that is removed below
  try {
    return files.map((f, i) => {
      const file = `${String(i + 1).padStart(2, '0')}.${f.ext}`;
      fs.writeFileSync(path.join(folder, file), f.bytes, { flag: 'wx' });
      return { name: f.name, type: f.type, size: f.bytes.length, file };
    });
  } catch (err) {
    fs.rmSync(folder, { recursive: true, force: true });
    throw err;
  }
}

/**
 * The absolute path of a stored file for the GET route, or null: the id is a UUID, the name a generated one, the file
 * is listed on a message still in `chat`, and every part of the path under `dir` is a plain folder or file (lstat: no
 * symlinks).
 */
export function chatFile(dir, chat, id, file) {
  if (typeof id !== 'string' || typeof file !== 'string' || !UUID.test(id) || !STORED_NAME.test(file)) return null;
  if (!chat.some((c) => c.id === id && Array.isArray(c.files) && c.files.some((f) => f?.file === file))) return null;
  const root = path.resolve(dir);
  const abs = path.resolve(root, id, file);
  if (!abs.startsWith(root + path.sep)) return null; // defence in depth: the patterns above already rule out .. and /
  try {
    if (!realFolder(root) || !realFolder(path.dirname(abs))) return null;
    return fs.lstatSync(abs).isFile() ? abs : null;
  } catch {
    return null;
  }
}

/** The content type a stored file is served with: text of every kind as plain text, so nothing renders as a page. */
export function servedType(file) {
  const t = typeOf(path.extname(file).slice(1));
  return !t ? null : t.magic ? t.type : TEXT;
}

// ---------- the CEO's view of them, and what it may carry into the issues it files ----------

const sizeText = (n) => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * The attachments of the messages one CEO run is handed, each with its ref: "m2.1" is the first file of the run's
 * second message. Numbered from the run's own list, so the task and the report's handling agree without keeping a map.
 * Returns [{ ref, id, name, type, size, file, path, image }]; `path` is where the session reads it.
 */
export function chatRefs(chat, dir) {
  return chat.flatMap((c, i) =>
    (c.id && Array.isArray(c.files) ? c.files : []).map((f, k) => ({
      ref: `m${i + 1}.${k + 1}`, id: c.id, name: f.name, type: f.type, size: f.size, file: f.file,
      path: path.join(dir, c.id, f.file), image: String(f.type).startsWith('image/'),
    })),
  );
}

/** The lines listing a message's attachments under it in the CEO's task. */
export const attachmentLines = (refs, id) => refs.filter((a) => a.id === id).map((a) => `Attached [${a.ref}] ${a.name} (${a.type}, ${sizeText(a.size)}): ${a.path}`);

/**
 * The images a filed issue takes from the CEO's `attachments` (its refs): only refs to images of this run's messages,
 * each once. Returns { images, dropped }: `dropped` the refs left out (a text file, another run's, made up), as given.
 */
export function pickImages(refs, wanted) {
  const images = [];
  const dropped = [];
  for (const w of Array.isArray(wanted) ? wanted : []) {
    const a = refs.find((r) => r.ref === String(w).trim());
    if (!a?.image) dropped.push(String(w).slice(0, 40));
    else if (!images.includes(a)) images.push(a);
  }
  return { images, dropped };
}

/** The "### Attachments" section a filed body ends with: the uploaded images ([{ name, url }]; one without a url is left out). */
export function attachmentsSection(images) {
  const up = images.filter((m) => m.url);
  if (!up.length) return '';
  return `\n\n### Attachments\n\n${up.map((m) => `![${m.name.replace(/[[\]\\]/g, '')}](${m.url})`).join('\n')}`;
}

/**
 * Deletes every entry of `dir` that isn't the folder of a message in `chat` (a symlink is removed itself, never
 * followed). Returns how many it deleted. Run after every trim of the chat and once at load.
 */
export function pruneChatFiles(dir, chat) {
  if (!realFolder(dir)) return 0;
  const keep = new Set(chat.map((c) => c?.id));
  let n = 0;
  for (const name of fs.readdirSync(dir)) {
    if (keep.has(name)) continue;
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    n += 1;
  }
  return n;
}
