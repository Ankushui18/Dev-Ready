-- DevReady Studio — durable store on Supabase (Postgres / PostgREST)
--
-- What this is for. The API stores four things by key: encrypted handoff bundles (short ?s=<id>#k=<key>
-- links), team-sync rooms, MCP tokens and per-IP rate-limit counters. Without one of these backends the
-- store is a per-instance in-memory map, which is why the studio falls back to long portable links: a
-- memory entry dies with the cold start, and a link that 404s shares nothing. Supabase is the second
-- durable option after Upstash Redis — same two-env-var setup, but the rows are plain SQL you can query,
-- back up and expire on your own schedule.
--
-- Run this once in the Supabase dashboard: SQL Editor → New query → paste → Run. Then add the two env
-- vars to Vercel (Project Settings → Environment Variables), and /api/health should report
-- {"backend":"supabase","ok":true}.
--
--   SUPABASE_URL                https://<your-project-ref>.supabase.co
--   SUPABASE_SERVICE_ROLE_KEY   the service_role secret from Project Settings → API keys
--
-- The service-role key is server-only: it is read by the API routes and never sent to a browser. With
-- RLS enabled and no policies below, the anon key can read nothing at all — if you would rather use the
-- anon key, add a policy for it and keep it restricted to this table.

create table if not exists public.devready_kv (
  key         text primary key,
  -- A record is a JSON object; a counter is {"n": <int>}. Stored as jsonb so it stays queryable.
  value       jsonb not null,
  expires_at  timestamptz not null,
  updated_at  timestamptz not null default now()
);

-- Reads are all by primary key; the expiry sweep below is the only other query.
create index if not exists devready_kv_expires_at_idx on public.devready_kv (expires_at);

alter table public.devready_kv enable row level security;

-- Revoke the paths that would let an anon/authenticated caller read every handoff record. PostgREST uses
-- the role of the JWT it was given; the service_role bypasses RLS, which is what the API presents.
revoke all on public.devready_kv from anon, authenticated;

-- Atomic increment for rate-limit windows and metric counters.
--
-- A read-then-write would let two concurrent requests both see the old count and both sail past the
-- limit, so the increment has to happen in one statement. Insert-on-conflict does that; `where`
-- semantics are exactly what a fixed-window counter needs — a fresh window starts at 1 and gets its own
-- expiry, while a live window is extended never.
create or replace function public.devready_incr(
  p_key   text,
  p_ttl   integer default 0,
  p_delta integer default 1
) returns integer
language sql
security definer
set search_path = public
as $$
  insert into public.devready_kv as kv (key, value, expires_at, updated_at)
  values (
    p_key,
    jsonb_build_object('n', p_delta),
    now() + make_interval(secs => greatest(coalesce(p_ttl, 0), 1)),
    now()
  )
  on conflict (key) do update
     set value = jsonb_build_object('n', (coalesce((kv.value ->> 'n')::bigint, 0) + p_delta)::int),
         -- An expired row is a new window: reset its clock instead of inheriting the dead one.
         expires_at = case
           when kv.expires_at <= now() then now() + make_interval(secs => greatest(coalesce(p_ttl, 0), 1))
           else kv.expires_at
         end,
         updated_at = now()
  returning (kv.value ->> 'n')::int;
$$;

-- The increment function runs as its owner (that is how it can write past RLS), so keep it to the API role
-- alone: an anonymous caller could otherwise bump a rate-limit window or a metric counter at will.
--
-- These two statements have to sit *below* the create. `REVOKE EXECUTE ON FUNCTION <signature>` is not a
-- no-op when the function is missing — Postgres raises `function ... does not exist`, and the whole script
-- aborts, so a fresh project could never be initialised at all. The cas/rev grants below already follow this
-- order; this one pair was the exception.
revoke execute on function public.devready_incr(text, integer, integer) from public, anon, authenticated;
grant execute on function public.devready_incr(text, integer, integer) to service_role;

-- Compare-and-swap for the shared team workspace (web/api/project.js).
--
-- Several people can have the same project open, so "read it, edit it, write it back" would silently
-- drop whichever write landed second. The revision check therefore has to happen in the same statement as
-- the write: `where rev = p_expect_rev` matches at most one row, so exactly one writer wins and everyone
-- else gets the current revision back to merge against. Returns no rows when the revision is stale, which
-- the route turns into a 409 rather than a clobber.
create or replace function public.devready_cas(
  p_key        text,
  p_expect_rev bigint,
  p_value      jsonb,
  p_ttl        integer default 0
) returns bigint
language sql
security definer
set search_path = public
as $$
  insert into public.devready_kv as kv (key, value, expires_at, updated_at)
  values (
    p_key,
    jsonb_build_object('rev', 1, 'value', p_value),
    now() + make_interval(secs => greatest(coalesce(p_ttl, 0), 1)),
    now()
  )
  on conflict (key) do update
     set value      = jsonb_build_object('rev', (kv.value ->> 'rev')::bigint + 1, 'value', p_value),
         expires_at = now() + make_interval(secs => greatest(coalesce(p_ttl, 0), 1)),
         updated_at = now()
   where coalesce((kv.value ->> 'rev')::bigint, 0) = p_expect_rev
  returning (kv.value ->> 'rev')::bigint;
$$;

revoke execute on function public.devready_cas(text, bigint, jsonb, integer) from public, anon, authenticated;
grant execute on function public.devready_cas(text, bigint, jsonb, integer) to service_role;

-- Reading the current revision without pulling the payload: the route needs it to answer a stale write
-- with "the server is at rev N", and a project payload can be hundreds of kB.
create or replace function public.devready_rev(
  p_key text
) returns bigint
language sql
security definer
set search_path = public
as $$
  select coalesce((value ->> 'rev')::bigint, 0) from public.devready_kv where key = p_key;
$$;

revoke execute on function public.devready_rev(text) from public, anon, authenticated;
grant execute on function public.devready_rev(text) to service_role;

-- Handoff rows carry their own expires_at and the API treats an expired row as missing on read, so
-- nothing is ever served late. This keeps the table from filling up with rows nobody reads any more.
-- Optional: enable pg_cron (Project Settings → Database → extensions) and schedule the sweep.
--
--   create extension if not exists pg_cron;
--   select cron.schedule('devready-kv-sweep', '17 4 * * *',
--     $$delete from public.devready_kv where expires_at < now()$$);
--
-- Without it, expired rows are deleted lazily on read and the table just grows a little. The studio can
-- also sweep from the outside: the daily Vercel cron on /api/keepalive issues
-- DELETE /rest/v1/devready_kv?expires_at=lt.<now>, which needs no extension at all (and pings the
-- database, which keeps a free-tier project from being paused for inactivity).
