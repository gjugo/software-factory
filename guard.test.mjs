import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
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

test('the guard splits a command line where the shell does, and finds the command after its lead-in', () => {
  const own = 'factory/issue-17-phase-one';
  const phase = { FACTORY_BRANCH: own };
  // a shell run on a script has no command line to check, and must not crash the guard (a crash lets the line run)
  assert.equal(bash('bash "$FACTORY_BIN/e2e.sh" run npm test', phase), null);
  for (const cmd of [
    'bash x.sh; git push --force origin main',
    'bash -lc "git push origin HEAD:main"',
    // a separator inside quotes or a substitution, a line continuation, &> and >& redirections, a here-document
    'git -c "x.y=a;b" push origin HEAD:main',
    'git \\\npush origin HEAD:main',
    `git push origin ${own} &>log HEAD:main`,
    `git push origin ${own} >& log HEAD:main`,
    'git -C $(cd api; pwd) push origin HEAD:main',
    "cat <<'EOF'\ndon't\nEOF\ngit -c \"x.y=a;b\" push origin HEAD:main",
    // a quoted redirection target with a blank in it
    `git push origin ${own} >"a b" "HEAD:main" ":${own}"`,
    // the shell's own words, and commands that run another after options of their own
    'for d in api web; do git -C $d push --force origin main; done',
    'if true; then git push --force origin main; fi',
    'function f { git push origin HEAD:main; }; f',
    '/usr/bin/env git push origin HEAD:main',
    'env -u X git push origin HEAD:main',
    'timeout 60 git push origin HEAD:main',
    "$'\\x67it' push origin HEAD:main",
    // git's --attr-source takes a value, like -C
    'git --attr-source HEAD push origin HEAD:main',
    // a quote in a comment or in a here-document inside $(…) opens nothing
    'git status # it\'s fine\ngit -c "a;b" push --force origin main',
    'git commit -m "$(cat <<\'EOF\'\nfix: don\'t\nEOF\n)" && git -c "a;b" push --force origin main',
    'x=$(echo # (\n); git -c "a;b" push --force origin main',
    // zsh's precommand words, and commands that run another
    'noglob git push origin HEAD:main',
    'arch -arm64 git push origin HEAD:main',
    'find . -maxdepth 0 -exec git push origin HEAD:main \\;',
    // git's own program for the subcommand
    '/opt/homebrew/opt/git/libexec/git-core/git-push origin HEAD:main',
    '"$(git --exec-path)/git-push" origin HEAD:main',
  ]) assert.match(bash(cmd, phase) ?? '', /force-push|never push to main/, cmd);
  // a comment is not part of the command, and looking a command up runs nothing
  assert.equal(bash(`git push -u origin ${own}  # push my branch`, phase), null);
  assert.equal(bash('command -v ssh', phase), null);
  for (const cmd of ['G=git; $G push origin HEAD:main', '$(which git) push origin HEAD:main']) assert.match(bash(cmd, phase) ?? '', /spell out git/, cmd);
  // a redirection's target is a file however it is quoted, not a refspec
  for (const cmd of [`git push origin ${own} 2>"err log"`, `git push origin ${own} > /tmp/a\\ b`]) assert.equal(bash(cmd, phase), null, cmd);
});

test('git config that renames a command or remaps a push is refused, on the line or in the environment', () => {
  const own = 'factory/issue-17-phase-one';
  const phase = { FACTORY_BRANCH: own };
  // remote.origin.push maps a refspec without a :dst, so "git push origin <own>" would update main
  for (const cmd of [
    `git -c remote.origin.push=refs/heads/${own}:refs/heads/main push origin ${own}`,
    `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.push GIT_CONFIG_VALUE_0=refs/heads/${own}:refs/heads/main git push origin ${own}`,
    'git -c alias.p=push p origin HEAD:main',
    'git -c include.path=/tmp/x.cfg push origin HEAD',
    'git config alias.p push',
    'git config remote.origin.push refs/heads/x:refs/heads/main',
  ]) assert.match(bash(cmd, phase) ?? '', /renames a command or remaps a push/, cmd);
  assert.equal(bash('git -c user.name=x commit -m y', phase), null);
  assert.equal(bash('git config user.email x@y', phase), null);
});

test("gh api changes no branch: a GraphQL mutation, a rename, or gh's name in quotes", () => {
  const phase = { FACTORY_BRANCH: 'factory/issue-17-phase-one' };
  for (const cmd of [
    `gh api graphql -f query='mutation{mergeBranch(input:{repositoryId:"x",base:"main",head:"y"}){clientMutationId}}'`,
    'gh api graphql -F query=@q.graphql',
    'gh api -X POST repos/o/r/branches/main/rename -f new_name=old',
    'gh api -X POST repos/o/r/merge-upstream -f branch=main',
    '"gh" api repos/o/r/merges -f base=main -f head=x',
  ]) assert.match(bash(cmd, phase) ?? '', /never through gh api/, cmd);
  assert.equal(bash(`gh api graphql -f query='query($o: String!) { repository(owner: $o, name: "r") { id } }' -f o=o`, phase), null);
  // gh POSTs once a field is given: a workflow run, a comment, a release, as the gh commands for them are refused
  for (const cmd of ['gh api repos/o/r/actions/workflows/deploy.yml/dispatches -f ref=main', 'gh api repos/o/r/issues/7/comments -f body=hi', 'gh api -X POST repos/o/r/releases -F tag_name=v1'])
    assert.match(bash(cmd, phase) ?? '', /no writes through gh api/, cmd);
  for (const cmd of ['gh api --method GET search/issues -f q=repo:o/r', 'gh api repos/o/r/pulls/7']) assert.equal(bash(cmd, phase), null, cmd);
  // an alias or extension runs a gh call (or a shell line) these rules never see
  for (const cmd of ["gh alias set m 'pr merge'", "gh alias set --shell p 'git push --force origin main'", 'gh extension install o/gh-x'])
    assert.match(bash(cmd, phase) ?? '', /is for the manager/, cmd);
});

test('a command line in another tool than Bash is checked as one (Monitor)', () => {
  const env = { FACTORY_ROLE: 'dev', FACTORY_WORKDIR: '/w', FACTORY_BRANCH: 'factory/issue-17-phase-one', FACTORY_FORBIDDEN_HOSTS: 'staging\\.shop' };
  const monitor = (input) => check({ tool_name: 'Monitor', tool_input: { description: 'x', timeout_ms: 1000, ...input } }, env);
  assert.match(monitor({ command: 'git push --force origin main' }) ?? '', /force-push/);
  assert.match(monitor({ ws: { url: 'wss://staging.shop.io/events' } }) ?? '', /local stack/);
  assert.equal(monitor({ command: 'tail -f /tmp/dev.log | grep --line-buffered ERROR' }), null);
});

test('the guard fails closed: a call it cannot read is blocked, not let through', () => {
  const guard = fileURLToPath(new URL('./bin/guard.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [guard], { input: 'null', encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /could not read this call/);
});

test('no docker container is stopped or removed, in any spelling; looking and running SQL in one is fine', () => {
  for (const c of ['rm -f sf-shop-bruno-db', 'container rm -f sf-shop-bruno-db', 'container stop postgres', '--context default stop postgres', '-H unix:///x container kill postgres', 'pause postgres', 'image rm pg', 'container prune -f', 'compose down']) assert.match(bash(`docker ${c}`) ?? 'allowed', /not yours to change/, c);
  for (const c of ['rm${IFS}-f${IFS}pg', 'container $X pg', '-D${IFS}rm${IFS}-f pg']) assert.match(bash(`docker ${c}`) ?? 'allowed', /spell out docker/, c);
  for (const c of ['D=docker; $D rm -f pg', '$(which docker) rm -f pg']) assert.match(bash(c) ?? 'allowed', /not yours to change/, c);
  assert.equal(bash('"$ROOT/scripts/dev.sh" stop api'), null);
  for (const c of ['ps', 'container ls', 'logs sf-shop-ana-db', 'exec sf-shop-ana-db psql -U postgres -c "select 1"']) assert.equal(bash(`docker ${c}`), null, c);
});

test('whole suites are the factory’s to run (FACTORY_SUITES); the tests of a change are not', () => {
  const FACTORY_SUITES = 'mvnw?\\b(?!.*\\s-D((it\\.)?test=|skipTests)).*\\s(test|verify)(\\s|$)\n([\npnpm( run)? test:e2e$';
  const run = (c, role = 'dev') => bash(c, { FACTORY_SUITES, FACTORY_ROLE: role });
  for (const c of [
    './mvnw test', './mvnw -q clean test > "$FACTORY_TMP/unit.log" 2>&1; echo "exit $?"', 'cd api && DB_NAME="$FACTORY_TEST_DB" ./mvnw -q test -Pintegration-tests',
    'timeout 900 ./mvnw verify', 'nohup ./mvnw test &', 'bash -c "./mvnw test"', '(cd api; mvn test)', 'E2E_PORT=3101 pnpm test:e2e', 'out=$(./mvnw test)',
    // the way agents are told to run E2E, and a script handed to a shell
    'cd web && "$FACTORY_BIN/e2e.sh" pnpm test:e2e 2>&1 | tail -50', 'bash "$FACTORY_BIN/e2e.sh" pnpm test:e2e', 'sh mvnw test', 'timeout 1.5h ./mvnw test', 'bash <<EOF\n./mvnw test\nEOF', 'echo "$(./mvnw test)"',
  ]) {
    assert.match(run(c) ?? '', /the factory runs the whole suites/, c);
    assert.match(run(c, 'qa') ?? '', /the factory runs the whole suites/, c);
  }
  for (const c of [
    './mvnw test -Dtest=OrderTest,CartTest', 'DB_NAME="$FACTORY_TEST_DB" ./mvnw -q test -Pintegration-tests -Dtest="CartIT"', './mvnw -q -DskipTests compile', 'pnpm test:e2e e2e/cart.spec.ts',
    'git commit -m "ran ./mvnw test"', 'echo "./mvnw test"', 'grep -rn "./mvnw test" docs', 'gh pr create --body "Unit: ./mvnw test" --title x', 'ps aux | grep "mvnw test"',
    "cat > \"$FACTORY_TMP/body.md\" <<'EOF'\n- Unit `./mvnw test -Dtest=A`\nEOF",
    '"$FACTORY_BIN/e2e.sh" pnpm test:e2e e2e/cart.spec.ts', './mvnw -q test-compile', './mvnw verify -Dit.test=CartIT', './mvnw verify -DskipTests',
    // a pull request or a commit that says who runs the suite
    "gh pr create --title x --body \"$(cat <<'EOF'\n## Tests\n- the factory runs `./mvnw test`\nEOF\n)\"", 'gh pr create --title x --body "The factory runs \\`./mvnw test\\`"',
    "git commit -m 'Speed up `./mvnw test`'", 'git commit -m "Faster suite (./mvnw test)"', "cat > \"$FACTORY_TMP/body.md\" <<'EOF'\n```\n./mvnw test\n```\nEOF", "# ./mvnw test is the factory's\nls",
  ]) assert.equal(run(c), null, c);
  assert.equal(bash('./mvnw test'), null, 'no pattern, no rule');
  assert.equal(run('./mvnw test', 'setup'), null);
});

test('a suite is refused where the factory runs it, not in a repo it runs nothing in', () => {
  // as machines.env writes it: every repo's folder, with the pattern of a gate that has one
  const at = (command, env = {}, cwd) => check({ tool_name: 'Bash', cwd, tool_input: { command } }, { FACTORY_ROLE: 'qa', FACTORY_WORKDIR: '/w', FACTORY_SUITES: 'api\tnpm (run )?test$\nweb\t', ...env });
  for (const c of ['cd api && npm test', 'cd /w/api/src && npm test', 'cd "$FACTORY_WORKDIR/api"; npm test', 'cd web && npm ci && cd ../api && npm test', 'bash -c "cd api && npm test"', 'cd api && bash -c "npm test"', '"$FACTORY_BIN/e2e.sh" bash -c "cd api && npm test"', 'eval "cd api; npm test"']) {
    assert.match(at(c) ?? '', /the factory runs the whole suites/, c);
  }
  for (const c of ['cd web && npm test', '(cd web && npm test)', 'cd /w/web; npm test 2>&1 | tail', 'cd "$FACTORY_WORKDIR/web" && npm test', 'bash -c "cd web && npm test"', 'cd web && bash -c "npm test"']) assert.equal(at(c), null, c);
  assert.equal(at('npm test', {}, '/w/web'), null, 'where the session already is');
  assert.match(at('npm test', {}, '/w/api') ?? '', /whole suites/);
  // which repo it is can't be told: refused
  for (const c of ['npm test', 'cd "$SOMEWHERE" && npm test', 'cd - && npm test']) assert.match(at(c) ?? '', /whole suites/, c);
  // a root repo holds the others: the innermost one counts
  const root = { FACTORY_SUITES: '\tnpm (run )?test$\nweb\t' };
  assert.match(at('npm test', root) ?? '', /whole suites/);
  assert.equal(at('cd web && npm test', root), null);
});
