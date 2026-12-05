// The plan stage's pure parts: the plan comment the factory posts on an issue, reading the plan back from it (you may
// edit it on GitHub before approving), and which images a planner's report may attach.
import fs from 'node:fs';
import path from 'node:path';
import { joinLines } from './util.mjs';

const START = '<!-- factory-plan:start -->';
const END = '<!-- factory-plan:end -->';
const MAX_BODY = 60_000; // GitHub refuses a comment over 65,536 characters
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
export function planComment({ version, text, images = [], agent, approveLabel, mockupsMissing }) {
  let plan = normalizePlan(text);
  if (plan.length > MAX_BODY) plan = `${plan.slice(0, MAX_BODY)}\n\n…(cut: the whole plan is on the factory dashboard)`;
  const shown = images.filter((m) => m.url);
  return joinLines([
    `## Factory plan v${version}`,
    '',
    `<sub>By ${agent}. **Discuss:** reply on this issue (the factory revises the plan), or use Discuss on the dashboard to talk to the agent. **Approve:** add the \`${approveLabel}\` label, or Approve on the dashboard. You may also edit the plan below: the text as it stands when you approve is what gets built.</sub>`,
    '',
    START,
    plan,
    END,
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
