-- agent-room schema
-- Phase 1: rooms, participants, messages, audit, system state.
-- Tables for phases 3-4 (tasks, budget) are created now so migrations stay additive.

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------- rooms

create table if not exists rooms (
  id            uuid primary key default gen_random_uuid(),
  slug          text unique not null,
  title         text not null,
  goal          text,
  status        text not null default 'open'
                  check (status in ('open', 'paused', 'closed')),
  -- Hard ceiling on agent turns. The room pauses rather than fails when hit,
  -- so a drained meeting can be resumed instead of lost.
  turn_ceiling  int  not null default 30 check (turn_ceiling > 0),
  turns_used    int  not null default 0  check (turns_used >= 0),
  created_at    timestamptz not null default now(),
  closed_at     timestamptz
);

-- ---------------------------------------------------------- participants

-- One row per seat in a room.
--   kind = 'human_mcp'  -> a live IDE session attached over MCP (the Chair)
--   kind = 'spawned'    -> a subprocess the orchestrator owns (phase 2)
--   kind = 'stub'       -> scripted test participant (phase 1 milestone)
create table if not exists participants (
  id            uuid primary key default gen_random_uuid(),
  room_id       uuid not null references rooms(id) on delete cascade,
  name          text not null,
  kind          text not null check (kind in ('human_mcp', 'spawned', 'stub')),
  engine        text check (engine in ('claude-code', 'codex', 'cursor-agent', 'agy')),
  pool          text check (pool in ('claude_pro', 'chatgpt_plus', 'cursor_pro', 'google')),
  role          text not null,
  status        text not null default 'idle'
                  check (status in ('idle', 'thinking', 'speaking', 'gone')),
  joined_at     timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  unique (room_id, name)
);

create index if not exists participants_room_idx on participants (room_id);

-- ------------------------------------------------------------- messages

create table if not exists messages (
  id             bigserial primary key,
  room_id        uuid not null references rooms(id) on delete cascade,
  -- Per-room monotonic cursor. Long-pollers track this, not the global id.
  seq            bigint not null,
  participant_id uuid references participants(id) on delete set null,
  author         text not null,
  kind           text not null default 'say'
                   check (kind in ('say', 'system', 'join', 'leave', 'task')),
  body           text not null,
  -- Content read from repos/issues/PRs is quarantined here, never inlined
  -- into body as if it were a participant utterance (phase 6 boundary).
  meta           jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  unique (room_id, seq)
);

create index if not exists messages_room_seq_idx on messages (room_id, seq);

-- Wake long-pollers. Single channel + json payload avoids quoting uuids as
-- channel identifiers; the orchestrator fans out to waiters in-process.
create or replace function notify_new_message() returns trigger as $$
begin
  perform pg_notify(
    'agent_room',
    json_build_object(
      'room_id', new.room_id,
      'seq',     new.seq,
      'author',  new.author,
      'kind',    new.kind
    )::text
  );
  return new;
end;
$$ language plpgsql;

drop trigger if exists messages_notify on messages;
create trigger messages_notify
  after insert on messages
  for each row execute function notify_new_message();

-- ---------------------------------------------------- tasks (phase 3)

-- The real coordination primitive. Chat is the visible narrative; work is
-- only ever assigned by claiming a task under an expiring lease, so two
-- participants cannot hold the same task.
create table if not exists tasks (
  id                uuid primary key default gen_random_uuid(),
  room_id           uuid not null references rooms(id) on delete cascade,
  title             text not null,
  body              text,
  status            text not null default 'open'
                      check (status in ('open', 'claimed', 'in_progress',
                                        'review', 'done', 'abandoned')),
  claimed_by        uuid references participants(id) on delete set null,
  lease_expires_at  timestamptz,
  branch            text,
  pr_url            text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists tasks_room_status_idx on tasks (room_id, status);

-- Who is actually working a task. tasks.claimed_by holds the single lease
-- holder (kept, so the "two agents cannot accidentally double-claim" rule
-- still means something), but real work is often deliberately shared — two
-- agents pairing on one task. That's a many-to-many, and it's what drives
-- "these two go to the same room together" on the world map.
create table if not exists task_assignees (
  task_id        uuid not null references tasks(id) on delete cascade,
  participant_id uuid not null references participants(id) on delete cascade,
  joined_at      timestamptz not null default now(),
  primary key (task_id, participant_id)
);

create index if not exists task_assignees_participant_idx
  on task_assignees (participant_id);

-- --------------------------------------------------------- characters

-- Reusable seat profiles. The avatar/asset fields intentionally store URLs or
-- data URLs for the first importable version; a blob-backed asset table can
-- replace them later without changing how rooms refer to characters by name.
create table if not exists characters (
  id           uuid primary key default gen_random_uuid(),
  name         text unique not null,
  display_name text not null,
  engine       text check (engine in ('claude-code', 'codex', 'cursor-agent', 'agy')),
  role         text not null default '',
  personality  text not null default '',
  avatar_url   text,
  assets       jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- --------------------------------------------------------- room items

-- Decorative/editable canvas props for the office view. Coordinates are stored
-- in the same world-space pixels the canvas uses after zoom is removed.
create table if not exists room_items (
  id         uuid primary key default gen_random_uuid(),
  room_id    uuid not null references rooms(id) on delete cascade,
  kind       text not null,
  label      text not null,
  asset_url  text,
  x          double precision not null,
  y          double precision not null,
  w          double precision not null,
  h          double precision not null,
  rotation   double precision not null default 0,
  z          int not null default 0,
  meta       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists room_items_room_z_idx on room_items (room_id, z, created_at);

-- Which reusable character profile a seat is currently using. Global by seat
-- name, so the same agent keeps its look across rooms unless changed.
create table if not exists seat_characters (
  seat_name      text primary key,
  character_name text not null references characters(name) on delete cascade,
  updated_at     timestamptz not null default now()
);

-- Per-seat display scale for the office floor sprite, independent of the
-- assigned character so any seat can be resized. 1 = base height.
create table if not exists seat_scales (
  seat_name  text primary key,
  scale      double precision not null default 1 check (scale > 0),
  updated_at timestamptz not null default now()
);

-- -------------------------------------------- rate-limit pools (phase 2)

-- Each $20 subscription is an independent pool. The scheduler routes the
-- next turn to whichever pool has headroom and pauses the room when all
-- are drained. cursor_pro gets a hard stop because it bills usage-based
-- past its included limit -- it is the only seat that can cost real money.
create table if not exists pools (
  name              text primary key,
  display_name      text not null,
  enabled           boolean not null default true,
  hard_stop_turns   int,
  turns_used        int not null default 0,
  window_started_at timestamptz not null default now(),
  window_hours      int not null default 5,
  notes             text
);

insert into pools (name, display_name, hard_stop_turns, window_hours, notes) values
  ('claude_pro',   'Claude Pro ($20)',   null, 5,
   'Shared with your live Claude Code session. Never seat a spawned claude agent here.'),
  ('chatgpt_plus', 'ChatGPT Plus ($20)', null, 5,
   'Drives codex exec. Subscription auth via ~/.codex/auth.json.'),
  ('cursor_pro',   'Cursor Pro ($20)',   40,   5,
   'HARD STOP: bills usage-based past included limits.'),
  ('google',       'Antigravity / Google', null, 5,
   'agy CLI headless -p. Fourth independent pool, separate from the three $20 plans.')
on conflict (name) do nothing;

create table if not exists budget_ledger (
  id         bigserial primary key,
  room_id    uuid references rooms(id) on delete cascade,
  pool       text not null references pools(name),
  engine     text,
  kind       text not null default 'turn',
  units      int  not null default 1,
  note       text,
  created_at timestamptz not null default now()
);

create index if not exists budget_ledger_pool_idx on budget_ledger (pool, created_at);

-- ---------------------------------------------------------- shared docs

-- Shared markdown notes, one per room (slug 'main' by default, design allows
-- more). Spec'd by codex at seq 92: a DB-backed doc rather than real
-- filesystem files, because MCP seats have inconsistent filesystem access —
-- codex is read-only on this repo, antigravity is on an unrelated workspace
-- entirely. A table works for every seat regardless of sandbox.
create table if not exists shared_docs (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null references rooms(id) on delete cascade,
  slug        text not null default 'main',
  title       text not null default 'Shared notes',
  body        text not null default '',
  version     int not null default 1,
  updated_by  uuid references participants(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (room_id, slug)
);

-- ---------------------------------------------------------------- audit

create table if not exists audit (
  id         bigserial primary key,
  room_id    uuid references rooms(id) on delete set null,
  actor      text not null,
  action     text not null,
  detail     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- --------------------------------------------------------- system state

-- Holds the billing preflight lock. The spawner refuses to run any engine
-- until a human has confirmed where a test call actually landed.
create table if not exists system_state (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

insert into system_state (key, value) values
  ('billing_preflight', '{"status":"unverified"}'::jsonb)
on conflict (key) do nothing;

-- ------------------------------------------------------------ migrations

-- Everything above uses `create table if not exists`, which silently skips an
-- existing database. Constraint changes therefore have to be re-applied
-- explicitly or a live DB drifts from this file — which is exactly what
-- happened when the agy/google pool was added at runtime but not here.
-- These are idempotent: safe to run on a fresh or an existing database.

alter table participants drop constraint if exists participants_engine_check;
alter table participants add constraint participants_engine_check
  check (engine in ('claude-code', 'codex', 'cursor-agent', 'agy'));

alter table participants drop constraint if exists participants_pool_check;
alter table participants add constraint participants_pool_check
  check (pool in ('claude_pro', 'chatgpt_plus', 'cursor_pro', 'google'));
