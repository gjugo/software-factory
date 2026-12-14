// Every GitHub call the factory makes, through the gh CLI (so it reuses your `gh auth login`).
// Issue calls take the issue's repo (a project reads issues from one of its repos, or from all); PR calls the PR's.
import fs from 'node:fs';
import path from 'node:path';
import { must, run } from './util.mjs';

export const EVIDENCE_BRANCH = 'factory-qa-evidence';
/** Every feature branch's name starts with it (feature.mjs names them; bin/guard.mjs's push rule knows it too). */
export const FEATURE_PREFIX = 'factory/feature-';

/** Marks every comment the factory posts, so a reply from a person can be told apart (they share one gh login). */
export const FACTORY_MARK = '<!-- software-factory -->';
/**
 * A comment the factory posted: it ends with the mark. Only the last line counts, so a person's quote-reply of a factory
 * comment still reads as a reply.
 */
export const isFactoryComment = (body = '') => {
  const last = body.trimEnd().split('\n').pop();
  return last === FACTORY_MARK;
};

/** Images pasted into issue text. They only open with a GitHub login (private repo), so agents can't see them as links. */
export const attachmentUrls = (text) => [...new Set(String(text ?? '').match(/https:\/\/github\.com\/(?:user-attachments\/assets|[\w.-]+\/[\w.-]+\/assets)\/[\w-]+/g) ?? [])];

/**
 * One label per board column, `<label>:<column>`, so an issue shows on GitHub where it is. Inbox, Merged and Closed have
 * none: an issue still waiting for triage carries only the factory label, and finished ones lose their status label.
 */
export const STATUS_COLUMNS = {
  'needs-info': ['fbca04', 'The factory needs more information before it can start'],
  planning: ['bfdadc', 'A factory agent is writing or revising the plan'],
  'plan-review': ['fbca04', 'The plan waits for the manager: reply to discuss it, or approve it'],
  ready: ['c2e0c6', 'Triaged; waiting for a free factory agent'],
  blocked: ['d4c5f9', 'Waits for another issue to close first'],
  phases: ['d4c5f9', 'Its approved plan is built as one issue per phase; closes when all are merged'],
  building: ['1d76db', 'A factory agent is building it'],
  qa: ['5319e7', 'A factory agent is testing the PRs'],
  fixing: ['e99695', 'QA failed; a factory agent is fixing it'],
  'needs-you': ['d93f0b', 'Waiting for the manager: approve, or decide what next'],
};

const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/** label: the factory label, or a function returning it (a project's label can change while the server runs). */
export function createGithub({ label: labelOf }) {
  const L = () => (typeof labelOf === 'function' ? labelOf() : labelOf);
  const gh = (args, input) => must('gh', args, { input });
  const json = async (args) => JSON.parse(await gh(args));
  /** The commit at the tip of `branch`. */
  const tipSha = async (repo, branch) => (await json(['api', `repos/${repo}/git/ref/heads/${refName(branch)}`])).object.sha;
  const api = (method, path, body) => gh(['api', '-X', method, path, ...(body ? ['--input', '-'] : [])], body ? JSON.stringify(body) : undefined);
  const evidenceBranch = new Map(); // repo → its evidence branch's check, once per server run

  return {
    async authStatus() {
      const r = await run('gh', ['auth', 'status']);
      return { ok: r.code === 0, text: (r.stdout + r.stderr).trim() };
    },

    async ensureLabels(R) {
      const label = L();
      const labels = [
        [label, '0e8a16', 'Work for the software factory'],
        ...Object.entries(STATUS_COLUMNS).map(([column, [color, description]]) => [`${label}:${column}`, color, description]),
        [`${label}:plan`, '0052cc', 'Plan first: the factory posts a plan to approve before anyone builds it'],
        [`${label}:no-plan`, 'c5def5', 'Build it without a plan, whatever the CEO thinks'],
        [`${label}:plan-approved`, '0e8a16', 'Approves the factory plan on this issue (the factory takes the label off again)'],
        ['security', 'b60205', 'Security finding'],
      ];
      for (const [name, color, description] of labels) await run('gh', ['label', 'create', name, '-R', R, '--color', color, '--description', description, '--force']);
    },

    /** Open issues with the factory label. */
    openIssues: (R) => json(['issue', 'list', '-R', R, '--label', L(), '--state', 'open', '--limit', '200', '--json', 'number,title,body,labels,author,url,updatedAt,comments']),

    /** Numbers of every open issue (dependencies may point at issues without the label). */
    openIssueNumbers: async (R) => new Set((await json(['issue', 'list', '-R', R, '--state', 'open', '--limit', '1000', '--json', 'number'])).map((i) => i.number)),

    /** Creates an issue; returns its number. */
    async createIssue(R, { title, body, labels }) {
      const out = await gh(['issue', 'create', '-R', R, '--title', title, '--body-file', '-', ...labels.flatMap((l) => ['--label', l])], body);
      return Number(out.trim().split('/').pop());
    },
    editBody: (R, n, body) => gh(['issue', 'edit', String(n), '-R', R, '--body-file', '-'], body),
    /** Adds and removes labels in one edit. */
    editLabels: (R, n, add, remove) =>
      gh(['issue', 'edit', String(n), '-R', R, ...add.flatMap((l) => ['--add-label', l]), ...remove.flatMap((l) => ['--remove-label', l])]),
    /** Comments on an issue; returns the comment's URL. */
    comment: async (R, n, body) => (await gh(['issue', 'comment', String(n), '-R', R, '--body-file', '-'], `${body}\n\n${FACTORY_MARK}`)).trim(),
    /** Replaces the body of an issue comment, given its URL (https://github.com/<owner>/<repo>/issues/<n>#issuecomment-<id>). */
    editComment: (url, body) => {
      const m = String(url).match(/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/\d+#issuecomment-(\d+)$/);
      if (!m) throw new Error(`not a comment URL: ${url}`);
      return api('PATCH', `repos/${m[1]}/issues/comments/${m[2]}`, { body: `${body}\n\n${FACTORY_MARK}` });
    },
    closeIssue: (R, n, comment) => gh(['issue', 'close', String(n), '-R', R, '--comment', `${comment}\n\n${FACTORY_MARK}`]),

    /**
     * Pull requests (any state) whose head is `branch` in `repo` itself: `--head` matches a fork's branch of the same
     * name too, and a fork's PR is never the factory's.
     */
    prsForBranch: async (repo, branch) => (await json(['pr', 'list', '-R', repo, '--head', branch, '--state', 'all', '--json', 'number,url,state,isDraft,baseRefName,isCrossRepository,body'])).filter((p) => !p.isCrossRepository),
    /** OPEN, CLOSED or MERGED. */
    prState: async (repo, n) => (await json(['pr', 'view', String(n), '-R', repo, '--json', 'state'])).state,
    prView: (repo, n) => json(['pr', 'view', String(n), '-R', repo, '--json', 'number,url,state,isDraft,mergeable,headRefName,headRefOid,baseRefName,statusCheckRollup,title']),
    /** Opens a pull request of `head` into `base`; returns { number, url }. */
    async prCreate(repo, { base, head, title, body, draft = false }) {
      const url = (await gh(['pr', 'create', '-R', repo, '--base', refName(base), '--head', refName(head), '--title', title, '--body-file', '-', ...(draft ? ['--draft'] : [])], body)).trim().split('\n').pop();
      return { number: Number(url.split('/').pop()), url };
    },
    /** Replaces a pull request's body. */
    prEdit: (repo, n, body) => gh(['pr', 'edit', String(n), '-R', repo, '--body-file', '-'], body),
    /** Marks a draft pull request ready for review. */
    prReady: (repo, n) => gh(['pr', 'ready', String(n), '-R', repo]),
    /** How many commits `head` has that `base` lacks. */
    compare: async (repo, base, head) => Number((await json(['api', `repos/${repo}/compare/${refName(base)}...${refName(head)}`])).ahead_by ?? 0),
    /**
     * Creates branch `name` at the tip of `from`. One that exists already is left as it is while it has nothing `from`
     * lacks (made meanwhile: as good as made here); one with commits of its own (left from an earlier attempt) is
     * refused, not built on.
     */
    async createBranch(repo, name, from) {
      refName(name);
      const sha = await tipSha(repo, from);
      try {
        await api('POST', `repos/${repo}/git/refs`, { ref: `refs/heads/${name}`, sha });
      } catch (err) {
        if (!/Reference already exists/i.test(err.message)) throw err;
        const ahead = Number((await json(['api', `repos/${repo}/compare/${refName(from)}...${name}`])).ahead_by ?? 0);
        if (ahead > 0) throw new Error(`${name} exists already with ${ahead} commit${ahead > 1 ? 's' : ''} ${from} lacks: delete it on GitHub if it is left over, then Try again`);
      }
    },
    /** The commit at the tip of `branch`. */
    branchTip: (repo, branch) => tipSha(repo, branch),
    /**
     * Merges `head` into feature branch `base` on GitHub with a real merge commit (POST repos/{r}/merges): 'merged'
     * (201), 'up-to-date' (204: base has it already) or 'conflict' (409). Anything else throws. Refuses any other `base`:
     * the factory changes no other branch on GitHub itself.
     */
    async mergeInto(repo, base, head) {
      const r = await run('gh', ['api', '-X', 'POST', '-i', `repos/${repo}/merges`, '-f', `base=${featureRef(base)}`, '-f', `head=${refName(head)}`]);
      const status = Number(r.stdout.match(/^HTTP\/\S+ (\d{3})/)?.[1]);
      const result = { 201: 'merged', 204: 'up-to-date', 409: 'conflict' }[status];
      if (!result) throw new Error(`merge ${head} into ${base} in ${repo}: ${status || (r.stderr || r.stdout).trim().split('\n').pop()}`);
      return result;
    },
    /**
     * Moves feature branch `name` forward to the tip of `from` (never backwards: GitHub refuses a non-fast-forward
     * without force). For a feature branch with nothing of its own, where a merge commit would be its only commit.
     */
    async fastForward(repo, name, from) {
      await api('PATCH', `repos/${repo}/git/refs/heads/${featureRef(name)}`, { sha: await tipSha(repo, from), force: false });
    },
    /** Deletes a feature branch. Refuses any other name: this is the only branch the factory deletes on GitHub itself. */
    deleteBranch: (repo, name) => api('DELETE', `repos/${repo}/git/refs/heads/${featureRef(name)}`),
    /** What a digest needs to know about a PR. */
    prInfo: (repo, n) => json(['pr', 'view', String(n), '-R', repo, '--json', 'number,url,title,body,author,state,headRefOid,headRefName']),
    /** The PR's whole unified diff (against the merge base, as GitHub shows it). */
    prDiff: (repo, n) => gh(['pr', 'diff', String(n), '-R', repo, '--color', 'never']),
    /** Open PRs of one repo, newest first. */
    openPrs: (repo) => json(['pr', 'list', '-R', repo, '--state', 'open', '--limit', '100', '--json', 'number,title,author,headRefName,headRefOid,url,updatedAt,isDraft,additions,deletions']),
    /** The last 100 PRs of one repo in any state, with their descriptions: where a parent PR's children are found. */
    recentPrs: (repo) => json(['pr', 'list', '-R', repo, '--state', 'all', '--limit', '100', '--json', 'number,title,headRefName,body,url,state']),
    /** A file's text at a commit (for showing more context around a hunk). */
    fileAt: (repo, ref, filePath) => gh(['api', `repos/${repo}/contents/${filePath.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`, '-H', 'Accept: application/vnd.github.raw']),
    prComment: (repo, n, body) => gh(['pr', 'comment', String(n), '-R', repo, '--body-file', '-'], body),
    prMerge: (repo, n) => gh(['pr', 'merge', String(n), '-R', repo, '--squash', '--delete-branch']),

    /** Repos you can pick for a project: yours and your organisations', newest first. */
    async repoList() {
      const me = (await gh(['api', 'user', '--jq', '.login'])).trim();
      const orgs = (await gh(['api', 'user/orgs', '--paginate', '--jq', '.[].login'])).split('\n').filter(Boolean);
      const lists = await Promise.all([me, ...orgs].map((o) => json(['repo', 'list', o, '--limit', '300', '--no-archived', '--json', 'nameWithOwner,defaultBranchRef,isPrivate,description,pushedAt']).catch(() => [])));
      return lists.flat().map((r) => ({ github: r.nameWithOwner, defaultBranch: r.defaultBranchRef?.name || 'main', private: r.isPrivate, description: r.description ?? '', pushedAt: r.pushedAt }))
        .sort((a, b) => String(b.pushedAt).localeCompare(String(a.pushedAt)));
    },
    /** One repo's default branch, or null when gh can't see it. */
    defaultBranch: async (repo) => (await run('gh', ['repo', 'view', repo, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'])).stdout.trim() || null,

    /**
     * Uploads one image (QA screenshot, plan mockup, chat attachment) to the evidence branch of the issue's repo;
     * returns a URL that renders in comments. A file already there (a retried filing, one chat image on two issues) is
     * overwritten: GitHub refuses a PUT over it without its sha.
     */
    async uploadEvidence(R, filePath, buffer) {
      if (!evidenceBranch.has(R)) evidenceBranch.set(R, ensureEvidenceBranch(R).catch((err) => {
        evidenceBranch.delete(R); // checked again on the next upload
        throw err;
      }));
      await evidenceBranch.get(R);
      const put = async (sha) => JSON.parse(await api('PUT', `repos/${R}/contents/${filePath}`, { message: `Factory evidence: ${filePath}`, content: buffer.toString('base64'), branch: EVIDENCE_BRANCH, ...(sha && { sha }) }));
      let out;
      try {
        out = await put();
      } catch (err) {
        const sha = await json(['api', `repos/${R}/contents/${filePath}?ref=${EVIDENCE_BRANCH}`]).then((f) => f.sha, () => null);
        if (!sha) throw err;
        out = await put(sha);
      }
      return `${out.content.html_url}?raw=true`;
    },

    /**
     * Downloads the images pasted into `text` into `dir` with gh's token; returns [{ url, file }]. Only github.com links
     * get the token (fetch drops it on the redirect to storage). Anything that isn't an image, or fails, is skipped.
     */
    async downloadAttachments(text, dir) {
      const urls = attachmentUrls(text).slice(0, MAX_ATTACHMENTS);
      if (!urls.length) return [];
      const token = (await gh(['auth', 'token'])).trim();
      const out = [];
      for (const [i, url] of urls.entries()) {
        try {
          const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
          const ext = IMAGE_EXT[(res.headers.get('content-type') ?? '').split(';')[0].trim()];
          if (!res.ok || !ext) continue;
          const data = Buffer.from(await res.arrayBuffer());
          if (data.length > MAX_ATTACHMENT_BYTES) continue;
          fs.mkdirSync(dir, { recursive: true });
          const file = path.join(dir, `${String(i + 1).padStart(2, '0')}.${ext}`);
          fs.writeFileSync(file, data);
          out.push({ url, file });
        } catch {
          // a link that won't download is left out; the agent still sees it in the issue text
        }
      }
      return out;
    },
  };

  // An orphan branch: evidence never shares history with the code and is never merged.
  async function ensureEvidenceBranch(R) {
    if ((await run('gh', ['api', `repos/${R}/branches/${EVIDENCE_BRANCH}`])).code === 0) return;
    const readme = '# QA evidence\n\nScreenshots attached to QA reports by the software factory. No shared history with the code; never merged.\n';
    const tree = JSON.parse(await api('POST', `repos/${R}/git/trees`, { tree: [{ path: 'README.md', mode: '100644', type: 'blob', content: readme }] }));
    const commit = JSON.parse(await api('POST', `repos/${R}/git/commits`, { message: 'QA evidence branch (software factory)', tree: tree.sha, parents: [] }));
    await api('POST', `repos/${R}/git/refs`, { ref: `refs/heads/${EVIDENCE_BRANCH}`, sha: commit.sha });
  }
}

/**
 * A branch name as it goes into a gh argument or an API path: refused unless it is a plain git ref name (no "..", no
 * leading "-", nothing a URL or a shell would read as more than a name).
 */
export function refName(name) {
  const s = String(name ?? '');
  if (!/^[\w][\w./-]*$/.test(s) || s.includes('..') || s.endsWith('/') || s.endsWith('.lock') || s.includes('//')) throw new Error(`not a branch name: ${s.slice(0, 80)}`);
  return s;
}

/** A feature branch's name (factory/feature-…, feature.mjs) for a call that changes or deletes it; refused otherwise. */
export function featureRef(name) {
  const s = refName(name);
  if (!s.startsWith(FEATURE_PREFIX) || s.length === FEATURE_PREFIX.length) throw new Error(`not a feature branch: ${s.slice(0, 80)}`);
  return s;
}

/** green | pending | red | none, from a PR's statusCheckRollup. */
export function checksState(pr) {
  const checks = pr.statusCheckRollup ?? [];
  if (!checks.length) return 'none';
  let pending = false;
  for (const c of checks) {
    const result = c.__typename === 'StatusContext' ? c.state : c.status !== 'COMPLETED' ? 'PENDING' : c.conclusion;
    if (['PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING', ''].includes(result ?? '')) pending = true;
    else if (!['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(result)) return 'red';
  }
  return pending ? 'pending' : 'green';
}

/** Issue numbers this issue waits for: "Depends on #3" / "Blocked by #4, #5" in its body, still open. */
export function blockers(body, open) {
  const out = new Set();
  for (const m of String(body ?? '').matchAll(/\b(?:depends\s+on|blocked\s+by)\s*:?\s*((?:#\d+(?:\s*(?:,|and|&)\s*)?)+)/gi)) {
    for (const n of m[1].matchAll(/#(\d+)/g)) if (open.has(Number(n[1]))) out.add(Number(n[1]));
  }
  return [...out];
}
