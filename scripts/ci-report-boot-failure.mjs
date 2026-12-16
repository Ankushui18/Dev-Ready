#!/usr/bin/env node
/**
 * Post the tail of a failed `check:reload` run to the pull request.
 *
 * Why this exists as a file rather than inline YAML: the previous version was a `node -e` block inside a
 * `run: |` scalar, and the workflow then failed GitHub's validation with no job and no readable reason — a
 * quoting problem in a shell string nested in a YAML block is invisible from a sandbox that cannot reach the
 * Actions log bucket. A normal file can be linted, syntax-checked and run locally; a heredoc in a pipeline
 * can't be any of those.
 *
 * Reached only from `.github/workflows/ci.yml`, on `if: failure()` for pull requests.
 */
import fs from 'node:fs';

const logPath = process.argv[2] || '/tmp/boot.log';
const { GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER } = process.env;
if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !PR_NUMBER) {
  console.error('ci-report-boot-failure: need GITHUB_TOKEN, GITHUB_REPOSITORY and PR_NUMBER; nothing posted.');
  process.exit(0); // a diagnostic must never turn a red job into something harder to read
}

const raw = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : `(no ${logPath} — the step died before writing)`;
const LIMIT = 120; // the runner-state probe is appended after the failure, and both matter
const tail = raw.split('\n').slice(-LIMIT).join('\n');
// Nested fences would close the outer fence and let a build message render as markdown in the PR thread.
const safe = tail.replace(/```/g, "'''").slice(-9000);
const exitLine = /exit=(\d+)/.exec(raw);

const body = [
  '`npm --prefix web run check:reload` failed on the runner. The Actions log itself is not readable from the',
  'development sandbox this branch is worked in (`*.blob.core.windows.net` is not reachable), so the output is',
  'reproduced here instead of guessed at.',
  '',
  `Exit code: ${exitLine ? exitLine[1] : 'unknown'}`,
  '',
  '```',
  safe,
  '```'
].join('\n');

const url = `https://api.github.com/repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/comments`;
try {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${GITHUB_TOKEN}`,
      'content-type': 'application/json',
      'user-agent': 'devready-ci'
    },
    body: JSON.stringify({ body })
  });
  console.log(`posted failure report: HTTP ${res.status}`);
} catch (err) {
  console.error('could not post the failure report:', err && err.message);
}
process.exit(0);
