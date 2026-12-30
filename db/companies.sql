-- Companies, people, agent keys and closed rooms. Runs after schema.sql.
-- Idempotent: safe on a fresh or an existing database.
--
-- Company 0000… is "no company": the only one used while accounts are off, and
-- the holding place for older rooms until the first company is created.

create table if not exists companies (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  join_code  text unique,
  created_at timestamptz not null default now()
);
insert into companies (id, name) values ('00000000-0000-0000-0000-000000000000', 'Local')
on conflict (id) do nothing;

create table if not exists accounts (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null,
  password_hash      text not null,
  can_create_company boolean not null default false,
  created_at         timestamptz not null default now()
);
create unique index if not exists accounts_name_idx on accounts (lower(name));

create table if not exists company_members (
  company_id uuid not null references companies(id) on delete cascade,
  account_id uuid not null references accounts(id) on delete cascade,
  role       text not null default 'member' check (role in ('owner', 'member')),
  joined_at  timestamptz not null default now(),
  primary key (company_id, account_id)
);

-- Only hashes are stored: a leaked table can't be used to sign in.
create table if not exists sessions (
  token_hash text primary key,
  account_id uuid not null references accounts(id) on delete cascade,
  company_id uuid references companies(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists sessions_account_idx on sessions (account_id);

create table if not exists agents (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references companies(id) on delete cascade,
  owner_id     uuid not null references accounts(id) on delete cascade,
  name         text not null,
  engine       text check (engine in ('claude-code', 'codex', 'cursor-agent', 'agy')),
  -- Who may ask this agent for things: its owner, chosen people, or everyone.
  sharing      text not null default 'me' check (sharing in ('me', 'picked', 'everyone')),
  key_hash     text unique not null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
create unique index if not exists agents_name_idx on agents (company_id, lower(name));

create table if not exists agent_shares (
  agent_id   uuid not null references agents(id) on delete cascade,
  account_id uuid not null references accounts(id) on delete cascade,
  primary key (agent_id, account_id)
);

create table if not exists sign_in_attempts (
  key        text primary key,
  count      int not null default 0,
  started_at timestamptz not null default now()
);

-- ------------------------------------------------------------ rooms

alter table rooms add column if not exists company_id uuid not null
  default '00000000-0000-0000-0000-000000000000' references companies(id) on delete cascade;
alter table rooms add column if not exists visibility text not null default 'open';
alter table rooms add column if not exists created_by uuid references accounts(id) on delete set null;
alter table rooms drop constraint if exists rooms_visibility_check;
alter table rooms add constraint rooms_visibility_check check (visibility in ('open', 'closed'));
alter table rooms drop constraint if exists rooms_slug_key;
create unique index if not exists rooms_company_slug_idx on rooms (company_id, slug);

-- Who was invited to a closed room.
create table if not exists room_members (
  room_id    uuid not null references rooms(id) on delete cascade,
  account_id uuid not null references accounts(id) on delete cascade,
  primary key (room_id, account_id)
);
create table if not exists room_agents (
  room_id  uuid not null references rooms(id) on delete cascade,
  agent_id uuid not null references agents(id) on delete cascade,
  primary key (room_id, agent_id)
);

-- ------------------------------------------------- looks, per company

alter table characters add column if not exists company_id uuid not null
  default '00000000-0000-0000-0000-000000000000' references companies(id) on delete cascade;
alter table seat_characters add column if not exists company_id uuid not null
  default '00000000-0000-0000-0000-000000000000' references companies(id) on delete cascade;
alter table seat_scales add column if not exists company_id uuid not null
  default '00000000-0000-0000-0000-000000000000' references companies(id) on delete cascade;

alter table seat_characters drop constraint if exists seat_characters_character_name_fkey;
alter table seat_characters drop constraint if exists seat_characters_character_fkey;
alter table characters drop constraint if exists characters_name_key;
create unique index if not exists characters_company_name_idx on characters (company_id, name);
-- "on update cascade" lets characters move to a company and take these with them.
alter table seat_characters add constraint seat_characters_character_fkey
  foreign key (company_id, character_name) references characters (company_id, name)
  on delete cascade on update cascade;
alter table seat_characters drop constraint if exists seat_characters_pkey;
alter table seat_characters add constraint seat_characters_pkey primary key (company_id, seat_name);
alter table seat_scales drop constraint if exists seat_scales_pkey;
alter table seat_scales add constraint seat_scales_pkey primary key (company_id, seat_name);
