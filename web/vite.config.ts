import { defineConfig, loadEnv, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Stamp dist/sw.js with the exact Vite-built hashed assets + content hash for full offline mode
function pwaPrecacheManifest(): Plugin {
  let outDir = 'dist';
  return {
    name: 'devready-pwa-precache',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const urls: string[] = [];
      const hash = crypto.createHash('sha256');

      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
            continue;
          }
          const rel = '/' + path.relative(outDir, full).split(path.sep).join('/');
          // Exclude sw.js itself, robots.txt, and large og-card banner from eager precache
          if (rel === '/sw.js' || rel === '/robots.txt' || rel === '/og-card.png' || rel.endsWith('.map')) {
            continue;
          }
          urls.push(rel);
          hash.update(rel);
          hash.update(String(fs.statSync(full).size));
        }
      };

      walk(outDir);
      urls.sort();
      const version = hash.digest('hex').slice(0, 12);

      const raw = fs.readFileSync(swPath, 'utf8');
      const stamped = raw
        .replace("'__CACHE_VERSION__'", JSON.stringify(version))
        .replace('/*__PRECACHE_MANIFEST__*/[]', JSON.stringify(urls));

      fs.writeFileSync(swPath, stamped, 'utf8');
    }
  };
}

/**
 * The API handlers read their store config (`SUPABASE_URL`, `UPSTASH_REDIS_REST_URL`, …) from
 * `process.env`, and Vite does not put `.env.local` there — it only exposes `VITE_*` to the client. So
 * copy the file's variables in, which is what makes the durable-store paths (short links, rate limits)
 * testable locally with the same env names Vercel uses in production.
 */
function applyLocalApiEnv(server: ViteDevServer): void {
  const env = loadEnv(server.config.mode, server.config.envDir || process.cwd(), '');
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/** The serverless routes, mounted in dev exactly as Vercel runs them in production. */
const LOCAL_API_ROUTES: Array<[string, string]> = [
  ['/api/handoff', 'api/handoff.js'],
  ['/api/project', 'api/project.js'],
  ['/api/sync', 'api/sync.js'],
  ['/api/keepalive', 'api/keepalive.js'],
  ['/api/health', 'api/health.js']
];

// Local dev middleware that runs the exact same Vercel handlers — /api/handoff used to be the only one
// wired up, which left team sync, shared workspaces and the health gate untestable without a deploy.
function localHandoffApi(): Plugin {
  return {
    name: 'devready-local-handoff-api',
    configureServer(server) {
      applyLocalApiEnv(server);
      // Resolve against Vite's root, not against the temp file Vite rewrites this config into — a plain
      // relative import() string here would be looked up next to node_modules/.vite-temp/.
      const apiRoot = server.config.root;
      for (const [routePath, moduleRel] of LOCAL_API_ROUTES) {
      server.middlewares.use(routePath, async (req: IncomingMessage, res: ServerResponse) => {
        try {
          const mod = await import(pathToFileURL(path.resolve(apiRoot, moduleRel)).href);
          const handler = mod.default;
          const url = new URL(req.url || '/', 'http://localhost');
          const query: Record<string, string> = {};
          url.searchParams.forEach((v, k) => { query[k] = v; });

          let body: unknown = undefined;
          if (req.method === 'POST') {
            const MAX_DEV_BYTES = 4.5 * 1024 * 1024;
            const chunks: Buffer[] = [];
            let total = 0;
            for await (const chunk of req) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              total += buf.length;
              if (total > MAX_DEV_BYTES) {
                res.statusCode = 413;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({ error: 'Bundle exceeds 4 MB transfer limit' }));
                return;
              }
              chunks.push(buf);
            }
            const raw = Buffer.concat(chunks).toString('utf8');
            if (raw) {
              try {
                body = JSON.parse(raw);
              } catch {
                res.statusCode = 400;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({ error: 'Invalid JSON body' }));
                return;
              }
            } else {
              body = {};
            }
          }

          const vReq = Object.assign(req, { query, body });
          const vRes = {
            statusCode: 200,
            setHeader: (k: string, v: string) => res.setHeader(k, v),
            status(code: number) {
              this.statusCode = code;
              res.statusCode = code;
              return this;
            },
            json(data: unknown) {
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify(data));
            },
            end(data?: string) {
              res.end(data);
            }
          };

          await handler(vReq, vRes);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Internal error' }));
        }
      });
      }
    }
  };
}

export default defineConfig({
  plugins: [react(), localHandoffApi(), pwaPrecacheManifest()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    allowedHosts: true
  }
});
