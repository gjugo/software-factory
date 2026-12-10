// Work that lands outside the factory: the pull requests an issue waits on, merged by hand on GitHub.

import { refOf } from './family.mjs';
import { escapeRx } from './util.mjs';

/**
 * The pull requests a text names: "api PR #102", "web pull request #5" or a full PR link, in one of the project's
 * repos. Returns [{ repo: 'owner/name', number }], each once: the named ones first, then the links.
 */
export function namedPrs(text, repos) {
  const names = repos.map((r) => escapeRx(r.name)).join('|');
  const byName = new RegExp(`(?<![\\w-])(${names})\\s+(?:PR|pull request)\\s*#(\\d+)`, 'gi');
  const byUrl = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;
  const found = new Map();
  const add = (repo, number) => repo && found.set(refOf({ repo: repo.github, number }), { repo: repo.github, number: Number(number) });
  for (const m of String(text ?? '').matchAll(byName)) add(repos.find((r) => r.name.toLowerCase() === m[1].toLowerCase()), m[2]);
  for (const m of String(text ?? '').matchAll(byUrl)) add(repos.find((r) => r.github.toLowerCase() === m[1].toLowerCase()), m[2]);
  return [...found.values()];
}

/** The issue's work is in: it waits on at least one pull request, and every one of them is merged. */
export const allMerged = (states) => states.length > 0 && states.every((s) => s === 'MERGED');
