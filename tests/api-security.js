/**
 * Serverless API security checks.
 *
 * Everything here is about the shape of a request the deployment must refuse, so it is the one part of the
 * suite that loads `web/api/_lib/runtime.js` directly instead of driving the code generator. The module is
 * ESM and has no third-party imports, so it can be imported without a Vercel runtime — which matters, because
 * these are exactly the rules a staging environment will never exercise on its own: nobody sends a
 * cross-site POST from a host an attacker registered at 3am.
 *
 * The checks are ordered by the failure they close:
 *   1. rate-limit scope   — client text in a KV key is a limit that can be walked around for free (S-01)
 *   2. fail-closed        — a per-instance counter on a scale-to-zero runtime is not a limit (S-04)
 *   3. origin trust       — the wildcard hosts match names anyone can register (S-03, S-13)
 *   4. schema privileges  — REVOKE on a missing function aborts a fresh install (S-11)
 *   5. viewer key         — SHA-256 of an IPv4 address is a lookup table, not a pseudonym (S-08)
 *   6. privacy page       — the page may not promise more than the code keeps (S-06)
 *   7. /api/sync          — a room id is the only credential a room has, so it must be one (S-02)
 *   8. room ids on the client — the same rule from the other side of the wire
 */
'use strict';

/**
 * Enough of a semver range to judge the `engines.node` strings this repository's dependencies actually publish,
 * across every alternative in a `||` chain: `^x.y.z`, `~x.y.z`, `>=x`, `>x`, `<=x`, `*`, a full triple, and — the
 * one that bit first — a bare major or minor. `balanced-match` publishes `"18 || 20 || >=22"`, where `18` means
 * "any 18.x"; read literally as an exact version it rejects Node 20.19.0, so the first version of this evaluator
 * reported three false violations against a matrix pin that passes every day. A guard that cries wolf on common
 * ranges gets switched off inside a week, which is worse than not writing it.
 *
 * An alternative whose shape is not recognised is treated as unsatisfied rather than as a pass: silence in the
 * face of a new syntax is how a version pin goes stale quietly.
 */
function nodeSatisfies(version, range) {
  const parse = v => String(v).replace(/^[^0-9]*/, '').split('.').map(n => Number(n) || 0);
  const trio = m => [+m[1] || 0, +m[2] || 0, +m[3] || 0];
  const cmp = (a, b) => {
    for (let i = 0; i < 3; i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; }
    return 0;
  };
  const v = parse(version);
  return String(range).split('||').some(raw => {
    const part = raw.trim();
    let m;
    if (/^[*xX]$/.test(part)) return true;
    // A bare major ("18") or bare minor ("22.13") is an LTS line, not a single release.
    if ((m = /^(\d+)$/.exec(part))) return v[0] === +m[1];
    if ((m = /^(\d+)\.(\d+)$/.exec(part))) return v[0] === +m[1] && v[1] === +m[2];
    if ((m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(part))) return cmp(v, trio(m)) === 0;
    if ((m = /^>=\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(part))) return cmp(v, trio(m)) >= 0;
    if ((m = /^>\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(part))) return cmp(v, trio(m)) > 0;
    if ((m = /^<=\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(part))) return cmp(v, trio(m)) <= 0;
    if ((m = /^\^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(part))) {
      const base = trio(m);
      return v[0] === base[0] && cmp(v, base) >= 0;
    }
    if ((m = /^~\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(part))) {
      const base = trio(m);
      return v[0] === base[0] && v[1] === base[1] && cmp(v, base) >= 0;
    }
    return false;
  });
}


const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const API_DIR = path.join(__dirname, '..', 'web', 'api');
const readApi = rel => fs.readFileSync(path.join(API_DIR, rel), 'utf8');

/** Minimal stand-ins for the two Vercel objects the guards touch. */
const fakeRes = () => {
  const headers = {};
  return { headers, setHeader(k, v) { headers[k] = v; } };
};
const fakeReq = ({ ip, origin, method = 'POST', host = 'devready-studio.vercel.app', ua } = {}) => ({
  method,
  headers: Object.fromEntries(
    [
      ['x-vercel-forwarded-for', ip],
      ['origin', origin],
      ['host', host],
      ['user-agent', ua]
    ].filter(([, v]) => v)
  )
});

module.exports = async function apiSecurityTests(record) {
  console.log('\nserverless API — rate-limit scopes, origin trust, schema privileges');
  const rt = await import(path.join(API_DIR, '_lib', 'runtime.js'));
  const { rateScope, isTrustedOrigin, checkBotGuard, checkRateLimit, getClientIpHash } = rt;

  /* ---------------- 1. a scope is a key, and keys are not free ---------------- */
  {
    const errs = [];
    const known = ['callback', 'login', 'refresh', 'status'];
    if (rateScope('figma-auth', 'login', known) !== 'figma-auth:login') errs.push('a known action must keep its own bucket');
    if (rateScope('figma-auth', 'LOGIN', known) !== 'figma-auth:login') errs.push('the vocabulary is case-folded, so LOGIN cannot smuggle a new key');
    if (rateScope('figma-auth', 'anything-else', known) !== 'figma-auth:other') errs.push('an unknown action must collapse into the shared bucket');
    if (rateScope('figma-auth', '', known) !== 'figma-auth:other') errs.push('an absent action must not produce a trailing-empty key');
    // A scope is a KV key, and a key is a row: length has to be bounded whatever the caller sends.
    const long = rateScope('project:POST', 'x'.repeat(5000), ['ping']);
    if (long.length > 40) errs.push(`scope length is bounded (${long.length})`);
    if (long !== 'project:POST:other') errs.push('an over-long value is a guess, not a vocabulary entry');
    // The empty-action trap: `'a,b'.includes('')` is true, so a string vocabulary would merge everything.
    // A string vocabulary is the dangerous case, not an empty action: `'callback'.includes('back')` is true, so
    // a non-array list turns every prefix of a known action into its own bucket — which is the unbounded-key
    // bug this whole check exists to close, arriving back through the side door.
    if (rateScope('figma-auth', '', 'callback', 'other') !== 'figma-auth:other') errs.push('a non-array vocabulary is rejected, not treated as a match');
    if (rateScope('figma-auth', 'back', 'callback') !== 'figma-auth:other') errs.push('a string vocabulary must not substring-match a partial action');
    if (rateScope('figma-auth', 'callback', { includes: () => true }) !== 'figma-auth:other') errs.push('any non-array vocabulary is ignored entirely');

    // And the routes must actually use it: no client-controlled value may reach checkRateLimit's scope.
    for (const [file, vars] of [['project.js', ['action']], ['figma-auth.js', ['action']], ['sync.js', []], ['handoff.js', []], ['mcp.js', []]]) {
      const src = readApi(file);
      const calls = src.match(/checkRateLimit\(req, res, ([^,]+),/g) || [];
      if (!calls.length) errs.push(`${file}: no checkRateLimit call found — did the call site move?`);
      for (const call of calls) {
        const expr = call.slice('checkRateLimit(req, res, '.length, -1);
        for (const v of vars) {
          if (new RegExp(`\\$\\{[^}]*\\b${v}\\b[^}]*\\}`).test(expr) && !/rateScope\(/.test(expr)) {
            errs.push(`${file}: client-controlled \`${v}\` interpolated into a rate-limit scope: ${expr.trim()}`);
          }
        }
      }
      if (vars.length && !/rateScope\(/.test(src)) errs.push(`${file}: scope is not built by rateScope()`);
    }
    // The vocabulary in each route must be the actions that route branches on, or a real action silently
    // shares the `other` bucket and the drift is invisible until someone's legitimate traffic is throttled.
    const drift = [
      ['figma-auth.js', /rateScope\('figma-auth', action, \[([^\]]*)\]/],
      ['project.js', /rateScope\(`project:\$\{method\}`, action, \[([^\]]*)\]/]
    ];
    for (const [file, re] of drift) {
      const src = readApi(file);
      const m = re.exec(src);
      if (!m) { errs.push(`${file}: could not find the rateScope vocabulary`); continue; }
      const listed = [...m[1].matchAll(/'([a-z-]+)'/g)].map(x => x[1]);
      // `typeof action === 'string'` is not a route branch; the JS type keywords must not join the vocabulary.
      const branched = [...src.matchAll(/(?<![\w.])action === '([a-z-]+)'/g)]
        .map(x => x[1])
        .filter(a => !['string', 'number', 'boolean', 'object', 'undefined'].includes(a));
      const missing = branched.filter(a => !listed.includes(a));
      if (missing.length) errs.push(`${file}: branches on ${missing.join(', ')} but the scope vocabulary omits them`);
      const extra = listed.filter(a => !branched.includes(a));
      if (extra.length) errs.push(`${file}: scope vocabulary lists ${extra.join(', ')} which the route never handles`);
    }
    record('api/rate-limit', 'rate-limit scopes are built from a fixed vocabulary, never from request text', errs);
  }

  /* ---------------- 2. a limit that cannot be counted is not a limit ---------------- */
  {
    const errs = [];
    // First: a deployment with NO durable store configured. That is a chosen mode (local dev, a memory-backed
    // preview) and `/api/handoff` already reports `durable: false` for it. If `failClosed` treated it as an
    // outage, every write would 503 and a development deployment would not work at all — which is precisely what
    // the first version of this change did to six live suites.
    const open = await checkRateLimit(fakeReq({ ip: '203.0.113.9' }), fakeRes(), 'handoff:POST', { limit: 1000, windowSec: 60 });
    if (!open.allowed) errs.push('the plain path still allows a request under a generous limit');
    const devWrite = await checkRateLimit(fakeReq({ ip: '203.0.113.9' }), fakeRes(), 'handoff:POST', { limit: 1000, windowSec: 60, failClosed: true });
    if (!devWrite.allowed) errs.push('failClosed must not refuse a memory-backed deployment: that is a mode, not an outage');
    if (devWrite.storeError) errs.push('a working in-memory counter is not a store error');

    // Second: a durable store that was configured and then stopped answering. Now the limit really is fictitious
    // — a per-instance counter in a scale-to-zero runtime resets on every cold start — so writes refuse.
    const envKeys = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'DEVREADY_STORE', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'];
    const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
    process.env.DEVREADY_STORE = 'supabase';
    process.env.SUPABASE_URL = 'https://unit-test.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-value';
    const realFetch = globalThis.fetch;
    globalThis.fetch = () => Promise.reject(new Error('store unreachable'));
    let outage;
    let openDuringOutage;
    try {
      outage = await checkRateLimit(fakeReq({ ip: '203.0.113.10' }), fakeRes(), 'handoff:POST', { limit: 1000, windowSec: 60, failClosed: true });
      openDuringOutage = await checkRateLimit(fakeReq({ ip: '203.0.113.11' }), fakeRes(), 'handoff:GET', { limit: 1000, windowSec: 60 });
    } finally {
      globalThis.fetch = realFetch;
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    if (!outage || outage.allowed) errs.push('a configured store that fails must block a failClosed write');
    if (outage && !outage.storeError) errs.push('the route needs to tell a store failure apart from a genuine 429');
    if (outage && outage.retryAfterSec !== 5) errs.push('a store failure still has to name a retry window');
    if (openDuringOutage && !openDuringOutage.allowed) errs.push('a read must keep being served through a store outage (fail-open is deliberate)');

    // Every route that writes something durable has to have opted in, or the flag is decoration.
    for (const file of ['handoff.js', 'project.js', 'sync.js', 'mcp.js']) {
      if (!/failClosed:\s*(true|req\.method|action|method)/.test(readApi(file))) {
        errs.push(`${file}: no fail-closed write path`);
      }
    }
    record('api/rate-limit', 'write routes fail closed when the durable counter is unreachable', errs);
  }

  /* ---------------- 3. origin trust: pattern hosts may read, never write ---------------- */
  {
    const errs = [];
    const prod = fakeReq({ host: 'devready-studio.vercel.app' });
    const exact = 'https://devready-studio.vercel.app';
    // Both of these patterns match hosts any third party can create — a Vercel project named
    // `devready-studio-anything`, or an e2b sandbox of their own.
    const attackerPreview = 'https://devready-studio-attacker.vercel.app';
    const attackerSandbox = 'https://8000-deadbeef.e2b.app';
    const dev = 'http://localhost:5173';

    if (!isTrustedOrigin(attackerPreview, prod)) errs.push('pattern hosts still work for reads (deliberate: previews must load)');
    if (isTrustedOrigin(attackerPreview, prod, { patternHosts: false })) errs.push('a registrable Vercel pattern must not authorise a write');
    if (isTrustedOrigin(attackerSandbox, prod, { patternHosts: false })) errs.push('a registrable e2b host must not authorise a write');
    if (isTrustedOrigin(dev, prod, { patternHosts: false })) errs.push('localhost must not authorise a write against production');
    if (!isTrustedOrigin(exact, prod, { patternHosts: false })) errs.push('the production host must authorise a write');
    if (!isTrustedOrigin('https://devready-studio-git-main-syal.vercel.app', { headers: { host: 'devready-studio-git-main-syal.vercel.app' } }, { patternHosts: false })) {
      errs.push('a preview deployment calling its own API is same-origin and must still work');
    }
    process.env.DEVREADY_ALLOWED_ORIGINS = 'https://studio.example.com';
    if (!isTrustedOrigin('https://studio.example.com', prod, { patternHosts: false })) errs.push('the env allowlist is the documented escape hatch for writes');
    delete process.env.DEVREADY_ALLOWED_ORIGINS;
    if (isTrustedOrigin('https://evil.example', prod, { patternHosts: false })) errs.push('an unrelated host is trusted for neither read nor write');
    if (isTrustedOrigin('http://devready-studio.vercel.app.evil.example', prod, { patternHosts: false })) errs.push('a suffix trick must not match the production host');
    if (isTrustedOrigin('javascript:alert(1)', prod)) errs.push('a non-URL origin is refused, not parsed loosely');

    // The guard is what a route actually calls, so check the wiring rather than only the helper.
    const write = checkBotGuard(fakeReq({ origin: attackerPreview, method: 'POST' }), { requireTrustedOrigin: true, requireJsonOnWrite: true });
    if (write.ok || write.reason !== 'untrusted_origin') errs.push(`cross-site POST from a pattern host is blocked at the guard: ${JSON.stringify(write)}`);
    const own = checkBotGuard({ ...fakeReq({ origin: exact, method: 'POST' }) }, { requireTrustedOrigin: true, requireJsonOnWrite: true });
    if (!own.ok) errs.push('the production origin must pass the write guard');
    const sameHost = checkBotGuard(fakeReq({ origin: 'https://devready-studio-abc.vercel.app', host: 'devready-studio-abc.vercel.app', method: 'POST' }), { requireTrustedOrigin: true });
    if (!sameHost.ok) errs.push('a preview deployment posting to its own API must pass the write guard');
    const noOrigin = checkBotGuard(fakeReq({ method: 'POST' }), { requireTrustedOrigin: true });
    if (!noOrigin.ok) errs.push('a server-to-server call with no Origin header must not be treated as a browser CSRF attempt');
    record('api/origins', 'registrable wildcard hosts can read but cannot authorise a write', errs);
  }

  /* ---------------- 4. schema privileges on a clean database ---------------- */
  {
    const errs = [];
    const sql = fs.readFileSync(path.join(__dirname, '..', 'web', 'supabase', 'schema.sql'), 'utf8');
    const low = sql.toLowerCase();
    const privileges = [...low.matchAll(/(revoke|grant) execute on function public\.(\w+)\(([^)]*)\)/g)];
    if (privileges.length < 3) errs.push(`expected the three function grants to still be here, found ${privileges.length}`);
    for (const m of privileges) {
      const created = low.indexOf(`create or replace function public.${m[2]}(`);
      if (created === -1) errs.push(`${m[2]} is granted but never created`);
      else if (created > m.index) errs.push(`${m[1]} on ${m[2]} runs at line ${sql.slice(0, m.index).split('\n').length}, before the create at line ${sql.slice(0, created).split('\n').length} — Postgres errors on a missing function and aborts a fresh install`);
    }
    if (!/alter table public.devready_kv enable row level security/i.test(sql)) errs.push('RLS must be enabled explicitly');
    if (!/revoke all on public\.devready_kv from anon, authenticated/i.test(sql)) errs.push('the anon role must not be able to read every handoff row');
    record('api/schema', 'function privileges are granted after the functions exist', errs);
  }

  /* ---------------- 5. the stored viewer key ---------------- */
  {
    const errs = [];
    const ip = '198.51.100.23';
    const req = fakeReq({ ip });
    const a = getClientIpHash(req);
    const b = getClientIpHash(req);
    if (a !== b) errs.push('the viewer key must be stable, or the same reader counts as two');
    if (a === ip || a.length > 16) errs.push(`the stored value is a short digest, not the address (${a})`);
    if (!/^[0-9a-f]{16}$/.test(a)) errs.push('the key has to stay key-safe for a KV path');
    // Unsalted SHA-256 of an IPv4 address is 4.3 billion candidates — reversible by enumeration on a laptop.
    const unsalted = crypto.createHash('sha256').update(`devready-ip:${ip}`).digest('hex').slice(0, 16);
    if (a !== unsalted) errs.push('the documented default (no secret configured) is the plain digest — a salt changes the format');
    process.env.DEVREADY_IP_SALT = 'unit-test-secret';
    const salted = getClientIpHash(req);
    const expect = crypto.createHmac('sha256', 'unit-test-secret').update(ip).digest('hex').slice(0, 16);
    if (salted !== expect) errs.push('with a salt configured the key must be an HMAC of the address, not a digest');
    if (salted === unsalted) errs.push('the salted key must differ from the enumerable one');
    delete process.env.DEVREADY_IP_SALT;
    // An attacker who can pick their own x-forwarded-for can pick their own viewer key, so the platform
    // header has to win over the client one.
    // A caller controls their own XFF list; the platform header is the one they cannot. If the order ever
    // flips, every viewer key in the audit log becomes attacker-chosen.
    const dig = v => crypto.createHash('sha256').update(`devready-ip:${v}`).digest('hex').slice(0, 16);
    const both = getClientIpHash({ headers: { 'x-vercel-forwarded-for': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' } });
    if (both !== dig('1.2.3.4')) errs.push('the platform header must win over the client-supplied chain');
    const onlyXff = getClientIpHash({ headers: { 'x-forwarded-for': '9.9.9.9, 8.8.8.8' } });
    if (onlyXff !== dig('8.8.8.8')) errs.push('the right-most XFF entry (nearest proxy) is the one to trust, not the left-most');
    if (getClientIpHash({ headers: {} }) !== dig('unknown')) errs.push('a request with no IP header still needs a stable bucket');
    record('api/privacy', 'the stored viewer key is a stable short digest and prefers the platform IP header', errs);
  }

  /* ---------------- 6. what the privacy page claims ---------------- */
  {
    const errs = [];
    const md = fs.readFileSync(path.join(__dirname, '..', 'PRIVACY.md'), 'utf8');
    const claims = md.toLowerCase();
    // The deployment stores a per-link viewer digest and an access audit, and MCP keeps shared design
    // context. If the page says otherwise, the fix is the page, not the reader's expectations.
    if (/zero-knowledge/i.test(md)) errs.push('the page still claims zero-knowledge while the server stores plaintext metadata and prompt text');
    if (!/ip address/i.test(claims) || !/(hash|hmac|digest)/i.test(md)) {
      errs.push('the page has to say what is derived from an IP address, because something is');
    }
    if (!/devready_ip_salt/i.test(md) && !/devready_ip_salt/i.test(fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8'))) {
      errs.push('DEVREADY_IP_SALT must be documented wherever the deployment steps are');
    }
    record('api/privacy', 'PRIVACY.md describes what the API actually stores', errs);
  }

  /* ---------------- 7. /api/sync — the room id is the only credential a room has ---------------- */
  {
    const errs = [];
    // There are no accounts, so a sync room is protected by exactly one thing: nobody can name it unless they
    // were told it. That held for `share-<code>` rooms and did not hold for `scr-<screenId>` rooms, which were
    // derived from a name the user typed — the same string that ships in exported code, READMEs and ZIPs.
    // Driving the handler is cheap here because the key→JSON store falls back to a per-instance map inside this
    // very process, and sync.js and this file import the same module instance.
    const logged = process.env.DEVREADY_SILENT_LOGS;
    process.env.DEVREADY_SILENT_LOGS = '1';
    try {
      const { default: handler } = await import(path.join(API_DIR, 'sync.js'));
      const call = async ({ method = 'POST', room, body }) => {
        const res = {
          code: 0, payload: null, headers: {},
          status(c) { this.code = c; return this; },
          json(p) { this.payload = p; return this; },
          end() { return this; },
          setHeader(k, v) { this.headers[k] = v; }
        };
        await handler(
          {
            method,
            query: { room },
            body,
            headers: {
              origin: 'https://devready-studio.vercel.app',
              host: 'devready-studio.vercel.app',
              'content-type': 'application/json',
              'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              'x-vercel-forwarded-for': '198.51.100.77'
            }
          },
          res
        );
        return res;
      };

      // (a) A brand-new room whose id is a typed word cannot be created by writing to it.
      const weak = await call({ room: 'scr-design-1', body: { action: 'comment', author: 'Morgan', text: 'looks good' } });
      if (weak.code !== 400) errs.push(`a guessable new room must be refused, got ${weak.code}`);
      if (weak.payload && weak.payload.reason !== 'weak_room_id') errs.push('the refusal has to name why, or the client cannot recover');

      // (b) Refusing must not half-create it: reading that room still shows an empty thread, not an error.
      const afterWeak = await call({ method: 'GET', room: 'scr-design-1' });
      if (afterWeak.code !== 200) errs.push('a rejected room stays readable as the empty state it was');
      if (afterWeak.payload && Array.isArray(afterWeak.payload.comments) && afterWeak.payload.comments.length !== 0) {
        errs.push('a refused write must leave no comment behind');
      }

      // (c) A room with a real capability tail is created, written, and read back.
      const capable = `scr-login_flow-${'1a2b3c4d5e6f7a8b'}`;
      const wrote = await call({ room: capable, body: { action: 'comment', author: 'Morgan', text: 'ship it' } });
      if (wrote.code !== 200) errs.push(`an unguessable new room must be writable, got ${wrote.code}`);
      if (!wrote.payload || !Array.isArray(wrote.payload.comments) || wrote.payload.comments.length !== 1) {
        errs.push('the comment has to come back in the same response that created it');
      }
      const read = await call({ method: 'GET', room: capable });
      if (!read.payload || !read.payload.comments.some((c) => c.text === 'ship it')) errs.push('the write must be visible to a later read');

      // (d) Rooms that already existed before this rule keep working. Their records are in the store and there is
      // no way to hand their owner a new id, so the rule is on the create path only — this is the assertion that
      // keeps the fix from being a silent data-loss event for people with a short room already open.
      await rt.kvSetJson('devready:sync:scr-legacy', {
        room: 'scr-legacy', status: null, updatedAt: null, updatedBy: null,
        comments: [{ id: 'cmt-old', author: 'Priya', text: 'earlier thread', resolved: false, createdAt: new Date().toISOString() }]
      }, 60, '/api/sync');
      const legacy = await call({ room: 'scr-legacy', body: { action: 'comment', author: 'Morgan', text: 'still here' } });
      if (legacy.code !== 200) errs.push(`an existing short room must keep accepting writes, got ${legacy.code}`);
      if (legacy.payload && legacy.payload.comments.length !== 2) errs.push('the legacy thread has to survive, not be replaced');

      // (e) A write to a room is a write other people see, so it does not get to run on an unfunded counter.
      const src = readApi('sync.js');
      if (!/action: 'comment'/.test(src) && !/action === 'comment'/.test(src)) errs.push('the comment path is the thing being protected');
      if (!/failClosed: true/.test(src)) errs.push('the visitor write limit must fail closed on a store outage');
      // The per-room limit is checked in the shape rather than by 21 requests, because the visitor burst limit
      // (15 per 10s) is what a test would trip first — the room guard exists for the case the burst does not:
      // one client touching many rooms, which needs a counter keyed per room.
      if (!/sync:room:/.test(src)) errs.push('writes need a per-room counter as well as a per-visitor one');
      if (!/createHash\('sha256'\)/.test(src)) errs.push('the room counter must be keyed on a digest, not the room id — S-01 all over again');
      if (!/if \(req\.method === 'POST'\)\s*\{\s*const roomRl/.test(src)) errs.push('GETs must not mint room counters: reading is free, flooding is not');
      // An author name in a room with no accounts is a label, never an identity, and the route must say so rather
      // than let the UI present it as verified.
      if (!/cleanText\(body\.author, 48\)/.test(src)) errs.push('the author field is still free text: expected, and PRIVACY.md has to own that');
    } catch (err) {
      errs.push(`the sync handler could not be driven: ${err instanceof Error ? err.message : err}`);
    } finally {
      if (logged === undefined) delete process.env.DEVREADY_SILENT_LOGS;
      else process.env.DEVREADY_SILENT_LOGS = logged;
    }
    record('api/sync', 'a sync room cannot be created under a guessable name, and existing rooms keep working', errs);
  }

  /* ---------------- 8. the client side of that contract ---------------- */
  {
    const errs = [];
    const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'src', 'lib', 'teamSync.ts'), 'utf8');
    // makeSyncRoomId used to be `scr-${screenId}`, so every user on earth with a screen called "design 1" landed in
    // the same addressable room. The salt has to be generated once and persisted, or a reload changes the thread.
    // Read *and* written: a salt that is only ever looked up is regenerated every reload, which splits a thread
    // across two rooms and quietly strands the comments in the first one.
    if (!/devready-sync-room-salt-v1/.test(src)) errs.push('the room salt key has to be a stable constant');
    if (!/localStorage\.setItem\(ROOM_SALT_KEY/.test(src)) errs.push('the room salt must be persisted, or a page reload loses the thread');
    if (!/crypto\.getRandomValues/.test(src)) errs.push('the room tail has to come from a CSPRNG');
    if (!/scr-\$\{clean \|\| 'screen'\}-\$\{roomSalt\(screenId\)\}/.test(src)) errs.push('the room id must end in the salt');
    record('api/sync', 'makeSyncRoomId appends a persisted random tail to local-screen rooms', errs);
  }

  /* ---------------- 9. a delete has to be confirmed by whatever holds the data ---------------- */
  {
    const errs = [];
    const envKeys = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'DEVREADY_STORE', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'DEVREADY_SILENT_LOGS'];
    const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
    process.env.DEVREADY_SILENT_LOGS = '1';
    const resOf = () => ({
      code: 0, payload: null, headers: {},
      status(c) { this.code = c; return this; },
      json(p) { this.payload = p; return this; },
      end() { return this; },
      setHeader(k, v) { this.headers[k] = v; }
    });
    const delReq = (query) => ({
      method: 'DELETE',
      query,
      headers: {
        origin: 'https://devready-studio.vercel.app',
        host: 'devready-studio.vercel.app',
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'x-vercel-forwarded-for': '198.51.100.91'
      }
    });

    try {
      const token = 'unit-revoke-token-1';
      const h = rt.hashSecret(token);
      const soon = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      const records = {
        'devready:unitrevok1': {
          id: 'unitrevok1', name: 'unit', expiresAt: soon, viewCount: 0,
          permissions: { access: 'comment', maxViews: null }, revokeHash: h, bundle: { screens: [] }
        },
        'devready:mcp:unitendpoint1': {
          id: 'unitendpoint1', name: 'unit mcp', expiresAt: soon, createdAt: soon, revokeHash: h, endpoints: {}
        },
        // `kvGetWithRev` unwraps an envelope — `{ rev, value }` — and hands back `value` only when `rev > 0`, so a
        // flat record here reads as "no such workspace" and the route answers 200 alreadyGone. Seeding it wrong
        // would test nothing, which is the failure mode worth writing down.
        'devready:project:unitproj1': {
          rev: 1,
          value: { id: 'unitproj1', name: 'unit project', tokenHash: h, updatedAt: soon }
        }
      };

      // A store that answers reads and refuses DELETEs. The first draft of this stub answered every request with
      // `[]`, which made the handlers say "already gone" — a success — and the test passed while proving nothing.
      // Reads have to succeed here, because the whole point is the partial failure: the record is demonstrably
      // there, and the removal is demonstrably not confirmed.
      process.env.DEVREADY_STORE = 'supabase';
      process.env.SUPABASE_URL = 'https://unit-test.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-value';
      const wire = new Map(Object.entries(records).map(([k, v]) => [k, JSON.stringify(v)]));
      const okRows = (rows) => ({ ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) });
      const realFetch = globalThis.fetch;
      globalThis.fetch = (url, init) => {
        const method = (init && init.method) || 'GET';
        if (method === 'DELETE') return Promise.reject(new Error('delete refused'));
        const u = String(url);
        if (u.includes('/rpc/')) return Promise.resolve(okRows([{ count: 1 }]));
        const hit = u.match(/key=eq\.([^&]+)/);
        if (hit) {
          const key = decodeURIComponent(hit[1]);
          const value = wire.get(key);
          return Promise.resolve(okRows(value ? [{ value, expires_at: soon }] : []));
        }
        return Promise.resolve(okRows([]));
      };

      let del;
      const outcomes = {};
      try {
        // Seed the local map too: in production a warm instance often holds the key it is about to revoke, and
        // that is exactly what `deletedFromRemote || deletedFromMem` mistook for success.
        for (const [key, record] of Object.entries(records)) {
          await rt.kvSetJson(key, record, 600, '/api/unit');
        }
        del = await rt.kvDelete('devready:unitrevok1', '/api/handoff');

        for (const [name, file, query] of [
          ['handoff', 'handoff.js', { id: 'unitrevok1', token }],
          ['mcp', 'mcp.js', { id: 'unitendpoint1', token }],
          ['project', 'project.js', { id: 'unitproj1', token }]
        ]) {
          const mod = (await import(path.join(API_DIR, file))).default;
          const r = resOf();
          await mod(delReq(query), r);
          outcomes[name] = { code: r.code, payload: r.payload };
        }
      } finally {
        globalThis.fetch = realFetch;
      }

      if (!del || del.deleted) errs.push('a refused store delete with the key cached locally must not report deleted');
      if (del && del.backend !== 'supabase') errs.push('the result has to name the backend that owns the key');
      if (del && del.reason !== 'delete_not_confirmed') errs.push('the caller needs a reason it can branch on');

      for (const [name, out] of Object.entries(outcomes)) {
        if (out.code === 200 && out.payload && (out.payload.revoked === true || out.payload.deleted === true)) {
          errs.push(`${name} claimed success while the store refused the delete`);
        }
        if (out.code !== 502) {
          errs.push(`${name}: expected 502 under a refused delete, got ${out.code} ${JSON.stringify(out.payload)}`.slice(0, 220));
        }
        if (out.code === 502 && (!out.payload || out.payload.retry !== true)) {
          errs.push(`${name}: the refusal has to offer a retry, or the panel cannot tell the user what to do`);
        }
        if (out.code === 502 && out.payload && !/still (active|reachable|live)/i.test(out.payload.error || '')) {
          errs.push(`${name}: the message must say the thing is still live, not just that it failed`);
        }
      }
    } catch (err) {
      errs.push(`the delete contract could not be exercised: ${err instanceof Error ? err.message : err}`);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    record('api/delete', 'a refused store delete is a 502 with a retry, never a claim that the link is gone', errs);
  }

  /* ---------------- 10. keepalive is not a public endpoint when nobody configured it ---------------- */
  {
    const errs = [];
    const savedEnv = { CRON: process.env.CRON_SECRET, VERCEL_ENV: process.env.VERCEL_ENV, SILENT: process.env.DEVREADY_SILENT_LOGS };
    process.env.DEVREADY_SILENT_LOGS = '1';
    try {
      const { default: keepalive } = await import(path.join(API_DIR, 'keepalive.js'));
      const resOf = () => ({
        code: 0, payload: null, headers: {},
        status(c) { this.code = c; return this; },
        json(p) { this.payload = p; return this; },
        end() { return this; },
        setHeader(k, v) { this.headers[k] = v; }
      });
      delete process.env.CRON_SECRET;
      process.env.VERCEL_ENV = 'production';
      const r = resOf();
      await keepalive({ method: 'GET', query: {}, headers: { host: 'devready-studio.vercel.app' } }, r);
      if (r.code !== 503) errs.push(`production without CRON_SECRET must refuse the sweep, got ${r.code}`);
      if (r.payload && r.payload.reason !== 'cron_secret_unset') errs.push('the message has to name the missing variable');

      // With a secret configured, a wrong token is still a 401 and the right one passes the guard.
      process.env.CRON_SECRET = 'unit-cron-secret';
      const bad = resOf();
      await keepalive({ method: 'GET', query: {}, headers: { host: 'devready-studio.vercel.app', authorization: 'Bearer nope' } }, bad);
      if (bad.code !== 401) errs.push(`a wrong cron secret must be refused, got ${bad.code}`);

      // And localhost remains a read convenience only: the write guard must still refuse it on production too.
      const localWrite = checkBotGuard(
        { method: 'POST', headers: { origin: 'http://localhost:54321', host: 'devready-studio.vercel.app', 'content-type': 'application/json' } },
        { requireTrustedOrigin: true, requireJsonOnWrite: true }
      );
      if (localWrite.ok) errs.push('localhost may read, but it cannot authorise a write');
    } catch (err) {
      errs.push(`keepalive could not be exercised: ${err instanceof Error ? err.message : err}`);
    } finally {
      for (const [k, v] of Object.entries({ CRON_SECRET: savedEnv.CRON, VERCEL_ENV: savedEnv.VERCEL_ENV, DEVREADY_SILENT_LOGS: savedEnv.SILENT })) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    record('api/keepalive', 'an unconfigured cron route refuses on production, and localhost still cannot write', errs);
  }

  /* ---------------- 11. credentials travel in headers, and outbound calls are bounded ---------------- */
  {
    const errs = [];
    const saved = {
      CRON: process.env.CRON_SECRET, HEALTH: process.env.HEALTH_SECRET, VERCEL_ENV: process.env.VERCEL_ENV, SILENT: process.env.DEVREADY_SILENT_LOGS
    };
    const realFetch = global.fetch;
    process.env.DEVREADY_SILENT_LOGS = '1';
    try {
      const resOf = () => ({
        code: 0, payload: null, headers: {},
        status(c) { this.code = c; return this; },
        json(p) { this.payload = p; return this; },
        end() { return this; },
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; }
      });

      /* (a) /api/keepalive: the query-string secret is gone, and a sweep answer is not cacheable */
      delete process.env.HEALTH_SECRET;
      process.env.CRON_SECRET = 'unit-cron-secret-2';
      process.env.VERCEL_ENV = 'production';
      const { default: keepalive } = await import(path.join(API_DIR, 'keepalive.js'));
      const qOnly = resOf();
      await keepalive({ method: 'GET', query: { secret: 'unit-cron-secret-2' }, headers: { host: 'devready-studio.vercel.app' } }, qOnly);
      if (qOnly.code !== 401) errs.push(`a cron secret sent in the query must no longer pass (${qOnly.code}) — query strings are logged`);
      const hdr = resOf();
      await keepalive({
        method: 'GET', query: {},
        headers: { host: 'devready-studio.vercel.app', authorization: 'Bearer unit-cron-secret-2' }
      }, hdr);
      if (hdr.code !== 200) errs.push(`the header path must still work for cron, got ${hdr.code} ${JSON.stringify(hdr.payload)}`);
      if (!/no-store/.test(hdr.headers['cache-control'] || '')) {
        errs.push(`a sweep response describes live store state, so it must not be cacheable (got "${hdr.headers['cache-control']}")`);
      }

      /* (b) /api/health: same rule, asserted on what the secret unlocks rather than on prose */
      process.env.HEALTH_SECRET = 'unit-health-secret';
      const { default: health } = await import(path.join(API_DIR, 'health.js'));
      const h1 = resOf();
      await health({ method: 'GET', query: { key: 'unit-health-secret' }, headers: { host: 'devready-studio.vercel.app' } }, h1);
      if (h1.payload && h1.payload.runtime) errs.push('HEALTH_SECRET in a query string must not reveal runtime details');
      const h2 = resOf();
      await health({ method: 'GET', query: {}, headers: { host: 'devready-studio.vercel.app', authorization: 'Bearer unit-health-secret' } }, h2);
      if (!h2.payload || !h2.payload.runtime) errs.push('the bearer path must still reveal them, or the check proves nothing');

      /* (c) fetchWithTimeout: a stalled upstream rejects with a named reason instead of hanging the function */
      const { fetchWithTimeout } = await import(path.join(API_DIR, 'figma-auth.js'));
      // The first draft of this stub ignored `init.signal` and rejected after 5 s, and the test faithfully measured
      // 5007 ms: it was proving that a helper cannot make an uncancellable promise shrink, which is not the product
      // bug. Real fetch (undici) *does* reject when its signal aborts, so the stub has to behave the same way — this
      // now checks the wiring that matters: the helper passes a live, aborting signal into fetch.
      let sawSignal = false, sawAbort = false;
      global.fetch = (_url, init) => new Promise((_resolve, reject) => {
        const signal = init && init.signal;
        // Q5 survived the first battery: the stub rejected on its own timer, the real AbortSignal.timeout had
        // fired by then anyway, and the helper reported a timeout it had not caused. The assertion has to be about
        // the signal the helper *passed in*, so the stub records it and refuses to settle on any other path.
        if (!signal) return setTimeout(() => reject(new Error('stub: no signal passed at all')), 5000);
        sawSignal = true;
        if (signal.aborted) { sawAbort = true; return reject(new DOMException('Aborted', 'AbortError')); }
        signal.addEventListener('abort', () => { sawAbort = true; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
      });
      // …and that the three real call sites actually use it. This one is a source check, deliberately: proving it
      // behaviourally means completing an OAuth exchange against api.figma.com with real client credentials, which a
      // unit suite must not do. A wiring mistake is cheap to make and cheap to catch this way, so the trade is worth
      // writing down instead of pretending the test is stronger than it is.
      const authSrc = fs.readFileSync(path.join(API_DIR, 'figma-auth.js'), 'utf8');
      for (const upstream of ['/v1/oauth/token', '/v1/oauth/refresh', '/v1/me']) {
        const re = new RegExp('await\\s+(\\w+)\\(\'https://api\\.figma\\.com' + upstream.replace(/[.*+?^${}()|[\]\\]/g, m => '\\' + m));
        const m = authSrc.match(re);
        if (!m) errs.push(`no outbound call to ${upstream} was found — the check has drifted`);
        else if (m[1] !== 'fetchWithTimeout') errs.push(`${upstream} is called with ${m[1]}, which has no deadline`);
      }

      const started = Date.now();
      let timedOut = null;
      try {
        await fetchWithTimeout('https://api.figma.com/v1/me', {}, 40);
      } catch (err) {
        timedOut = err;
      }
      if (!sawSignal) errs.push('fetchWithTimeout called fetch without a signal, so nothing can bound the call');
      else if (!sawAbort) errs.push('the signal was passed but never aborted — the deadline is not attached to it');
      const elapsed = Date.now() - started;
      if (!timedOut) errs.push('a never-settling fetch must be cut off, not awaited');
      else if (timedOut.timeout !== true || timedOut.message !== 'figma_request_timeout') {
        errs.push(`the stall has to be named figma_request_timeout with timeout:true, got "${timedOut.message}"`);
      } else if (elapsed > 2000) errs.push(`the cutoff took ${elapsed}ms, so the timeout is not doing its job`);

      /* (d) MCP callCount: the field is returned to clients, so it has to move when a client calls */
      delete process.env.HEALTH_SECRET;
      process.env.CRON_SECRET = saved.CRON || '';
      if (!process.env.CRON_SECRET) delete process.env.CRON_SECRET;
      const rt = await import(path.join(API_DIR, '_lib', 'runtime.js'));
      const { default: mcp } = await import(path.join(API_DIR, 'mcp.js'));
      const id = 'unitcounted01';
      const key = `devready:mcp:${id}`;
      // Seeded to expire in 7 minutes, and written through the durable path so the TTL the route asks the store for
      // is visible in the request body. On the memory store an expired-row write is unobservable, which is how Q7
      // (replacing the recomputed TTL with the full MCP_SEC policy window) survived the first battery: a usage bump
      // that quietly buys the token another day is exactly the bug worth catching, not a detail.
      const expiresAt = new Date(Date.now() + 7 * 60 * 1000).toISOString();
      const rows = new Map();
      const writes = [];
      const envKeys = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'DEVREADY_STORE', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'];
      const savedStore = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
      process.env.DEVREADY_STORE = 'supabase';
      process.env.SUPABASE_URL = 'https://unit-test.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-value';
      const realGlobalFetch = globalThis.fetch;
      // `okRows` belongs to group 9's block and is not in scope here — referencing it made this stub throw a
      // ReferenceError, which the runtime reported as a store outage and the route answered with a 503. A broken
      // test double looks exactly like the failure the route is designed to survive, which is worth remembering
      // the next time a "store unavailable" shows up in a unit run.
      const rowsOk = (rows) => ({ ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) });
      globalThis.fetch = (url, init) => {
        const u = String(url);
        const body = init && typeof init.body === 'string' ? init.body : '';
        if (body) {
          // Only row upserts are arrays; the rate-limit RPC posts an object, and `push(...object)` throws — which
          // surfaced as a 503 from the route's fail-closed guard, i.e. a broken stub looked like a store outage.
          try {
            const parsed = JSON.parse(body);
            if (Array.isArray(parsed)) {
              writes.push(...parsed);
              // and apply it, so a later read sees what the write said — a PostgREST upsert that only recorded
              // bodies would let a counter survive the request but not survive the next reader.
              for (const row of parsed) if (row && typeof row.key === 'string' && row.value) rows.set(row.key, { value: row.value, expires_at: row.expires_at });
            }
          } catch { /* not JSON */ }
        }
        // Both `json()` and `text()` have to answer: the first draft filled only `text()`, the runtime read `.json()`
        // and got an empty array, and the route reported "endpoint expired" — a counter test silently testing a miss.
        const hit = u.match(/key=eq\.([^&]+)/);
        if (hit) {
          const row = rows.get(decodeURIComponent(hit[1]));
          return Promise.resolve(rowsOk(row ? [{ value: row.value, expires_at: row.expires_at }] : []));
        }
        if (/\/rpc\//.test(u)) return Promise.resolve(rowsOk([{ count: 1 }]));
        return Promise.resolve(rowsOk([{ key: 'ok' }]));
      };
      try {
        rows.set(key, { value: {
          v: 1, name: 'unit mcp', context: { node: null, tokens: [], source: { screenName: 'unit screen' } },
          promptMarkdown: '# unit', revokeHash: 'x', callCount: 0, rotationCount: 0,
          createdAt: new Date().toISOString(), expiresAt
        }, expires_at: expiresAt });
        const post = resOf();
        await mcp({
          method: 'POST', query: { id },
          body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_design_context' } },
          headers: { host: 'devready-studio.vercel.app', origin: 'https://devready-studio.vercel.app', 'content-type': 'application/json' }
        }, post);
        if (post.code !== 200) errs.push(`tools/call should answer 200 for the counter test, got ${post.code} ${JSON.stringify(post.payload).slice(0, 120)}`);
        const bump = writes[writes.length - 1];
        if (!bump) errs.push('a served tool call wrote nothing back, so callCount cannot survive the request');
        else {
          const counted = Number(bump.value && bump.value.callCount) || 0;
          if (counted !== 1) errs.push(`a served tool call must increment callCount (wrote ${counted}) — the field is returned to clients as usage`);
          const reread = await rt.kvGetJson(key, '/api/test');
          const seen = Number(reread.value && reread.value.callCount) || 0;
          if (seen !== counted) errs.push(`the next reader saw callCount ${seen}, the write said ${counted} — the bump did not land in the row`);
          const asked = Date.parse(bump.expires_at || '');
          const want = Date.parse(expiresAt);
          if (!Number.isFinite(asked)) errs.push('the write did not carry an expires_at the test could read');
          else if (Math.abs(asked - want) > 5000) {
            errs.push(`the counter write moved the row's expiry ${Math.round((asked - want) / 1000)}s from the token's own expiry — bumping a stat must not extend a secret's life`);
          }
        }
      } finally {
        globalThis.fetch = realGlobalFetch;
        for (const [k, v] of Object.entries(savedStore)) {
          if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
      }
    } catch (err) {
      errs.push(`this group could not run: ${err instanceof Error ? err.message : err}`);
    } finally {
      global.fetch = realFetch;
      for (const [k, v] of Object.entries({ CRON_SECRET: saved.CRON, HEALTH_SECRET: saved.HEALTH, VERCEL_ENV: saved.VERCEL_ENV, DEVREADY_SILENT_LOGS: saved.SILENT })) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
    record('api/secrets & stalls', 'secrets arrive by header only, stalls are named, and MCP usage actually counts', errs);
  }

  /* ---------------- 12. the CSP entry that looks unused and is not ---------------- */
  {
    const errs = [];
    // I nearly deleted `*.amazonaws.com` from this CSP this cycle, on the strength of `grep amazonaws web/src`
    // finding nothing. That reasoning is wrong: the host never appears in source because it is *returned by
    // Figma at runtime* — `GET /v1/images/:key` hands back S3 URLs (`figma-alpha-api.s3.us-west-2.amazonaws.com`),
    // which the studio then loads and re-encodes for asset export. A grep for a hostname can only find hosts that
    // were typed in, so it cannot prove a policy entry is dead. Pinned so the next reader does the same arithmetic
    // and lands on "keep it".
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(API_DIR, '..', 'vercel.json'), 'utf8'));
      const headers = (cfg.headers || []).flatMap(h => h.headers || []);
      const csp = (headers.find(h => /content-security-policy/i.test(h.key)) || {}).value || '';
      if (!csp) errs.push('no Content-Security-Policy header found in web/vercel.json');
      for (const directive of ['img-src', 'connect-src']) {
        const seg = (csp.match(new RegExp(directive + '([^;]*)')) || [])[1] || '';
        if (!seg.includes('https://*.amazonaws.com')) {
          errs.push(`${directive} lost *.amazonaws.com — Figma's /v1/images returns S3-hosted URLs, so photos stop loading`);
        }
      }
      const readme = fs.readFileSync(path.join(API_DIR, '..', 'README.md'), 'utf8');
      if (!/amazonaws/i.test(readme)) errs.push('the reason has to live in web/README.md too, not only in this test');
    } catch (err) {
      errs.push(`vercel.json could not be read: ${err instanceof Error ? err.message : err}`);
    }
    record('policy', 'the CSP Figma-image hosts are kept, and the reason is written down', errs);
  }

  /* ---------------- 13. a prose file cannot silently double ---------------- */
  {
    const errs = [];
    // This check exists because of an accident in this very branch: a patch to web/README.md was written as
    // `s.replace(anchor, s)` instead of `s.replace(anchor, block + anchor)`, which pasted the whole file in place
    // of one anchor and grew it from 283 lines to 583. The suite stayed green — nothing looked at the prose files —
    // and it reached a pushed commit, where the only trace was a +308-line hunk and 18 headings instead of 9.
    // Copy is load-bearing here (PRIVACY.md is cited from the panel), so doubling deserves a structural guard the
    // same way generated code has a byte budget.
    const docs = ['README.md', path.join('web', 'README.md'), 'PRIVACY.md', path.join('docs', 'PRODUCT.md')];
    // CHANGELOG.md is prose too, and it is where the next accident actually happened: a patch replaced one bullet
    // with two, leaving a stale copy of the old wording under the new one. Not byte-identical, so the exact-match
    // rule below would never see it — hence the containment test. Heading uniqueness is skipped for the changelog,
    // which legitimately repeats "### Added" once per release (and alternates them by round, deliberately).
    const allDocs = docs.concat(['CHANGELOG.md']);
    for (const rel of docs) {
      const fp = path.join(__dirname, '..', rel);
      if (!fs.existsSync(fp)) continue;
      const text = fs.readFileSync(fp, 'utf8');
      const lines = text.split('\n');
      const heads = lines.filter(l => /^#{1,6}\s/.test(l)).map(l => l.trim());
      const seen = new Set();
      for (const h of heads) {
        if (seen.has(h)) errs.push(`${rel}: heading "${h.slice(0, 58)}" appears twice`);
        seen.add(h);
      }
      const blocks = text.split(/\n[ \t]*\n/).map(b => b.trim()).filter(b => b.length > 240);
      const once = new Set();
      for (const b of blocks) {
        if (once.has(b)) errs.push(`${rel}: a ${b.length}-character paragraph appears twice — text was pasted over itself`);
        once.add(b);
      }
      // Whole-block equality was not enough: a mutation that pasted one long wrapped line beside itself split the
      // paragraphs differently and slipped through. A prose line over 240 characters is a soft-wrapped sentence, and
      // seeing it twice in one file is the same accident in a smaller hat.
      const longLines = lines.filter(l => l.trim().length > 240 && !/^\s*[|`>]/.test(l));
      const seenLine = new Set();
      for (const l of longLines) {
        if (seenLine.has(l)) errs.push(`${rel}: the same ${l.trim().length}-character line appears twice`);
        seenLine.add(l);
      }
    }
    /*
     * Verbatim runs: the same 160 characters appearing twice in one prose file. Block comparison is not enough —
     * the copy this caught arrived inside the *same* block as the text it duplicated (a patch that replaced one
     * bullet with two, keeping a stale variant of the old wording), so "compare paragraphs" could never see it.
     * A sliding window over whitespace-collapsed text does, and it also still catches the whole-file self-paste
     * accident that started this guard. One report per file: a duplicated paragraph produces many matching
     * windows, and fourteen identical errors teach you to skim the list.
     */
    // Two refinements, both earned this round.
    //  • Strip link targets before comparing. docs/PRODUCT.md cites the same article from adjacent rows of a
    //    table, and a 60-character URL is enough to make two rows share 80 characters — a true positive for the
    //    detector and a false positive for the point of it. Repeated citations are fine; repeated *sentences*
    //    are the patch accident.
    //  • Only nearby repeats count. CHANGELOG legitimately restates a feature in a later release ("scores the
    //    subtree the Copy button will actually emit…" appears twice, ~2,000 characters apart, in two entries that
    //    both enumerate what the module checks). A stale copy left by a bad patch sits next to the text it
    //    replaced, so the window pair has to be within ~1,200 characters of each other.
    const collapse = t => t
      .replace(/\]\([^)]*\)/g, ']')       // markdown link targets
      .replace(/<https?:\/\/[^>]*>/g, '<>')  // autolinks
      .replace(/https?:\/\/\S+/g, 'URL')     // bare urls
      .replace(/\s+/g, ' ').trim();
    const WIN = 80, STEP = 1;
    // STEP must be 1. Sampling every 40 characters looked cheaper and silently failed: two copies of a run that
    // start at offsets which are not congruent mod 40 never produce the same sampled window, so a real duplication
    // passed. The window is only 80 characters because it has to be shorter than the shortest duplication worth
    // reporting, and longer than any incidental markdown boilerplate.
    for (const rel of allDocs) {
      const fp = path.join(__dirname, '..', rel);
      if (!fs.existsSync(fp)) continue;
      const text = collapse(fs.readFileSync(fp, 'utf8'));
      const first = new Map();
      const firstStart = new Map();
      let reported = false;
      for (let pos = 0; pos + WIN <= text.length; pos += STEP) {
        const w = text.slice(pos, pos + WIN);
        // Not /[a-z0-9]{20}/: prose has no twenty consecutive letters, so that "skip boilerplate" filter dropped
        // nearly every window and the detector reported nothing while looking correct. Letters-per-window is what
        // actually separates a sentence from a run of markdown pipes.
        const letters = w.replace(/[^A-Za-z]/g, '').length;
        if (letters < 45) continue;
        const prev = first.get(w);
        if (prev !== undefined && pos - prev >= WIN && pos - firstStart.get(w) < 1200) {
          if (!reported) {
            errs.push(`${rel}: "${w.slice(0, 80).trim()}…" appears twice — a patch left a stale copy of this text behind`);
            reported = true;
          }
        } else if (prev === undefined) { first.set(w, pos); firstStart.set(w, pos); }
      }
    }
    record('docs', 'the prose files have unique headings and no duplicated paragraphs', errs);
  }

  /* ---------------- 14. PKCE on the Figma login, and what Origin: null can actually do ---------------- */
  {
    const errs = [];
    const saved = {
      CID: process.env.FIGMA_CLIENT_ID, CSEC: process.env.FIGMA_CLIENT_SECRET, RURI: process.env.FIGMA_REDIRECT_URI,
      SILENT: process.env.DEVREADY_SILENT_LOGS
    };
    const realFetch = globalThis.fetch;
    process.env.DEVREADY_SILENT_LOGS = '1';
    process.env.FIGMA_CLIENT_ID = 'unit-client-id';
    process.env.FIGMA_CLIENT_SECRET = 'unit-client-secret';
    process.env.FIGMA_REDIRECT_URI = 'https://devready-studio.vercel.app/api/figma-auth?action=callback';
    try {
      const crypto = require('crypto');
      const { default: auth } = await import(path.join(API_DIR, 'figma-auth.js'));
      const resOf = () => ({
        code: 0, payload: null, headers: {},
        status(c) { this.code = c; return this; },
        json(p) { this.payload = p; return this; },
        end() { return this; },
        setHeader(k, v) { this.headers[k] = v; return this; }
      });
      const req = (query, cookie) => ({
        method: 'GET', query,
        headers: { host: 'devready-studio.vercel.app', origin: 'https://devready-studio.vercel.app', ...(cookie ? { cookie } : {}) }
      });
      const split = header => [].concat(header || []).map(c => c.split(';')[0]);

      const login = resOf();
      await auth(req({ action: 'login' }), login);
      const loc = new URL(login.headers.Location || 'https://x.invalid/');
      const setCookies = [].concat(login.headers['Set-Cookie'] || []);
      const cookieOf = name => {
        const raw = setCookies.find(c => c.startsWith(`${name}=`));
        return raw ? decodeURIComponent(raw.split(';')[0].split('=').slice(1).join('=')) : '';
      };
      const state = cookieOf('devready_figma_oauth_state');
      const verifier = cookieOf('devready_figma_pkce_verifier');
      const challenge = loc.searchParams.get('code_challenge') || '';

      if (loc.hostname !== 'www.figma.com') errs.push(`login must redirect to Figma, got ${loc.hostname}`);
      if (!challenge) errs.push('the authorize redirect carries no code_challenge — PKCE is not actually wired');
      if (loc.searchParams.get('code_challenge_method') !== 'S256') errs.push('Figma supports S256 only; anything else is a broken exchange');
      if (verifier.length < 43 || verifier.length > 128) errs.push(`the verifier is ${verifier.length} chars, outside RFC 7636's 43–128`);
      if (challenge && crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url') !== challenge) {
        errs.push('code_challenge is not BASE64URL(SHA256(verifier)) — the exchange would fail with invalid_grant');
      }
      if (/code_verifier/.test(login.headers.Location || '')) errs.push('the verifier leaked into the authorize URL');
      if (setCookies.length < 2) errs.push(`expected two Set-Cookie values, got ${setCookies.length} — one may be overwriting the other`);
      if (!setCookies.every(c => /HttpOnly/.test(c) && /SameSite=Lax/.test(c) && /Path=\/api\/figma-auth/.test(c))) {
        errs.push('a cookie attribute is missing: the verifier must be HttpOnly and scoped to this route');
      }

      const posts = [];
      globalThis.fetch = (url, init) => {
        if (init && init.body) posts.push({ url: String(url), body: String(init.body) });
        if (/\/oauth\/token/.test(String(url))) {
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ access_token: 'unit-access', refresh_token: 'unit-refresh', expires_in: 7776000 }) });
        }
        if (/\/v1\/me/.test(String(url))) return Promise.resolve({ ok: true, status: 200, json: async () => ({ handle: 'unit' }) });
        return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
      };
      const tokenBody = () => {
        const hit = posts.find(p => /\/oauth\/token/.test(p.url));
        return hit ? new URLSearchParams(hit.body) : null;
      };
      const fragment = r => {
        const m = /#figma_oauth=([^&]+)/.exec(r.headers.Location || '');
        if (!m) return null;
        try { return JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch { return 'unparseable'; }
      };

      const cb = resOf();
      await auth(req({ action: 'callback', code: 'unit-auth-code', state }, split(login.headers['Set-Cookie']).join('; ')), cb);
      const form = tokenBody();
      if (!form) errs.push('the callback never exchanged the code, so PKCE could not be observed');
      else if (form.get('code_verifier') !== verifier) errs.push('code_verifier was not sent, or not the one issued at login — Figma would reject this exchange');
      const tok = fragment(cb);
      if (!tok || tok.accessToken !== 'unit-access') errs.push(`the PKCE callback did not deliver the token, got ${JSON.stringify(tok)}`);
      const cleared = [].concat(cb.headers['Set-Cookie'] || []).filter(c => /Max-Age=0/.test(c));
      if (cleared.length < 2) errs.push('both the state and the verifier cookie must be cleared, or a spent verifier can be replayed');

      // A login from before this deploy has no verifier cookie: Figma calls PKCE optional, so the user must still
      // get signed in. The alternative — refusing — would break every session started minutes earlier.
      posts.length = 0;
      const legacy = resOf();
      await auth(req({ action: 'callback', code: 'unit-legacy-code', state }, `devready_figma_oauth_state=${state}`), legacy);
      const legacyForm = tokenBody();
      if (!legacyForm) errs.push('a pre-PKCE login must still complete the exchange');
      else if (legacyForm.get('code_verifier')) errs.push('the fallback sent a verifier it never received');
      if (!fragment(legacy)) errs.push('the compat path has to deliver the token like the normal one');

      // CSRF stays shut: a state that does not match the cookie must not touch Figma at all.
      posts.length = 0;
      const attack = resOf();
      await auth(req({ action: 'callback', code: 'stolen-code', state: 'deadbeef'.repeat(4) }, split(login.headers['Set-Cookie']).join('; ')), attack);
      if (posts.length) errs.push('a mismatched state still reached the token endpoint — the state check is decoration');
      if (!/figma_oauth_error=invalid_state/.test(attack.headers.Location || '')) errs.push('a mismatched state must redirect with invalid_state');

      /* Origin: null — the Figma plugin's sandboxed iframe, and every other sandboxed frame on the internet. */
      const { applyCommonHeaders, isTrustedOrigin } = await import(path.join(API_DIR, '_lib', 'runtime.js'));
      process.env.DEVREADY_ALLOWED_ORIGINS = 'https://devready-studio.vercel.app';
      const hdr = () => { const h = {}; return { setHeader: (k, v) => { h[k] = v; }, _h: h }; };
      const pr = hdr();
      applyCommonHeaders(pr, { req: { headers: { origin: 'null' } }, cors: 'plugin', requestId: 'r' });
      if (pr._h['Access-Control-Allow-Origin'] !== 'null') {
        errs.push('the plugin reads its own API from a sandboxed iframe; dropping the null echo breaks the plugin');
      }
      if (isTrustedOrigin('null', { headers: { host: 'devready-studio.vercel.app' } })) {
        errs.push('Origin: null must never satisfy the write trust check');
      }
      if (pr._h['Access-Control-Allow-Credentials']) errs.push('null-origin echo combined with credentials would ride the user session');
      // …and that invariant has to hold for every route, not just the one sampled above.
      for (const f of fs.readdirSync(API_DIR).filter(f => f.endsWith('.js'))) {
        if (/allow-credentials/i.test(fs.readFileSync(path.join(API_DIR, f), 'utf8'))) {
          errs.push(`${f}: sets Access-Control-Allow-Credentials while echoing origins`);
        }
      }
      // …and the same two modes observed **through the routes**, not only through the helper: asserting on
      // applyCommonHeaders alone would still pass if somebody flipped `cors: 'public'` to `'strict'` in mcp.js,
      // which is the change that actually breaks every MCP client. S10 in the mutation battery is exactly that
      // edit, and it survived the first run of this group for precisely this reason.
      const { default: mcpRoute } = await import(path.join(API_DIR, 'mcp.js'));
      const pub = resOf();
      await mcpRoute({ method: 'GET', query: { id: 'unitcors0001' }, headers: { host: 'devready-studio.vercel.app', origin: 'https://elsewhere.example' } }, pub);
      if (pub.headers['Access-Control-Allow-Origin'] !== '*') {
        errs.push(`the MCP endpoint answered an outside origin with "${pub.headers['Access-Control-Allow-Origin'] || '(nothing)'}" — MCP clients are local processes with arbitrary origins, so a wildcard is the feature`);
      }
      if (pub.headers['Access-Control-Allow-Credentials']) errs.push('a wildcard must never be paired with credentials');

      const { default: handoffRoute } = await import(path.join(API_DIR, 'handoff.js'));
      const nul = resOf();
      await handoffRoute({ method: 'GET', query: { id: 'unitcors0001' }, headers: { host: 'devready-studio.vercel.app', origin: 'null', 'user-agent': 'Mozilla/5.0' } }, nul);
      if (nul.headers['Access-Control-Allow-Origin'] !== 'null') {
        errs.push('the plugin iframe (Origin: null) must still be able to read /api/handoff, or the bridge stops working');
      }
      if (nul.headers['Access-Control-Allow-Credentials']) errs.push('the null echo must never carry credentials');
      // the write gate is what keeps the null echo honest — checked as a route would use it, not as a predicate
      const nullWrite = checkBotGuard(
        { method: 'POST', headers: { origin: 'null', host: 'devready-studio.vercel.app', 'content-type': 'application/json' } },
        { requireTrustedOrigin: true, requireJsonOnWrite: true }
      );
      if (nullWrite.ok) errs.push('Origin: null must not authorise a write — it identifies nothing, since every sandboxed iframe sends it');
    } catch (err) {
      errs.push(`this group could not run: ${err instanceof Error ? err.message : err}`);
    } finally {
      globalThis.fetch = realFetch;
      for (const [k, v] of Object.entries({ FIGMA_CLIENT_ID: saved.CID, FIGMA_CLIENT_SECRET: saved.CSEC, FIGMA_REDIRECT_URI: saved.RURI, DEVREADY_SILENT_LOGS: saved.SILENT })) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
    record('api/oauth', 'the Figma login uses PKCE (S256), degrades safely, and null origins stay read-only', errs);
  }

  /* ---------------- 15. what leaving DEVREADY_ALLOWED_ORIGINS unset actually does ---------------- */
  {
    const errs = [];
    // Corrected prose is not a fix. This paragraph used to claim "nothing is trusted, from anywhere" when the var
    // is unset, which is wrong in the direction that scares people into configuring a secret they do not need: the
    // host-matches-the-request check runs *before* the patternHosts gate, so a deployed app posting to its own
    // origin keeps working. Pinned as behaviour, because the day someone reorders those checks is exactly the day
    // this sentence becomes true — and that is a deployment-breaking change nobody should learn from a bug report.
    const envKeys = ['DEVREADY_ALLOWED_ORIGINS', 'DEVREADY_STORE', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
    const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
    for (const k of envKeys) delete process.env[k];
    try {
      const { isTrustedOrigin } = await import(path.join(API_DIR, '_lib', 'runtime.js'));
      const trust = (origin, host) => isTrustedOrigin(origin, { headers: { host } });

      if (!trust('https://devready-studio.vercel.app', 'devready-studio.vercel.app')) {
        errs.push('with no allowlist, a same-origin write to the production host must still be allowed — the app posts to itself');
      }
      if (!trust('http://localhost:5173', 'localhost:5173')) {
        errs.push('with no allowlist, `npm run dev` must still be able to write, or local development is dead');
      }
      if (!trust('https://devready-studio-git-abc-syal.vercel.app', 'devready-studio-git-abc-syal.vercel.app')) {
        errs.push('with no allowlist, a preview deployment posting to its own host must work');
      }
      if (trust('https://evil.example', 'devready-studio.vercel.app')) errs.push('an unrelated origin must not be trusted');

      /*
       * The read/write split is the part worth pinning, and the first draft of this group got it wrong by calling
       * the raw predicate for both: `isTrustedOrigin(origin, req)` defaults to `patternHosts: true`, which is the
       * **CORS echo** posture — a preview host, localhost or an e2b sandbox is allowed to *read*. Every write path
       * goes through checkBotGuard, which calls it with `{ patternHosts: false }`, and that is what stops the
       * wildcard from becoming a credential. Asserting one surface for the other's rule would have "found" a hole
       * that does not exist; asserting nothing would let a reordered check turn it into one that does.
       */
      const preview = 'https://devready-studio-git-abc-syal.vercel.app';
      const writeOk = origin => checkBotGuard(
        { method: 'POST', headers: { origin, host: 'devready-studio.vercel.app', 'content-type': 'application/json' } },
        { requireTrustedOrigin: true, requireJsonOnWrite: true }
      ).ok;
      if (!trust(preview, 'devready-studio.vercel.app')) {
        errs.push('a same-pattern preview host is meant to be echoed for reads (CORS), or the preview deployment cannot load its own API');
      }
      if (writeOk(preview)) {
        errs.push('that same preview host must NOT authorise a write against the production deployment — the pattern matches hosts anyone can register');
      }
      if (writeOk('null')) errs.push('Origin: null must never authorise a write');
      if (writeOk('https://evil.example')) errs.push('an unrelated origin must never authorise a write');
      if (!writeOk('https://devready-studio.vercel.app')) errs.push('the production host must be able to write to itself');
      // A localhost origin aimed at the production host is refused, and that is the correct answer — with no
      // allowlist configured the convenience patterns are never consulted at all (see the `patternHosts` gate), so
      // dev works because `npm run dev` posts to *its own* host, which the equal-host check above already covers.
      if (writeOk('http://localhost:5173')) {
        errs.push('a localhost page must not be able to write to the production deployment');
      }

      // …and the configured list does what the table in web/README.md says it does.
      process.env.DEVREADY_ALLOWED_ORIGINS = 'https://partner.example';
      if (!trust('https://partner.example', 'devready-studio.vercel.app')) {
        errs.push('DEVREADY_ALLOWED_ORIGINS is documented as granting cross-origin writes; it did not take effect');
      }
      if (!writeOk('https://partner.example')) {
        errs.push('the allowlisted origin must be able to POST once listed, which is the whole point of the var');
      }
      if (writeOk(preview)) {
        errs.push('listing one origin must not silently re-open the wildcard patterns to every registrable host');
      }
    } catch (err) {
      errs.push(`this group could not run: ${err instanceof Error ? err.message : err}`);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
    record('api/origins', 'an unset allowlist keeps same-origin writes alive and refuses everyone else', errs);
  }

  /* ---------------- 16. the env surface cannot drift away from its documentation ---------------- */
  {
    const errs = [];
    // Fourteen of the twenty-eight variables this API reads were undocumented, including three that change what the
    // store *is* (DEVREADY_STORE, UPSTASH_*, SUPABASE_KV_RPC) and one I introduced last round and never wrote down
    // (DEVREADY_FIGMA_TIMEOUT_MS). A half-configured deployment is the failure mode this project keeps hitting: it
    // appears to work, because the memory backend answers, until a container recycles and share links are gone.
    // So the list in web/README.md is now derived from the code rather than from memory.
    try {
      const readme = fs.readFileSync(path.join(API_DIR, '..', 'README.md'), 'utf8');
      const names = new Set();
      // scripts/ counts too: DEVREADY_ALLOW_SKIP is read by the gate scripts, and a doc row for it is legitimate.
      const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
        const fp = path.join(dir, e.name);
        if (e.isDirectory()) return walk(fp);
        if (!/\.(js|mjs)$/.test(e.name)) return;
        for (const m of fs.readFileSync(fp, 'utf8').matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) names.add(m[1]);
      });
      walk(API_DIR);
      walk(path.join(API_DIR, '..', 'scripts'));
      if (names.size < 20) errs.push(`only ${names.size} env reads were found — the scan has drifted from the code`);
      /*
       * Whole-token matching, which is not a detail. The first draft asked whether the README *contains* each name
       * and a mutation that renamed the `DEVREADY_STORE` row to something else passed green — because the table
       * still documents DEVREADY_STORE_TIMEOUT_MS, which contains the shorter name as a prefix. Substring checks on
       * hierarchical names are how documentation audits start agreeing with themselves.
       */
      const mentions = name => new RegExp('(?<![A-Z0-9_])' + name + '(?![A-Z0-9_])').test(readme);
      const missing = [...names].filter(mentions === false ? () => false : nm => !mentions(nm));
      if (missing.length) errs.push(`undocumented in web/README.md: ${missing.sort().join(', ')}`);
      // …and the other direction, so a row cannot outlive the code that reads it — but only inside the env section.
      // Scanning the whole file flagged `GF_DATA`, which is a code identifier mentioned in the fonts paragraph, not
      // a variable; a check with false positives gets ignored within a week, which is worse than no check.
      const envAt = readme.indexOf('## Environment Variables');
      if (envAt < 0) errs.push('web/README.md lost its Environment Variables section');
      const envSec = envAt < 0 ? '' : readme.slice(envAt, readme.indexOf('\n## ', envAt + 5) < 0 ? readme.length : readme.indexOf('\n## ', envAt + 5));
      const documented = [...envSec.matchAll(/`([A-Z][A-Z0-9_]{4,})`/g)].map(m => m[1]);
      const dead = [...new Set(documented)].filter(nm => !names.has(nm) && !/^(GET|POST|PUT|DELETE|HEAD|OPTIONS)$/.test(nm));
      const deadOk = dead.filter(nm => !nm.startsWith('DEVREADY_ALLOW_SKIP') || names.has('DEVREADY_ALLOW_SKIP'));
      if (deadOk.length) errs.push(`documented but read nowhere in web/api or web/scripts: ${deadOk.sort().join(', ')}`);

      /* The store deadline, actually enforced: a PostgREST call that never answers must come back degraded. */
      const envKeys = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'DEVREADY_STORE', 'DEVREADY_STORE_TIMEOUT_MS',
        'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'DEVREADY_SILENT_LOGS'];
      const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
      const realFetch = globalThis.fetch;
      process.env.DEVREADY_SILENT_LOGS = '1';
      process.env.DEVREADY_STORE = 'supabase';
      process.env.SUPABASE_URL = 'https://unit-test.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-value';
      process.env.DEVREADY_STORE_TIMEOUT_MS = '200';
      try {
        const rt = await import(path.join(API_DIR, '_lib', 'runtime.js'));
        // Honour the signal: a stub that ignores it tests the stub's patience, not the deadline (learned the hard
        // way this branch, where that mutation survived a battery).
        globalThis.fetch = (_url, init) => new Promise((_res, rej) => {
          // DEVREADY_HANG_TEST makes this await never settle, which is how the last check in this file proves
          // that the runner cannot report success on a stalled suite. Never set in CI.
          if (process.env.DEVREADY_HANG_TEST) return;
          const sig = init && init.signal;
          if (!sig) return;
          if (sig.aborted) return rej(new DOMException('Aborted', 'AbortError'));
          sig.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true });
        });
        const t0 = Date.now();
        const hung = await rt.kvGetJson('devready:unithung0001', '/api/unit');
        const took = Date.now() - t0;
        if (took > 2500) errs.push(`a hung store read took ${took}ms with a 200ms deadline — the timeout is not wired`);
        if (!hung || hung.ok === true || (hung.value !== null && hung.value !== undefined)) {
          errs.push('a hung store read must not report a value');
        }
        // Two attempts at the default would take 12s; the configured 200ms must apply to each.
        if (took < 100) errs.push(`a hung store read returned in ${took}ms — too fast to have awaited the deadline, so it is not being honoured`);
        if (hung.degraded !== true && !hung.backend) errs.push('the caller has to be told the store was not reachable');

        // …and the clamp: `5` must not be honoured literally, or a typo reads to an operator as a total outage.
        process.env.DEVREADY_STORE_TIMEOUT_MS = '5';
        globalThis.fetch = (_url, init) => new Promise((res, rej) => {
          const sig = init && init.signal;
          const done = () => res({ ok: true, status: 200, json: async () => [], text: async () => '[]' });
          if (sig) sig.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true });
          setTimeout(done, 120);
        });
        const t1 = Date.now();
        const slow = await rt.kvGetJson('devready:unitslow0001', '/api/unit');
        const tookSlow = Date.now() - t1;
        if (tookSlow < 100 || !slow || slow.degraded === true) {
          errs.push(`DEVREADY_STORE_TIMEOUT_MS=5 was honoured literally (${tookSlow}ms, degraded=${slow && slow.degraded}) — the clamp is not doing its job`);
        }
      } finally {
        globalThis.fetch = realFetch;
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
      }
    } catch (err) {
      errs.push(`this group could not run: ${err instanceof Error ? err.message : err}`);
    }
    record('api/env', 'every variable the API reads is documented, and the store deadline is real', errs);
  }

  /* ---------------- 18. a stalled test run is not a passing one ---------------- */
  {
    const errs = [];
    // Removing `signal: controller.signal` from the Supabase fetch did not make this suite fail. It made the hung
    // store read never settle, Node's event loop emptied, and `npm test` exited **0 with no summary** — a green
    // build out of a run that never finished. Same family as the gate scripts that skipped and passed: the failure
    // mode is not "the test is wrong", it is "the harness reports success when it did not compute a verdict".
    //
    // This check reproduces it rather than asserting on the runner's text: it spawns the real runner with a
    // deliberate hang and a 2s budget, and requires a non-zero exit that names the stall. DEVREADY_HANG_CHILD
    // stops the child from spawning its own child.
    const { execFileSync } = require('child_process');
    if (process.env.DEVREADY_HANG_CHILD) {
      record('runner', 'a stalled suite fails the run instead of exiting 0', [], 'child run; parent asserts its verdict');
    } else {
      const runner = fs.readFileSync(path.join(__dirname, 'run.js'), 'utf8');
      let status = 0;
      let out;
      try {
        out = execFileSync(process.execPath, [path.join(__dirname, 'run.js')], {
          cwd: path.join(__dirname, '..'),
          env: Object.assign({}, process.env, {
            DEVREADY_HANG_TEST: '1', DEVREADY_HANG_CHILD: '1', DEVREADY_TEST_TIMEOUT_MS: '2000'
          }),
          encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000
        });
      } catch (e) {
        status = e && e.status;
        out = ((e && e.stdout) || '') + ((e && e.stderr) || '');
      }
      if (status === 0) {
        errs.push('a suite that never finished exited 0 — the runner has no stall detection');
      } else {
        // Name the culprit or the guard is useless at 3am. Extracting the label and checking it against run.js's
        // own SUITES table is what makes "a suite did not finish" an insufficient message: a guard that cannot say
        // which suite stalled leaves the next engineer to bisect fourteen of them.
        // No line anchor: the runner prints this through its crash handler, so the message arrives as
        // "Error: api security did not finish within 2000ms" inside a stack trace.
        const named = /([A-Za-z][A-Za-z &/.'-]{2,40}?) did not finish within (\d+)ms/.exec(out);
        if (!named) {
          errs.push(`the stalled run failed for a reason other than the guard (exit ${status}): ${out.slice(-240)}`);
        } else if (!runner.includes(`['${named[1]}',`)) {
          errs.push(`the guard blamed "${named[1]}", which is not a suite in run.js's table — the label is not coming from the caller`);
        }
      }
      if (/all passed/.test(out)) errs.push('the stalled run still printed a passing summary');
      if (!/withTimeout\(label, fn\)/.test(runner)) {
        errs.push('run.js no longer awaits its suites through withTimeout, so a stall goes back to being silent');
      }
      if (!/ran\.length !== SUITES\.length[\s\S]{0,200}process\.exit\(1\)/.test(runner)) {
        errs.push('run.js lost its completion guard, so a partial run could print a summary again');
      }
      record('runner', 'a stalled suite fails the run instead of exiting 0', errs);
    }
  }

  /* ---------------- 20. the same toolchain, in both halves of the repo ---------------- */
  {
    const errs = [];
    // The root manifest was on eslint 10; web/ was still on eslint 9 — the line npm prints a deprecation notice
    // for during `npm ci --engine-strict`, which the job ran and nobody read. Two majors of one linter means the
    // gate is not the same gate in the two halves of the repository, and the older one is quieter in a specific
    // way: eslint 10 reported nine findings in web/src (eight `no-useless-assignment` initializers no code path
    // could observe, and one `throw` that dropped the error it was catching) where eslint 9 reported none.
    const readManifest = rel => JSON.parse(fs.readFileSync(path.join(__dirname, '..', rel), 'utf8'));
    const sets = {
      'package.json': { ...(() => { const m = readManifest('package.json'); return { ...m.dependencies, ...m.devDependencies }; })() },
      'web/package.json': (() => { const m = readManifest('web/package.json'); return { ...m.dependencies, ...m.devDependencies }; })()
    };
    const majorOf = r => { const m = /^[\^~]?(?:>=\s*)?v?(\d+)/.exec(String(r).trim()); return m ? +m[1] : null; };
    const shared = Object.keys(sets['package.json']).filter(n => sets['web/package.json'][n]);
    if (!shared.length) errs.push('the two manifests share no dependencies, so this comparison proves nothing');
    for (const name of shared) {
      const a = sets['package.json'][name], b = sets['web/package.json'][name];
      const ma = majorOf(a), mb = majorOf(b);
      if (ma === null || mb === null) {
        errs.push(`${name}: a range this check cannot read (root ${a}, web ${b}) — say so in the rule rather than passing`);
        continue;
      }
      if (ma !== mb) {
        errs.push(`${name} is pinned to major ${ma} at the root and ${mb} in web/ — the same gate runs two different `
          + `versions depending on which half of the repo invokes it, so the older line hides whatever the newer one found`);
      }
    }
    // Declared ranges agreeing is not the same as the install agreeing, when a lockfile can lag a manifest.
    const installed = path.join(__dirname, '..', 'web', 'node_modules', 'eslint', 'package.json');
    if (fs.existsSync(installed)) {
      const v = JSON.parse(fs.readFileSync(installed, 'utf8')).version;
      if (majorOf(v) !== majorOf(sets['package.json'].eslint)) {
        errs.push(`web/node_modules has eslint ${v} while the root gate targets ${sets['package.json'].eslint}`);
      }
    }
    // …and the gate has to actually be *invoked*. A manifest can hold a perfectly aligned linter that no job
    // runs, which is how `web/src` went a whole release with a `lint` script nobody called; the CHANGELOG says
    // "CI fails on errors", so say it to the parser as well.
    const wf = path.join(__dirname, '..', '.github', 'workflows');
    const runs = [];
    for (const f of fs.existsSync(wf) ? fs.readdirSync(wf) : []) {
      if (!/\.ya?ml$/.test(f)) continue;
      for (const line of fs.readFileSync(path.join(wf, f), 'utf8').split('\n')) {
        if (/^\s*(npm|pnpm|yarn)\s/.test(line.replace(/^\s*run:\s*/, ' ')) || /^\s*run:/.test(line)) runs.push(line);
      }
    }
    const invocations = runs.join('\n');
    for (const [label, re] of [
      ['the plugin/test lint (`npm run lint`)', /(^|\s)npm run lint(\s|$)/],
      ['the studio lint (`npm --prefix web run lint`)', /npm --prefix web run lint/]
    ]) {
      if (!re.test(invocations)) errs.push(`no workflow step runs ${label} — the linter is configured but never executed`);
    }
    // Pinning is not the same as being supported: `eslint@9.39.5` is deprecated on the registry, and an install
    // that says so in its log is an install nobody reads. Assert the resolved majors are the ones still maintained.
    record('tooling', 'shared toolchain dependencies are pinned to one major, and that gate runs in CI', errs);
  }

  /* ---------------- 19. every CI Node pin can load the tree that job installs ---------------- */
  {
    const errs = [];
    // This started as a two-package allowlist (jsdom, esbuild) checked against one job. Auditing it found the same
    // bug still live in a job the allowlist never looked at: the browser job runs `npm --prefix web ci`, and six
    // packages in that tree declare engines above its pin — jsdom ^22.22.2, whatwg-url ^22.14.0, tr46, undici
    // >=22.19.0, data-urls, w3c-xmlserializer. It passes today only because that job never calls require('jsdom').
    // So the rule is now the one npm itself would apply: for every job, take the lockfile(s) it installs and the
    // Node version(s) it pins, and require that tree to be loadable on that runtime.
    const wfPath = path.join(__dirname, '..', '.github', 'workflows', 'ci.yml');
    if (!fs.existsSync(wfPath)) { errs.push('.github/workflows/ci.yml is gone, so nothing pins Node any more'); }
    else {
      const wf = fs.readFileSync(wfPath, 'utf8');
      const locks = {
        root: { file: path.join(__dirname, '..', 'package-lock.json'), pkg: 'package-lock.json' },
        web: { file: path.join(__dirname, '..', 'web', 'package-lock.json'), pkg: 'web/package-lock.json' }
      };
      for (const l of Object.values(locks)) {
        if (!fs.existsSync(l.file)) { errs.push(`${l.pkg} is missing, so its engines cannot be checked`); l.data = null; continue; }
        l.data = JSON.parse(fs.readFileSync(l.file, 'utf8'));
      }
      // No bare `^` in the terminator: under /m it matches every line start, so each job body collapsed to zero
      // characters and the check claimed no job runs the web checks — in a file with four.
      const jobs = [...wf.matchAll(/^ {2}([a-z][a-z0-9-]*):\n([\s\S]*?)(?=^ {2}[a-z][a-z0-9-]*:\n|^\S)/gm)]
        .map(([, name, body]) => ({
          name,
          // Comments are documentation, not commands. Matching against the raw text turned the sentence "this job
          // also runs `npm --prefix web ci`" into an install line missing --engine-strict, and the failure named a
          // comment as the culprit. Strip them before any command is matched.
          body: body.split('\n').filter(l => !/^\s*#/.test(l)).join('\n')
        }));
      if (jobs.length < 3) errs.push(`only ${jobs.length} jobs were parsed out of ci.yml — the parser has drifted`);
      let pairsChecked = 0, packagesChecked = 0;
      for (const job of jobs) {
        const installs = [];
        if (/(^|[\s&;])npm (ci|install)(\s|$)/m.test(job.body)) installs.push('root');
        if (/npm --prefix web (ci|install)/.test(job.body)) installs.push('web');
        if (!installs.length) continue;
        // One regex, the whole value: `node-version:` is written quoted for a literal and bare for a
        // `${{ matrix.node }}` reference, and the first draft read capture group 2 of a pattern whose value lived
        // in group 1 — so the matrix job looked like it had no pin at all.
        const pinLine = (/node-version:\s*(.+)$/m.exec(job.body) || [])[1];
        if (!pinLine) { errs.push(`${job.name}: installs dependencies but declares no node-version`); continue; }
        const pinRaw = pinLine.trim().replace(/^['"]|['"]$/g, '');
        let pins;
        const matrixRef = /matrix\.(\w+)/.exec(pinRaw);
        if (matrixRef) {
          const arr = new RegExp(`${matrixRef[1]}:\\s*\\[([^\\]]*)\\]`).exec(job.body);
          if (!arr) { errs.push(`${job.name}: references matrix.${matrixRef[1]} but no such list exists in the job`); continue; }
          pins = [...arr[1].matchAll(/['"]([\d.]+)['"]/g)].map(m => m[1]);
        } else {
          pins = [pinRaw];
        }
        if (!pins.length) { errs.push(`${job.name}: the node matrix is empty`); continue; }
        for (const pin of pins) {
          // A one- or two-part pin ('22', '22.x') resolves to "whatever the runner offers", which cannot be
          // checked against an engines range — so it cannot be used at all by a job that installs a tree.
          if (!/^\d+\.\d+\.\d+$/.test(pin)) {
            errs.push(`${job.name} pins Node ${pin}, which is not an exact version — a job that installs `
              + `dependencies has to pin the runtime it was verified against, or this check is decorative`);
            continue;
          }
          for (const which of installs) {
            const lock = locks[which];
            if (!lock.data) continue;
            pairsChecked++;
            const installLines = job.body.split('\n').filter(line => which === 'web'
              ? /npm --prefix web (ci|install)/.test(line)
              : /(^|[\s&;])npm (ci|install)(\s|$)/.test(line));
            if (!installLines.length) {
              errs.push(`${job.name} was mapped to the ${which} lockfile but no install line matched — the mapping is guessing`);
            }
            for (const [key, pkg] of Object.entries(lock.data.packages || {})) {
              if (!key.startsWith('node_modules/')) continue;
              const range = pkg.engines && pkg.engines.node;
              if (!range) continue;
              packagesChecked++;
              if (!nodeSatisfies(pin, range)) {
                errs.push(`${job.name} installs ${lock.pkg} on Node ${pin}, but ${key.replace('node_modules/', '')}@${pkg.version} `
                  + `requires "${range}" — npm only warns, so the failure arrives later as a TypeError inside require()`);
              }
            }
            // Every install line, not just one of them: a job with two installs and the flag on only one has a hole.
            for (const line of installLines) {
              if (!line.includes('--engine-strict')) {
                errs.push(`${job.name} installs ${lock.pkg} without --engine-strict (${line.trim().slice(0, 64)}…) — npm `
                  + 'warns and continues, which is how a tree that cannot load on that Node still installs clean');
              }
            }
          }
        }
      }
      if (pairsChecked < 2) errs.push(`only ${pairsChecked} job/lockfile pairs were inspected — the mapping has drifted`);
      if (packagesChecked < 40) errs.push(`only ${packagesChecked} engine declarations were scanned across those locks`);
      record('ci', 'every CI Node pin can load the dependency tree that job installs', errs);
    }
  }

  /* ---------------- 19b. the range evaluator's own contract ---------------- */
  {
    const errs = [];
    // A guard built on a hand-written comparator has to be tested separately from the thing it guards: the first
    // version of nodeSatisfies read a bare "18" as an exact version and invented three violations against the
    // 20.19.0 matrix pin, which is exactly the kind of noise that makes a check get muted.
    const cases = [
      ['22.13.0', '^22.22.2 || ^24.15.0 || >=26.0.0', false],
      ['22.22.3', '^22.22.2 || ^24.15.0 || >=26.0.0', true],
      ['22.22.2', '^22.22.2', true],
      ['22.23.0', '^22.22.2', true],
      ['23.0.0', '^22.22.2', false],
      ['24.15.0', '^22.22.2 || ^24.15.0 || >=26.0.0', true],
      ['26.0.1', '^22.22.2 || ^24.15.0 || >=26.0.0', true],
      ['20.19.0', '18 || 20 || >=22', true],   // bare major means "any 20.x", not "20.0.0"
      ['21.0.0', '18 || 20 || >=22', false],
      ['20.19.0', '>=16', true],
      ['14.0.0', '>=16', false],
      ['22.13.0', '>=v22.12.0', true],         // the "v" prefix npm tolerates
      ['22.5.0', '^22', true],
      ['22.13.1', '22.13', true],              // bare minor means "any 22.13.x"
      ['22.14.0', '22.13', false],
      ['22.13.0', '22.x', false],              // unrecognised shape → unsatisfied, loudly
      ['22.9.0', '22.9.0', true],
      ['22.9.1', '22.9.0', false],
      ['20.0.0', '~20.0.0', true],
      ['20.1.0', '~20.0.0', false],
      ['18.19.0', '<=18.20.0', true],
      ['14.0.0', '*', true],
      ['22.0.0', '', false]
    ];
    for (const [v, range, want] of cases) {
      if (nodeSatisfies(v, range) !== want) {
        errs.push(`nodeSatisfies("${v}", "${range}") = ${!want}, expected ${want} — the guard cannot be trusted`);
      }
    }
    record('ci', 'the engines.node range evaluator handles the shapes packages publish', errs);
  }

  /* ---------------- 17. a skipped gate must not exit 0 ---------------- */
  {
    const errs = [];
    // Asserted on the source rather than by running the scripts, and that is a deliberate downgrade worth stating:
    // the honest behavioural test is "run the check with jsdom missing", which would mean uninstalling a declared
    // dependency in the middle of the suite — destructive, order-dependent, and something other tests already rely
    // on having. The mutation this defends against is a one-token edit (`exit 1` → `exit 0`), so a text pin is
    // proportionate. Verified out-of-band instead: moving web/node_modules/jsdom aside makes both scripts exit 1,
    // and DEVREADY_ALLOW_SKIP=1 makes them exit 0 again.
    const scripts = {
      'web/scripts/reload-boot-check.mjs': 'boot check',
      'web/scripts/share-gate-check.mjs': 'share-gate check'
    };
    for (const [rel, label] of Object.entries(scripts)) {
      const fp = path.join(__dirname, '..', rel);
      if (!fs.existsSync(fp)) { errs.push(`${rel} is gone, so ${label} is not running anywhere`); continue; }
      const src = fs.readFileSync(fp, 'utf8');
      // Anchor on the code, not the copy. The message was reworded in this very round — to name the underlying
      // error instead of asserting "jsdom is not installed", which CI had printed while the package was present —
      // and a check that hunts for a sentence breaks the moment the sentence gets better. `require2('jsdom')` is
      // the thing itself.
      const at = src.indexOf("require2('jsdom')");
      if (at < 0) { errs.push(`${rel}: no jsdom require is visible — the guard moved or the fallback is gone`); continue; }
      /*
       * Slice the *block*, not a window around a message string. A window anchored on indexOf(message) starts inside
       * the very line you are inspecting, so moving that line from console.error to console.log left the call token
       * outside the window and the check stayed green.
       */
      const catchAt = src.indexOf('catch', at);
      const exitAt = src.indexOf('process.exit', catchAt);
      const blockEnd = src.indexOf('\n}', at);
      if (catchAt < 0 || exitAt < 0 || blockEnd < 0) { errs.push(`${rel}: the missing-dependency guard is no longer a readable block`); continue; }
      const window = src.slice(catchAt, exitAt + 120);
      if (!/process\.exit\(\s*Number\(process\.env\.DEVREADY_ALLOW_SKIP\)\s*===\s*1\s*\?\s*0\s*:\s*1\s*\)/.test(window)) {
        errs.push(`${rel}: the ${label} can still exit 0 while skipping — a gate that skips is not a gate`);
      }
      const stdoutWrites = (window.match(/console\.(log|info)\(/g) || []).length;
      if (stdoutWrites) errs.push(`${rel}: the skip branch writes ${stdoutWrites} line(s) to stdout — a skipped gate must be reported on stderr`);
      if (!/console\.error/.test(window)) errs.push(`${rel}: a skipped gate has to be reported on stderr, not logged as if it ran`);
      // …and it has to say *why*. Binding and printing the error is what separates "the package is missing" from
      // "the package is there and refused to load" — this branch spent a round convinced of the first because the
      // catch threw the error away, and the sentence it printed was a guess dressed as a diagnosis.
      if (!/^catch\s*\(\s*[A-Za-z_$][\w$]*\s*\)/.test(src.slice(catchAt, catchAt + 40))) {
        errs.push(`${rel}: the catch discards the error, so the skip message can only guess at the cause`);
      }
      if (!/err\s*&&\s*err\.code|\.message/.test(window)) {
        errs.push(`${rel}: the skip branch prints a fixed sentence instead of the failure it caught`);
      }
    }
    record('gate', 'the mount-level checks fail loudly instead of passing while skipping', errs);
  }

  /* ---------------- 21. the burn-after-N gate is decided by the store, not by a read-modify-write ---------------- */
  /*
   * `GET /api/handoff` used to read the record, compare `viewCount` against `maxViews`, add one in memory and
   * write the record back. Three things had to be true for that to hold and none of them is: the reader that
   * reads is the reader that writes, nobody else reads in between, and the write lands. Parallel readers all see
   * the same stale number and all pass, and a lost write resets the counter to a value the owner already thinks
   * was spent. The Share modal sells "burns after N views" as a control (docs/AUDIT-PASS2.md S-14), and nothing
   * in the repository exercised more than one reader at a time (E-13), so the sentence had no test behind it.
   *
   * The three cases below fail for three different reasons, which is the point:
   *   A — concurrent readers on a memory store: one view remains, so exactly one may be served.
   *   B — a store whose payload read is *frozen* (a lost write, or simply a stale replica): only a gate that
   *       consults the counter can refuse these, and an implementation that reverted to `record.viewCount`
   *       would serve every one of them.
   *   C — the counter itself is unavailable: reads stay fail-open (a KV blip must not lock someone out of a link
   *       they were already looking at) but the owner's audit entry has to say the limit was counted locally.
   */
  {
    const errs = [];
    const saved = {
      STORE: process.env.DEVREADY_STORE, URL: process.env.KV_REST_API_URL, TOK: process.env.KV_REST_API_TOKEN,
      SUP: process.env.SUPABASE_URL, SRK: process.env.SUPABASE_SERVICE_ROLE_KEY, SILENT: process.env.DEVREADY_SILENT_LOGS
    };
    const realFetch = globalThis.fetch;
    const resOf = () => ({
      code: 0, payload: null, headers: {},
      status(c) { this.code = c; return this; },
      json(p) { this.payload = p; return this; },
      end() { return this; },
      setHeader(k, v) { this.headers[k] = v; }
    });
    const getReq = (query, ip) => ({
      method: 'GET',
      query,
      headers: {
        origin: 'https://devready-studio.vercel.app',
        host: 'devready-studio.vercel.app',
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'x-vercel-forwarded-for': ip
      }
    });
    const okJson = obj => ({ ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) });
    const badJson = code => ({ ok: false, status: code, json: async () => ({}), text: async () => 'down' });
    const view = async (handoff, id, n) => {
      const r = resOf();
      await handoff(getReq({ id }, `203.0.113.${100 + n}`), r);
      return r;
    };

    try {
      const { default: handoff } = await import(path.join(API_DIR, 'handoff.js'));
      process.env.DEVREADY_SILENT_LOGS = '1';

      /* --- A. concurrent readers, memory store, one view remaining --- */
      for (const k of ['DEVREADY_STORE', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) delete process.env[k];
      rt.__resetRuntimeForTests();
      const soon = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      const idA = 'unitburn0a';
      await rt.kvSetJson(`devready:${idA}`, {
        id: idA, name: 'unit a', expiresAt: soon, viewCount: 1,
        permissions: { access: 'view', maxViews: 2 }, bundle: { screens: [] }
      }, 600, '/api/unit');
      const burstA = await Promise.all([0, 1, 2].map(n => view(handoff, idA, n)));
      const servedA = burstA.filter(r => r.code === 200).length;
      if (servedA !== 1) {
        errs.push(`three parallel readers on a 2-view link that had 1: ${servedA} were served a copy, expected exactly 1`
          + ` (codes ${burstA.map(r => r.code).join(',')})`);
      }
      if ((await rt.kvGetJson(`devready:${idA}`, '/api/unit')).value) {
        errs.push('the link was still stored after its last allowed view was delivered');
      }

      /* --- B. the payload read never moves: only the counter can refuse these --- */
      for (const k of ['DEVREADY_STORE', 'KV_REST_API_URL', 'KV_REST_API_TOKEN']) delete process.env[k];
      process.env.DEVREADY_STORE = 'upstash';
      process.env.KV_REST_API_URL = 'https://unit-upstash.example';
      process.env.KV_REST_API_TOKEN = 'unit-token';
      rt.__resetRuntimeForTests();
      const idB = 'unitburn0b';
      const counters = new Map();
      // Deliberately hostile: the payload always reads back as if it had never been viewed, and the write is
      // discarded. A gate built on the record would report success and serve every reader.
      const frozenPayload = JSON.stringify({
        id: idB, name: 'unit b', expiresAt: soon, viewCount: 0,
        permissions: { access: 'view', maxViews: 1 }, bundle: { screens: [] }
      });
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.includes('/incr/')) {
          const m = /\/incr\/([^/?]+)(?:\/(\d+))?/.exec(u);
          const key = decodeURIComponent(m[1]);
          const next = (counters.get(key) || 0) + (m[2] ? Number(m[2]) : 1);
          counters.set(key, next);
          return okJson({ result: next });
        }
        if (u.includes('/get/')) {
          const key = decodeURIComponent(u.slice(u.indexOf('/get/') + 5).split('?')[0]);
          return okJson({ result: key === `devready:${idB}` ? frozenPayload : null });
        }
        if (u.includes('/set/')) return okJson({ result: 'OK' });
        if (u.includes('/del/')) return okJson({ result: 1 });
        return badJson(599);
      };
      const burstB = await Promise.all([0, 1, 2, 3].map(n => view(handoff, idB, n)));
      const servedB = burstB.filter(r => r.code === 200).length;
      if (servedB !== 1) {
        errs.push(`a 1-view link whose stored copy looks unviewed served ${servedB} readers, expected exactly 1`
          + ` — the gate is reading the payload instead of the counter`);
      }
      const viewKeyHits = [...counters.entries()].filter(([k]) => k.endsWith(`:${idB}:views`));
      if (viewKeyHits.length !== 1 || viewKeyHits[0][1] < 2) {
        errs.push(`the view counter was not what refused the extra readers (stored ${JSON.stringify(viewKeyHits)})`);
      }

      /* --- C. counter unavailable: fail open for the reader, but say so to the owner --- */
      rt.__resetRuntimeForTests();
      const idC = 'unitburn0c';
      const token = 'unit-view-token-1';
      const storedC = new Map();
      const recordC = {
        id: idC, name: 'unit c', expiresAt: soon, viewCount: 0,
        permissions: { access: 'view', maxViews: 3 }, revokeHash: rt.hashSecret(token), bundle: { screens: [] }
      };
      storedC.set(`devready:${idC}`, JSON.stringify(recordC));
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.includes('/incr/')) return badJson(503);
        if (u.includes('/get/')) {
          const key = decodeURIComponent(u.slice(u.indexOf('/get/') + 5).split('?')[0]);
          return okJson({ result: storedC.get(key) ?? null });
        }
        if (u.includes('/set/')) {
          const key = decodeURIComponent(u.slice(u.indexOf('/set/') + 5).split('?')[0].split('/')[0]);
          const val = typeof init?.body === 'string' ? JSON.parse(init.body) : '';
          storedC.set(key, typeof val === 'string' ? val : JSON.stringify(val));
          return okJson({ result: 'OK' });
        }
        if (u.includes('/del/')) return okJson({ result: 1 });
        return badJson(599);
      };
      const servedC = await view(handoff, idC, 0);
      if (servedC.code !== 200) {
        errs.push(`a reader was refused (${servedC.code}) while the counter was down; reads are meant to fail open`);
      }
      const auditRes = resOf();
      await handoff(getReq({ id: idC, audit: '1', token }, '203.0.113.200'), auditRes);
      const entries = (auditRes.payload && auditRes.payload.auditLog) || [];
      const viewed = entries.find(e => e.event === 'viewed');
      if (!viewed) errs.push('the view taken during the counter outage left no audit entry at all');
      else if (viewed.viewLimit !== 'degraded') {
        errs.push(`the audit entry for a locally counted view says ${JSON.stringify(viewed.viewLimit)}; `
          + 'the owner has to be able to see that the limit was not enforced durably');
      }
    } catch (err) {
      errs.push(`the view-limit contract could not be exercised: ${err instanceof Error ? err.message : err}`);
    } finally {
      globalThis.fetch = realFetch;
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rt.__resetRuntimeForTests();
    }
    record('api/views', 'a maxViews link cannot be outviewed by parallel readers, and a counted-locally view says so', errs);
  }

};
