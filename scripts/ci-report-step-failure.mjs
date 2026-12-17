#!/usr/bin/env node
/**
 * Post the tail of a failed CI step to the pull request.
 *
 * Built for `npm --prefix web run check:reload`, and now used by the Playwright job too, so it takes the log path
 * and a human label as arguments. The reason a step needs this at all: **the Actions log bucket is unreachable from
 * this development sandbox** (`*.blob.core.windows.net` is not on the egress allowlist, and the annotations API
 * returns 404 for the job). A red job whose message cannot be read is not a gate — it is a rumour, and the previous
 * round of this repository's history shows what people do with rumours: they change the test until it stops
 * failing. Posting the output makes the failure evidence instead of speculation.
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
const label = process.argv[3] || 'npm --prefix web run check:reload';
const { GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER } = process.env;
if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !PR_NUMBER) {
  console.error('ci-report-step-failure: need GITHUB_TOKEN, GITHUB_REPOSITORY and PR_NUMBER; nothing posted.');
  process.exit(0); // a diagnostic must never turn a red job into something harder to read
}

const raw = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : `(no ${logPath} — the step died before writing)`;
const LIMIT = 120; // the runner-state probe is appended after the failure, and both matter
const tail = raw.split('\n').slice(-LIMIT).join('\n');
// Nested fences would close the outer fence and let a build message render as markdown in the PR thread.
const safe = tail.replace(/```/g, "'''").slice(-9000);
const exitLine = /exit=(\d+)/.exec(raw);

const body = [
  `\`${label}\` failed on the runner. The Actions log itself is not readable from the`,
  'development sandbox this branch is worked in (`*.blob.core.windows.net` is not reachable, and the job',
  'annotations endpoint 404s), so the output is reproduced here instead of guessed at.',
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
  // A report nobody received is not a report. This step only runs under `if: failure()`, so the job is already red
  // and a non-zero exit here cannot mask the real cause — it makes the *diagnostic's* status readable from the
  // checks API, which is the one surface this sandbox can reach. (It sat at HTTP 403 for a full round because the
  // job inherited `permissions: contents: read` and the script exited 0 regardless.)
  process.exit(res.ok ? 0 : 1);
} catch (err) {
  console.error('could not post the failure report:', err && err.message);
  process.exit(1);
}
