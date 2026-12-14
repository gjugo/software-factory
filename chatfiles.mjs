// Attachments on the manager's chat messages: what may be attached, how it is stored, and which stored file may be
// served back. Pure rules over a folder, so they are tested without a server.
//
// Files live in <project>/chat-files/<message id>/01.png, 02.log, …: the folder is a server-made UUID and the names
// are an index and the extension from TYPES, never anything from the request. A file is served only while its message
// is in the chat, and pruneChatFiles deletes the folders of the messages that left it.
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
  jpeg: { ext: 'jpg', type: 'image/jpeg', magic: [[0, 'ffd8ff']] },
  gif: { ext: 'gif', type: 'image/gif', magic: [[0, '47494638']] }, // GIF8
  webp: { ext: 'webp', type: 'image/webp', magic: [[0, '52494646'], [8, '57454250']] }, // RIFF....WEBP
  pdf: { ext: 'pdf', type: 'application/pdf', magic: [[0, '255044462d']] }, // %PDF-
  txt: { ext: 'txt', type: 'text/plain' },
  md: { ext: 'md', type: 'text/markdown' },
  json: { ext: 'json', type: 'application/json' },
  csv: { ext: 'csv', type: 'text/csv' },
  log: { ext: 'log', type: 'text/plain' },
};
const ALLOWED = 'png, jpg, gif, webp, pdf, txt, md, json, csv, log';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const STORED_NAME = /^\d{2}\.(png|jpg|gif|webp|txt|md|json|csv|log|pdf)$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const mb = (n) => `${Math.ceil(n / (1024 * 1024))} MB`;

/** The original name, for display only: its last path part, no control characters, at most 120 characters (the extension kept). */
function displayName(name) {
  const base = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  const ext = path.extname(base);
  return base.length <= MAX_NAME ? base : base.slice(0, Math.max(0, MAX_NAME - ext.length)) + ext.slice(0, MAX_NAME);
}

function sameContent(t, bytes) {
  if (t.magic) return t.magic.every(([at, hex]) => bytes.subarray(at, at + hex.length / 2).toString('hex') === hex);
  if (bytes.includes(0)) return false;
  try {
    utf8.decode(bytes);
    return true;
  } catch {
    return false;
  }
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
    const label = name || `file ${i + 1}`;
    if (!name) throw new Error(`${label}: a file needs a name`);
    const ext = path.extname(name).slice(1).toLowerCase();
    const t = Object.hasOwn(TYPES, ext) ? TYPES[ext] : null;
    if (!t) throw new Error(`${label}: this type can't be attached (${ALLOWED})`);
    if (typeof f.data !== 'string' || f.data.length % 4 !== 0 || !BASE64.test(f.data)) throw new Error(`${label}: its content isn't base64`);
    const bytes = Buffer.from(f.data, 'base64');
    if (!bytes.length) throw new Error(`${label} is empty`);
    total += bytes.length;
    if (bytes.length > MAX_FILES_BYTES) throw new Error(`${label} is ${mb(bytes.length)}: a message takes at most ${mb(MAX_FILES_BYTES)} of files`);
    if (total > MAX_FILES_BYTES) throw new Error(`with ${label} the files come to ${mb(total)}: a message takes at most ${mb(MAX_FILES_BYTES)} of files`);
    if (!sameContent(t, bytes)) throw new Error(t.magic ? `${label} isn't a ${t.ext} file: its content doesn't match its name` : `${label} isn't a text file: it must be UTF-8 with no NUL bytes`);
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
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${dir} isn't a plain folder`);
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
  if (!abs.startsWith(root + path.sep)) return null;
  try {
    if (!realFolder(root) || !realFolder(path.dirname(abs))) return null;
    return fs.lstatSync(abs).isFile() ? abs : null;
  } catch {
    return null;
  }
}

/** The content type a stored file is served with: text of every kind as plain text, so nothing renders as a page. */
export function servedType(file) {
  const ext = path.extname(file).slice(1);
  const t = Object.hasOwn(TYPES, ext) ? TYPES[ext] : null;
  return !t ? null : t.magic ? t.type : TEXT;
}

/**
 * Deletes every entry of `dir` that isn't the folder of a message in `chat` (a symlink is removed itself, never
 * followed). Returns how many it deleted. Run after every trim of the chat and once at load.
 */
export function pruneChatFiles(dir, chat) {
  if (!realFolder(dir)) return 0;
  const keep = new Set(chat.map((c) => c?.id).filter((id) => typeof id === 'string'));
  let n = 0;
  for (const name of fs.readdirSync(dir)) {
    if (keep.has(name)) continue;
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    n += 1;
  }
  return n;
}
