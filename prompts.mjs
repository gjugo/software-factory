// What each session is told. The role prompts live in agents/*.md (appended to Claude Code's own system prompt,
// with {{VARS}} filled in); the task prompts below say what to do this time.
import fs from 'node:fs';
import path from 'node:path';
import { joinLines } from './util.mjs';

/** A role prompt from agents/<name>.md, without its leading comment, with {{VARS}} filled in. */
export function rolePrompt(factoryDir, name, vars) {
  const raw = fs.readFileSync(path.join(factoryDir, 'agents', `${name}.md`), 'utf8');
  return fill(raw.replace(/^<!--[\s\S]*?-->\n/, ''), vars);
}

/** Replaces {{NAME}} with vars.NAME (twice, so a filled-in block can carry vars of its own). */
export function fill(text, vars) {
  const once = (t) => t.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return once(once(text));
}

/** How agents write shell commands, so Claude Code never stops to ask: role prompts place it, and a refused Bash call quotes it (subagents never see a role prompt). */
export const SHELL_RULE =
  'Write Bash commands Claude Code can read: plain POSIX sh syntax, one step per command. The shell may be zsh, which does not word-split an unquoted $VAR: quote variables and never rely on splitting. No zsh-only expansions (${(f)…}, ${=…}, glob qualifiers), no arrays built from $(…), no eval or nested quoting tricks. Anything longer goes in a script file in $FACTORY_TMP, run with sh or node.';

/** Signs the CEO's needs-info comments; the one kind of factory comment the sessions are shown. */
export const CEO_SIGNATURE = "The collie factory's CEO";
const MAX_COMMENT = 4000;
/** One comment as a session reads it: who, when (UTC), and the text, cut when long. */
const commentText = (c) => {
  const body = c.body.trim();
  const text = body.length > MAX_COMMENT ? `${body.slice(0, MAX_COMMENT)}\n…(cut)` : body;
  return `${c.factory ? 'The factory' : `@${c.author}`}, ${new Date(c.at).toISOString().slice(0, 16).replace('T', ' ')}:\n${text}`;
};
/** Comments from people (not the factory) posted after `t`, oldest first. */
export const repliesSince = (job, t = 0) => (job.comments ?? []).filter((c) => !c.factory && c.at > t);
/**
 * The issue's comments, oldest first: answers to the CEO's questions and confirmed criteria live here. The factory's
 * other comments (QA reports, closing notes) are left out: the sessions get those another way.
 */
const commentsBlock = (job) =>
  (job.comments ?? [])
    .filter((c) => !c.factory || c.body.includes(CEO_SIGNATURE))
    .map(commentText)
    .join('\n\n');
const issueBlock = (job) => {
  const comments = commentsBlock(job);
  const labels = job.ghLabels?.length ? `Labels: ${job.ghLabels.join(', ')}` : '';
  return [`Issue #${job.issue}: ${job.title}`, job.url, ...(labels ? [labels] : []), '', job.body?.trim() || '(no description)', ...(comments ? ['', 'Comments (decisions made here override the description):', '', comments] : [])].join('\n');
};
/** The plan the manager approved, with its mockups as files on this laptop; '' when the issue had no plan stage. */
const planBlock = (job) => {
  const p = job.plan;
  if (!p?.approved) return '';
  const images = p.images ?? [];
  return joinLines([
    `The approved plan (v${p.version}): the manager approved it on the issue, so it is the agreed design. Follow it; where you have to depart from it, say so and why under "### Deviations from the approved plan" in each PR body.`,
    '',
    p.text,
    ...(images.length ? ['', 'Its images (look at each with the Read tool; a mockup shows layout and direction, not exact pixels or copy):', ...images.map((m) => `- ${m.caption || m.name}: ${m.file}`)] : []),
  ]);
};
const prList = (job) => job.prs.map((p) => `- ${p.repo}#${p.number}: ${p.url}`).join('\n');

export function buildTask(job) {
  const plan = planBlock(job);
  return [
    'Build this issue end to end, as your instructions describe.',
    '',
    issueBlock(job),
    '',
    job.repos?.length ? `The CEO expects it to touch: ${job.repos.join(', ')} (decide for yourself once you've read the code).` : '',
    job.triageNote ? `CEO's note: ${job.triageNote}` : '',
    plan && `\n${plan}`,
  ]
    .filter((l) => l !== '')
    .join('\n');
}

/** Back to the developer: QA's findings, a merge conflict, or the manager's note. */
export function fixTask(job, why, resumed) {
  return joinLines([
    resumed ? 'Your pull requests for this issue need another round.' : `You are taking over the pull requests for issue #${job.issue} from another agent. Read the issue, the PRs and their diffs first.`,
    '',
    why,
    '',
    resumed ? (commentsBlock(job) ? `The issue's comments now (decisions made here override the description):\n\n${commentsBlock(job)}` : '') : issueBlock(job),
    resumed ? '' : planBlock(job),
    '',
    'The pull requests:',
    prList(job),
    '',
    `Fix it on the same branches (${job.branch}) and push: git push origin ${job.branch}. Don't open new pull requests, unless the fix needs a repo that has none yet. Run the gates again for what you changed. End with the same JSON report as before, listing every PR.`,
  ]);
}

/** Back to the developer whose build ended without a pull request but left commits on their machine. */
export function continueTask(job, why, resumed) {
  return joinLines([
    resumed
      ? 'Your session ended before you opened a pull request, so the build is not finished.'
      : `You are finishing the build of issue #${job.issue}. The previous session ended before opening a pull request. Its commits are on ${job.branch}, checked out in your workspace: read the issue, then run git log origin/main..HEAD in each repo to see what was done.`,
    '',
    why,
    '',
    resumed ? '' : issueBlock(job),
    resumed ? '' : planBlock(job),
    '',
    `Don't start over: the commits are there. Run every step of your instructions that hasn't run yet (the adversarial review and the test gates included), then push ${job.branch} and open the pull requests. End with the JSON report.`,
  ]);
}

export function qaTask(job) {
  const plan = planBlock(job);
  return [
    `QA for issue #${job.issue}, round ${job.round + 1}. Test the pull requests below as your instructions describe.`,
    '',
    issueBlock(job),
    '',
    'The pull requests (their code is checked out in your workspace):',
    prList(job),
    job.devSummary ? `\nThe developer's summary: ${job.devSummary}` : '',
    job.devReview?.length ? `Their adversarial review (check what you can; a claim that doesn't hold is a problem):\n${job.devReview.map((r) => `- ${r.check}: ${r.result}`).join('\n')}` : '',
    job.assumptions?.length ? `Their assumptions:\n${job.assumptions.map((a) => `- ${a}`).join('\n')}` : '',
    job.qa?.verdict === 'fail' ? `\nThe previous QA round failed with: ${job.qa.summary}\nCheck that those problems are fixed.` : '',
    plan ? `\n${plan}\nCheck the change against it: a departure the PRs don't list under "Deviations from the approved plan" is a problem. Where it has mockups, take your screenshots of the same screens at the same sizes.` : '',
  ]
    .filter((l) => l !== '')
    .join('\n');
}

/**
 * The planner's task. A first plan; a revision after the manager replied on the issue or sent it back with a note; or a
 * talk in the terminal (discuss), where the manager types and the agent answers.
 */
export function planTask(job, { resumed, discuss, note }) {
  const current = job.plan?.text ? `Your current plan (v${job.plan.version}), as posted on the issue:\n\n${job.plan.text.trim()}` : '';
  const replies = repliesSince(job, job.plan?.seenUntil);
  const since = replies.length ? `What the manager wrote on the issue since your last plan:\n\n${replies.map(commentText).join('\n\n')}` : '';
  if (discuss) {
    return joinLines([
      'The manager wants to talk through your plan with you here, in the terminal. They type; you answer. Read the code again where a question needs it.',
      resumed ? '' : `\n${issueBlock(job)}`,
      resumed ? '' : `\n${current}`,
      '',
      'Start with one short line saying you are ready, then end your turn and wait for their message. When they say the plan is settled, or ask you to post it, end that turn with the full revised plan report (the same JSON as before, every section, not only the changes). Until then answer in plain text, without the report.',
    ]);
  }
  if (job.plan?.text) {
    return joinLines([
      resumed ? 'The manager answered your plan.' : `You are revising the plan for issue #${job.issue}, written by another agent.`,
      resumed ? '' : `\n${issueBlock(job)}`,
      '',
      resumed ? '' : current,
      note ? `\nThe manager's note: ${note}` : '',
      since ? `\n${since}` : '',
      '',
      `Revise the plan: settle what they answered, move answered questions into the plan, keep what they didn't question. Regenerate a mockup only for a screen whose design changed; otherwise list the current images again in your report (their files: ${(job.plan.images ?? []).map((m) => m.file).join(', ') || 'none'}). End with the full JSON report.`,
    ]);
  }
  return joinLines(['Write the plan for this issue, as your instructions describe. Change nothing.', '', issueBlock(job), job.repos?.length ? `\nThe CEO expects it to touch: ${job.repos.join(', ')}.` : '', job.triageNote ? `CEO's note: ${job.triageNote}` : '']);
}

export function ceoTask({ inbox, chat, board, workers, maxWorkers }) {
  const parts = [`The board now:\n${board}`, `Agents working at once: ${workers} (max ${maxWorkers}).`];
  if (inbox.length) parts.push(`New issues to triage:\n\n${inbox.map((j) => issueBlock(j)).join('\n\n---\n\n')}`);
  else parts.push('No new issues to triage.');
  if (chat.length) parts.push(`The manager's message${chat.length > 1 ? 's' : ''} (you may file issues for what they ask):\n${chat.map((c) => `> ${c.text}`).join('\n\n')}`);
  else parts.push('No message from the manager: do not file new issues.');
  parts.push('Decide, then end with your JSON report.');
  return parts.join('\n\n');
}

/** Where a session finds the images pasted into its issues (downloaded for it: the GitHub links need a login). */
export function imagesNote(images) {
  if (!images.length) return '';
  return [
    '',
    '',
    'Images pasted into the issue are part of it. Their GitHub links need a login, so they were saved on your machine; look at each one with the Read tool before you decide anything:',
    ...images.map((m) => `- #${m.issue}, ${m.url}: ${m.file}`),
  ].join('\n');
}

export const auditTask = () => 'Run the full security audit of collie as your instructions describe, then end with your JSON report.';
