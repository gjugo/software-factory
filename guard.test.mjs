import assert from 'node:assert/strict';
import test from 'node:test';
import { check } from './bin/guard.mjs';

const bash = (command, env = {}) => check({ tool_name: 'Bash', tool_input: { command } }, { FACTORY_ROLE: 'dev', FACTORY_WORKDIR: '/w', ...env });

test("the project's own hosts are blocked, from FACTORY_FORBIDDEN_HOSTS", () => {
  const env = { FACTORY_FORBIDDEN_HOSTS: 'shop\\.example\\.com\nstaging\\.shop' };
  assert.match(bash('curl https://shop.example.com/api', env), /local stack/);
  assert.match(bash('curl -s https://staging.shop.io/x', env), /local stack/);
  assert.equal(bash('curl http://localhost:8180/health', env), null);
});

test('cloud hosting is blocked for every project, and a bad project pattern is skipped, not fatal', () => {
  assert.match(bash('curl https://my-api-abc.run.app/'), /local stack/);
  assert.equal(bash('curl http://localhost:3100/', { FACTORY_FORBIDDEN_HOSTS: '([' }), null);
});

test("the factory's own files are off limits", () => {
  const read = (file) => check({ tool_name: 'Read', tool_input: { file_path: file } }, {});
  assert.ok(read('/Users/x/.software-factory/projects/shop/state.json'));
  assert.ok(read('/Users/x/.software-factory/projects/shop/project.json'));
  assert.ok(read('/Users/x/.software-factory/projects/shop/test-accounts.json'));
  assert.equal(read('/Users/x/.software-factory/projects/shop/machines/ana/work/shop/README.md'), null);
});

test('a project host pattern anchored at the host still catches a URL with a path', () => {
  const env = { FACTORY_FORBIDDEN_HOSTS: '\\.shop\\.com$' };
  assert.match(bash('curl -s https://api.shop.com/v1/orders', env), /local stack/);
  assert.match(bash('wget http://user@staging.shop.com:8443/x', env), /local stack/);
  assert.equal(bash('curl http://localhost:3100/shop.com.html', env), null);
});

test("the factory's files are off limits through the session's variables and a home elsewhere", () => {
  const env = { FACTORY_HOME: '/tmp/sf-try', FACTORY_PROJECT_DIR: '/tmp/sf-try/projects/shop' };
  assert.ok(bash('cat "$FACTORY_PROJECT_DIR/state.json"', env));
  assert.ok(bash('cat ${FACTORY_PROJECT_DIR}/project.json', env));
  assert.ok(bash('cat $FACTORY_HOME/lan-token', env));
  assert.ok(check({ tool_name: 'Read', tool_input: { file_path: '/tmp/sf-try/env.json' } }, env));
  assert.ok(check({ tool_name: 'Read', tool_input: { file_path: '/tmp/sf-try/projects/shop/state.json' } }, env));
  assert.equal(check({ tool_name: 'Read', tool_input: { file_path: '/tmp/sf-try/projects/shop/machines/ana/work/shop/web/state.json' } }, env), null);
  assert.equal(bash('node "$FACTORY_BIN/account.mjs" list', env), null);
});

test("a feature branch takes pushes only from the plan's own fix session (FACTORY_BRANCH)", () => {
  const own = { FACTORY_BRANCH: 'factory/feature-16-feature-branches' };
  const phase = { FACTORY_BRANCH: 'factory/issue-17-phase-one' };
  // the parent's fix session pushes its own branch, in any spelling
  assert.equal(bash('git push origin factory/feature-16-feature-branches', own), null);
  assert.equal(bash('git push -u origin HEAD:refs/heads/factory/feature-16-feature-branches', own), null);
  // a phase pushes its own branch and opens its PR into the feature branch
  assert.equal(bash('git push -u origin factory/issue-17-phase-one', phase), null);
  assert.equal(bash('git push -u origin factory/issue-17-phase-one && gh pr create --base factory/feature-16-feature-branches --title x', phase), null);
  // but never pushes the feature branch itself, however it is written
  for (const cmd of [
    'git push origin factory/feature-16-feature-branches',
    'git push origin HEAD:factory/feature-16-feature-branches',
    'git push origin HEAD:refs/heads/factory/feature-16-feature-branches',
    'git push https://github.com/o/r.git HEAD:"factory/feature-16-feature-branches"',
    "git push upstream 'factory/feature-16-feature-branches'",
    'B=factory/feature-16-feature-branches; git push origin "HEAD:$B"',
  ]) assert.match(bash(cmd, phase) ?? '', /feature branch|own branch|spell out/, cmd);
  // nor another plan's feature branch, from the parent's own session
  assert.match(bash('git push origin HEAD:factory/feature-x', own), /own branch/);
  assert.match(bash('git push origin HEAD:factory/feature-x', {}), /feature branch/);
  // nor through the API's merges and refs
  assert.match(bash('gh api repos/o/r/merges -f base=factory/feature-16-feature-branches -f head=main', phase), /gh api/);
  assert.match(bash('gh api repos/o/r/merges --input body.json', phase), /gh api/); // the name only in a file
  assert.match(bash('gh api repos/o/r/git/refs -F ref=@ref.txt', phase), /gh api/);
  assert.match(bash('gh api repos/o/r/compare/main...factory/feature-x', phase), /feature branch/);
  // a force push stays refused, own branch or not
  assert.match(bash('git push origin +factory/feature-16-feature-branches', own), /force-push/);
});

test('the push rules hold through git -C, a $(…) or `…` in the push, and a :branch deletion', () => {
  const own = { FACTORY_BRANCH: 'factory/feature-16-feature-branches' };
  const phase = { FACTORY_BRANCH: 'factory/issue-17-phase-one' };
  // git -C <repo> push is a push: every push rule applies to it
  assert.match(bash('git -C api push origin HEAD:factory/feature-16-feature-branches', phase) ?? '', /own branch/);
  assert.match(bash('git -C api push origin main', phase) ?? '', /never push to main/);
  assert.match(bash('git -c push.default=current -C web push --force origin x', phase) ?? '', /force-push/);
  assert.match(bash('git -C api push origin x', { ...phase, FACTORY_ROLE: 'qa' }) ?? '', /don't commit or push/);
  assert.equal(bash('git -C api push -u origin factory/issue-17-phase-one', phase), null);
  // a name a command substitution makes is unknown until it runs
  assert.match(bash('git push origin "HEAD:$(echo factory/feature-16-feature-branches)"', phase) ?? '', /spell out the remote and branch|own branch/);
  assert.match(bash('git -C api push origin HEAD:`echo factory/feature-16-feature-branches`', phase) ?? '', /spell out the remote and branch|own branch/);
  // the simple commands split at $(: the push after one would not be seen as a push at all
  assert.match(bash('git -C "$(pwd)/api" push origin HEAD:factory/feature-16-feature-branches', phase) ?? '', /spell out the remote and branch|own branch/);
  assert.equal(bash('git -C api push -u origin factory/issue-17-phase-one && gh pr create --body "$(cat b.md)"', phase), null);
  assert.equal(bash('git commit -m "push $(date)" && git push -u origin factory/issue-17-phase-one', phase), null);
  // ":branch" deletes it, even the session's own feature branch; ":" alone pushes every matching branch
  assert.match(bash('git push origin :factory/feature-16-feature-branches', own) ?? '', /branch deletion/);
  assert.match(bash("git push origin ':factory/issue-17-phase-one'", phase) ?? '', /branch deletion/);
  assert.match(bash('git push origin :', phase) ?? '', /branch deletion/);
  assert.equal(bash('git push origin HEAD:factory/issue-17-phase-one', phase), null);
  // gh api's writes, with --method=PUT spelled with an equals sign too
  assert.match(bash('gh api --method=PUT repos/o/r/pulls/7/merge', phase) ?? '', /no writes through gh api/);
  assert.match(bash('gh api -X=PATCH repos/o/r/git/refs/heads/x', phase) ?? '', /no writes through gh api/);
});

test("a session with a branch of its own pushes only that branch, by name, however git is spelled", () => {
  const phase = { FACTORY_BRANCH: 'factory/issue-17-phase-one' };
  // the checkout could track a feature branch (git checkout -B factory/feature-… origin/factory/feature-…)
  for (const cmd of ['git push', 'git push origin', 'git push origin HEAD', 'git push -u origin HEAD', "git push origin 'refs/heads/*:refs/heads/*'", 'git push --all origin', 'git push --tags origin', 'git push origin factory/issue-17-phase-one other'])
    assert.match(bash(cmd, phase) ?? '', /own branch/, cmd);
  for (const cmd of ['git push -u origin factory/issue-17-phase-one', 'git push origin HEAD:factory/issue-17-phase-one', 'git push -o ci.skip origin factory/issue-17-phase-one', 'git push --set-upstream origin HEAD:refs/heads/factory/issue-17-phase-one'])
    assert.equal(bash(cmd, phase), null, cmd);
  // quotes, escapes and substitutions do not hide the subcommand
  assert.match(bash('git "push" origin HEAD', phase) ?? '', /own branch/);
  assert.match(bash('git pu\\sh origin HEAD', phase) ?? '', /own branch/);
  assert.match(bash('git -C "my dir" push origin HEAD', phase) ?? '', /own branch/);
  assert.match(bash('git $(echo push) origin HEAD:factory/feature-1-x', phase) ?? '', /spell out the git subcommand/);
  assert.match(bash('echo $(git push origin HEAD)', phase) ?? '', /own branch/);
  assert.match(bash('sh -c "git push origin HEAD:main"', phase) ?? '', /main|own branch/);
  assert.match(bash("eval 'git push origin main'", phase) ?? '', /main|own branch/);
  // a force push however it is written: a quoted +, a cluster, an abbreviated long option
  for (const cmd of ['git push origin "+factory/issue-17-phase-one"', 'git push -uf origin factory/issue-17-phase-one', 'git push --forc origin factory/issue-17-phase-one', 'git push --force-with-lease=x origin factory/issue-17-phase-one'])
    assert.match(bash(cmd, phase) ?? '', /force-push/, cmd);
  // a redirection is not a refspec
  for (const cmd of ['git push -u origin factory/issue-17-phase-one 2>&1 | tail -3', 'git push -u origin factory/issue-17-phase-one > /tmp/o.log', 'git push origin factory/issue-17-phase-one>log', 'git push origin factory/issue-17-phase-one 2> err.txt'])
    assert.equal(bash(cmd, phase), null, cmd);
  assert.match(bash('git push origin HEAD 2>&1', phase) ?? '', /own branch/);
  // and git's other commands stay free: a commit message may say push, or main
  assert.equal(bash('git commit -m "push the cart to main"', phase), null);
  assert.equal(bash('git commit -m "$(cat <<\'EOF\'\nfix: push\nEOF\n)"', phase), null);
});
