#!/usr/bin/env node
/**
 * The piece of the runner that keeps a stall from becoming a green build.
 *
 * `npm test` awaits a long chain of suites. If any awaited promise never settles and nothing else keeps the
 * event loop alive, Node exits **silently with status 0**: the summary line is never printed, the exit code
 * says success, and CI is green with a suite that never finished. That is not hypothetical — a store read
 * whose abort signal was removed produced exactly that, and it looked like a passing run.
 *
 * So every suite runs through `withTimeout`, and the runner additionally refuses to report success unless
 * every suite it planned actually completed.
 */
'use strict';

// 120s is generous for the slowest suite on the slowest runner (Node 20 on a shared CI box), short enough
// that a real stall fails long before a job timeout. Clamped, because a typo'd override should not turn the
// suite into an infinite wait — the failure mode we are trying to remove.
const DEFAULT_MS = 120000;
function testTimeoutMs() {
  const raw = Number(process.env.DEVREADY_TEST_TIMEOUT_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_MS;
  return Math.min(Math.max(raw, 2000), 900000);
}

/**
 * Run `fn` (a function returning a promise, so the timer starts on call). Rejects with the suite label if it
 * never settles — the label is the point: a bare "timed out" tells the next engineer nothing about which of
 * fourteen suites hung.
 */
async function withTimeout(label, fn, ms = testTimeoutMs()) {
  let timer = null;
  try {
    return await Promise.race([
      (async () => fn())(),
      new Promise((_res, rej) => {
        timer = setTimeout(() => rej(new Error(
          `${label} did not finish within ${ms}ms. A suite that never settles used to make \`npm test\` exit 0 `
          + 'with no summary, so CI reported success on a run that never completed. Find the await that does not '
          + 'resolve — most likely a fetch() whose AbortSignal is never fired.'
        )), ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = { withTimeout, testTimeoutMs, DEFAULT_MS };
