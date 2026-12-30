/**
 * Companies, sign-in, agents and room invitations.
 *
 * One entry point, `accountApi`, serves /account/* for both the local server
 * and the hosted one, so the rules can't drift apart.
 */

import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type pg from "pg";
import { one, query, transaction } from "../db.js";
import { accountsOn, actor, canManage, LOCAL_COMPANY, requireManager, requirePerson, RoomError, type Actor } from "./access.js";
import { audit, getRoom } from "./store.js";

const COOKIE = "agent_room_session";
const SESSION_DAYS = 30;
const RESERVED = new Set(["system", "human", "chair", "guest", "everyone", "all"]);
const ENGINES = new Set(["claude-code", "codex", "cursor-agent", "agy"]);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const ids = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string" && UUID.test(v)))] : [];
const bad = (message: string, code = "bad_request") => new RoomError(message, 400, code);

/* -------------------------------------------------------------- passwords */

const scryptAsync = promisify(scrypt) as (p: string, salt: Buffer, len: number) => Promise<Buffer>;

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64")}.${(await scryptAsync(password, salt, 64)).toString("base64")}`;
}

// Checked when the name doesn't exist, so a wrong name takes as long as a wrong password.
const NOBODY = `${Buffer.alloc(16).toString("base64")}.${Buffer.alloc(64).toString("base64")}`;

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(".").map((part) => Buffer.from(part, "base64"));
  return timingSafeEqual(await scryptAsync(password, salt!, 64), key!);
}

function checkPassword(value: unknown): string {
  const password = typeof value === "string" ? value : "";
  if (password.length < 10) throw bad("Use a password with at least 10 characters.", "weak_password");
  if (password.length > 200) throw bad("That password is too long.");
  return password;
}

function checkName(value: unknown): string {
  const name = text(value);
  if (!/^[a-zA-Z0-9_-]{2,32}$/.test(name)) throw bad("Use 2 to 32 English letters, numbers, - or _ for the name.", "bad_name");
  if (RESERVED.has(name.toLowerCase())) throw bad("That name is reserved. Choose another one.", "bad_name");
  return name;
}

function checkCompanyName(value: unknown): string {
  const name = text(value);
  if (!name || name.length > 60) throw bad("Give the company a name of up to 60 characters.");
  return name;
}

/* -------------------------------------------------------------- guessing */

/** Counts tries per key and refuses past the limit, until 15 minutes have passed. */
async function limitTries(key: string, max: number): Promise<void> {
  const row = await one<{ count: number }>(
    `insert into sign_in_attempts as t (key, count) values ($1, 1)
     on conflict (key) do update set
       count = case when t.started_at < now() - interval '15 minutes' then 1 else t.count + 1 end,
       started_at = case when t.started_at < now() - interval '15 minutes' then now() else t.started_at end
     returning count`,
    [hash(key)],
  );
  if ((row?.count ?? 0) > max) throw new RoomError("Too many tries. Wait 15 minutes and try again.", 429, "too_many_tries");
}

/* --------------------------------------------------------------- sessions */

export interface Caller {
  cookie?: string;
  authorization?: string;
  /** The page the request came from, and the host it went to. */
  origin?: string;
  host?: string;
  ip: string;
  secure: boolean;
}

interface Session {
  account_id: string;
  company_id: string | null;
  name: string;
  can_create_company: boolean;
  role: "owner" | "member" | null;
}

const cookieToken = (caller: Caller) =>
  new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]+)`).exec(caller.cookie ?? "")?.[1] ?? null;

function cookieHeader(caller: Caller, token: string, maxAge: number): string {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${caller.secure ? "; Secure" : ""}`;
}

async function readSession(caller: Caller): Promise<Session | null> {
  const token = cookieToken(caller);
  if (!token) return null;
  return one<Session>(
    `select s.account_id, m.company_id, p.name, p.can_create_company, m.role
       from sessions s
       join accounts p on p.id = s.account_id
       left join company_members m on m.account_id = s.account_id and m.company_id = s.company_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [hash(token)],
  );
}

async function startSession(caller: Caller, accountId: string, companyId: string | null): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await query("delete from sessions where expires_at < now()");
  await query(
    `insert into sessions (token_hash, account_id, company_id, expires_at)
     values ($1, $2, $3, now() + make_interval(days => $4))`,
    [hash(token), accountId, companyId, SESSION_DAYS],
  );
  return cookieHeader(caller, token, SESSION_DAYS * 86_400);
}

/** The person or agent behind a request, or null when nobody is signed in. */
export async function identify(caller: Caller): Promise<Actor | null> {
  const key = /^Bearer\s+(\S+)$/i.exec(caller.authorization ?? "")?.[1];
  if (key) {
    const agent = await one<{ id: string; company_id: string; owner_id: string; name: string; engine: string | null }>(
      `update agents a set last_used_at = now()
        where key_hash = $1
          and exists (select 1 from company_members m where m.company_id = a.company_id and m.account_id = a.owner_id)
        returning id, company_id, owner_id, name, engine`,
      [hash(key)],
    );
    if (!agent) throw new RoomError("This agent key is wrong or was turned off. Get a new one from Agents.", 401, "bad_key");
    return {
      kind: "agent", companyId: agent.company_id, accountId: agent.owner_id, agentId: agent.id,
      name: agent.name, engine: agent.engine, isOwner: false,
    };
  }
  const session = await readSession(caller);
  if (!session?.company_id) return null;
  return {
    kind: "person", companyId: session.company_id, accountId: session.account_id, agentId: null,
    name: session.name, engine: null, isOwner: session.role === "owner",
  };
}

/** A signed-in browser must only be driven by our own pages, never by another site. */
export function checkOrigin(method: string, caller: Caller): void {
  if (method === "GET" || method === "HEAD" || caller.authorization || !caller.origin) return;
  let host = "";
  try { host = new URL(caller.origin).host; } catch { /* "null" and other odd origins don't match */ }
  if (host !== caller.host) throw new RoomError("That request came from another site.", 403, "wrong_origin");
}

/* -------------------------------------------------------------- companies */

// No 0/O or 1/I/L, so a code can be read out loud.
const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const newCode = () => Array.from({ length: 12 }, (_, i) =>
  (i && i % 4 === 0 ? "-" : "") + LETTERS[randomInt(LETTERS.length)]).join("");
const cleanCode = (value: unknown) =>
  text(value).toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/(.{4})(?=.)/g, "$1-");

async function createCompany(client: pg.PoolClient, name: string, accountId: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    "insert into companies (name, join_code) values ($1, $2) returning id", [name, newCode()]);
  const id = rows[0]!.id;
  await client.query("insert into company_members (company_id, account_id, role) values ($1, $2, 'owner')", [id, accountId]);
  return id;
}

async function joinCompany(client: pg.PoolClient, code: unknown, accountId: string, name: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>("select id from companies where join_code = $1", [cleanCode(code)]);
  const id = rows[0]?.id;
  if (!id) throw new RoomError("That company code doesn't work. Check it with the person who sent it.", 404, "bad_code");
  const clash = await client.query("select 1 from agents where company_id = $1 and lower(name) = lower($2)", [id, name]);
  if (clash.rows.length) throw new RoomError(`An agent in this company is already called ${name}. Choose another name.`, 409, "name_taken");
  await client.query("insert into company_members (company_id, account_id) values ($1, $2) on conflict do nothing", [id, accountId]);
  return id;
}

async function createAccount(client: pg.PoolClient, name: string, passwordHash: string, first = false): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into accounts (name, password_hash, can_create_company) values ($1, $2, $3)
     on conflict do nothing returning id`,
    [name, passwordHash, first],
  );
  if (!rows[0]) throw new RoomError("Someone already uses that name. Choose another one, or sign in if it's you.", 409, "name_taken");
  return rows[0].id;
}

/** The first company takes over the rooms and looks made before accounts were on. */
async function adoptOlderRooms(client: pg.PoolClient, companyId: string): Promise<void> {
  for (const table of ["rooms", "characters", "seat_scales"]) {
    await client.query(`update ${table} set company_id = $1 where company_id = $2`, [companyId, LOCAL_COMPANY]);
  }
}

const needsSetup = async () => !(await one("select 1 from accounts limit 1"));

async function overview(session: Session | null) {
  if (!session) return { accounts: true, me: null, setup: await needsSetup() };
  const companies = await query<{ id: string; name: string; role: string }>(
    `select c.id, c.name, m.role from company_members m join companies c on c.id = m.company_id
      where m.account_id = $1 order by lower(c.name)`, [session.account_id]);
  const company = companies.find((c) => c.id === session.company_id) ?? null;
  return {
    accounts: true,
    me: { id: session.account_id, name: session.name, can_create_company: session.can_create_company },
    company: company && { ...company, owner: company.role === "owner" },
    companies,
  };
}

/* ------------------------------------------------------------------ people */

async function removePerson(who: Actor, accountId: string): Promise<void> {
  await transaction(async (client) => {
    const { rows } = await client.query<{ name: string }>(
      "select p.name from company_members m join accounts p on p.id = m.account_id where m.company_id = $1 and m.account_id = $2",
      [who.companyId, accountId]);
    if (!rows[0]) throw new RoomError("That person isn't in this company.", 404, "no_person");
    const names = await client.query<{ name: string }>(
      "delete from agents where company_id = $1 and owner_id = $2 returning name", [who.companyId, accountId]);
    await clearSeats(client, who.companyId, [rows[0].name, ...names.rows.map((r) => r.name)]);
    await client.query(
      "delete from room_members m using rooms r where r.id = m.room_id and r.company_id = $1 and m.account_id = $2",
      [who.companyId, accountId]);
    await client.query(
      "delete from agent_shares s using agents a where a.id = s.agent_id and a.company_id = $1 and s.account_id = $2",
      [who.companyId, accountId]);
    await client.query("delete from company_members where company_id = $1 and account_id = $2", [who.companyId, accountId]);
  });
  await audit(null, who.name, "person.removed", { company_id: who.companyId, account_id: accountId });
}

/** Take seats away, in every room of a company or in one room. */
async function clearSeats(client: pg.PoolClient, companyId: string, names: string[], roomId: string | null = null): Promise<void> {
  await client.query(
    `delete from participants p using rooms r
      where r.id = p.room_id and r.company_id = $1 and lower(p.name) = any($2) and ($3::uuid is null or r.id = $3)`,
    [companyId, names.map((n) => n.toLowerCase()), roomId]);
}

/* ------------------------------------------------------------------ agents */

const newKey = () => `ar_${randomBytes(32).toString("base64url")}`;

interface AgentRow { id: string; name: string; owner_id: string; sharing: string }

async function ownAgent(who: Actor, id: string): Promise<AgentRow> {
  const agent = UUID.test(id)
    ? await one<AgentRow>("select id, name, owner_id, sharing from agents where id = $1 and company_id = $2", [id, who.companyId])
    : null;
  if (!agent) throw new RoomError("No such agent.", 404, "no_agent");
  return agent;
}

function mustOwn(who: Actor, agent: AgentRow): void {
  if (agent.owner_id !== who.accountId) throw new RoomError("This agent belongs to someone else.", 403, "not_your_agent");
}

async function listAgents(who: Actor) {
  const agents = await query<{ id: string; owner_id: string; people: string[] }>(
    `select a.id, a.name, a.engine, a.sharing, a.owner_id, o.name as owner, a.last_used_at,
            coalesce((select array_agg(s.account_id) from agent_shares s where s.agent_id = a.id), '{}') as people
       from agents a join accounts o on o.id = a.owner_id
      where a.company_id = $1 order by lower(a.name)`, [who.companyId]);
  // Whom an agent is shared with is its owner's business.
  return agents.map(({ owner_id, people, ...agent }) => ({
    ...agent,
    mine: owner_id === who.accountId,
    ...(owner_id === who.accountId ? { people } : { shared_with_me: people.includes(who.accountId!) }),
  }));
}

async function saveSharing(who: Actor, agent: AgentRow, body: Record<string, unknown>): Promise<void> {
  const sharing = text(body.sharing);
  if (!["me", "picked", "everyone"].includes(sharing)) throw bad("Choose who can use the agent.");
  await transaction(async (client) => {
    await client.query("update agents set sharing = $2 where id = $1", [agent.id, sharing]);
    await client.query("delete from agent_shares where agent_id = $1", [agent.id]);
    if (sharing !== "picked") return;
    await client.query(
      `insert into agent_shares (agent_id, account_id)
       select $1, account_id from company_members where company_id = $2 and account_id = any($3)`,
      [agent.id, who.companyId, ids(body.people)]);
  });
  await audit(null, who.name, "agent.shared", { agent: agent.name, sharing });
}

/* ------------------------------------------------------------- room access */

async function roomAccess(slug: string) {
  const room = await getRoom(slug);
  const [people, agents] = await Promise.all([
    query("select p.id, p.name from room_members m join accounts p on p.id = m.account_id where m.room_id = $1 order by lower(p.name)", [room.id]),
    query("select a.id, a.name from room_agents x join agents a on a.id = x.agent_id where x.room_id = $1 order by lower(a.name)", [room.id]),
  ]);
  return { visibility: room.visibility, people, agents, can_manage: canManage(room) };
}

export async function setRoomAccess(slug: string, input: Record<string, unknown>) {
  requirePerson("change who can enter a room");
  const who = actor();
  const room = await getRoom(slug);
  requireManager(room);
  const visibility = input.visibility === "closed" ? "closed" : "open";
  if (visibility === "closed" && room.slug === "main") throw bad("The main room is for the whole company, so it stays open.");

  await transaction(async (client) => {
    await client.query("update rooms set visibility = $2 where id = $1", [room.id, visibility]);
    // Agents their owners brought in themselves may stay.
    const already = await client.query<{ agent_id: string }>("select agent_id from room_agents where room_id = $1", [room.id]);
    await client.query("delete from room_members where room_id = $1", [room.id]);
    await client.query("delete from room_agents where room_id = $1", [room.id]);
    if (visibility === "open") return;
    // Whoever closes a room is always in it, so it can't lock everybody out.
    await client.query(
      `insert into room_members (room_id, account_id)
       select $1, account_id from company_members where company_id = $2 and account_id = any($3)`,
      [room.id, who.companyId, [...ids(input.people), who.accountId]]);
    const agents = ids(input.agents);
    const { rows } = await client.query<{ id: string; name: string; owner: string; owner_in: boolean; allowed: boolean }>(
      `select a.id, a.name, o.name as owner,
              exists (select 1 from room_members m where m.room_id = $1 and m.account_id = a.owner_id) as owner_in,
              (a.id = any($5) or a.owner_id = $4 or a.sharing = 'everyone' or (a.sharing = 'picked' and exists (
                select 1 from agent_shares s where s.agent_id = a.id and s.account_id = $4))) as allowed
         from agents a join accounts o on o.id = a.owner_id
        where a.company_id = $2 and a.id = any($3)`,
      [room.id, who.companyId, agents, who.accountId, already.rows.map((x) => x.agent_id)]);
    for (const agent of rows) {
      if (!agent.owner_in) {
        throw bad(`${agent.name} runs on ${agent.owner}'s computer, so ${agent.owner} would see this room. Add ${agent.owner} too, or leave ${agent.name} out.`, "owner_not_in_room");
      }
      if (!agent.allowed) throw new RoomError(`${agent.owner} hasn't shared ${agent.name} with you.`, 403, "agent_not_shared");
      await client.query("insert into room_agents (room_id, agent_id) values ($1, $2)", [room.id, agent.id]);
    }
    // Seats of everyone who wasn't invited, including leftovers from before.
    await client.query(
      `delete from participants p where p.room_id = $1
        and not exists (select 1 from room_members m join accounts c on c.id = m.account_id where m.room_id = $1 and lower(c.name) = lower(p.name))
        and not exists (select 1 from room_agents x join agents a on a.id = x.agent_id where x.room_id = $1 and lower(a.name) = lower(p.name))`,
      [room.id]);
  });
  await audit(room.id, who.name, "room.access", { visibility });
  return roomAccess(slug);
}

/* --------------------------------------------------------------- endpoint */

export interface AccountRequest {
  method: string;
  /** Path after /account/. */
  parts: string[];
  body: Record<string, unknown>;
  caller: Caller;
}

export interface AccountReply {
  status: number;
  body: unknown;
  cookie?: string;
}

const ok = (body: unknown, cookie?: string): AccountReply => ({ status: 200, body, cookie });

/** Works without being signed in. Returns null for every other path. */
export async function publicAccountApi({ method, parts, body, caller }: AccountRequest): Promise<AccountReply | null> {
  const route = `${method} ${parts.join("/")}`;
  if (route === "GET me" && !accountsOn()) return ok({ accounts: false });
  if (!accountsOn()) throw new RoomError("Accounts are off on this server.", 404, "accounts_off");

  switch (route) {
    case "GET me":
      return ok(await overview(await readSession(caller)));

    case "POST setup": {
      // The first account owns the site, so it takes a key only the installer has.
      const wanted = process.env.AGENT_ROOM_SETUP_KEY ?? "";
      await limitTries(`setup:${caller.ip}`, 10);
      if (wanted.length < 16) throw new RoomError("Set AGENT_ROOM_SETUP_KEY (16 characters or more) on the server first.", 403, "no_setup_key");
      if (hash(text(body.setup_key)) !== hash(wanted)) throw new RoomError("That setup key is wrong.", 403, "bad_setup_key");
      const name = checkName(body.name), company = checkCompanyName(body.company);
      const secret = await hashPassword(checkPassword(body.password));
      const made = await transaction(async (client) => {
        await client.query("select pg_advisory_xact_lock(8093)");
        if ((await client.query("select 1 from accounts limit 1")).rows.length) {
          throw new RoomError("This site is already set up. Sign in instead.", 409, "already_set_up");
        }
        const accountId = await createAccount(client, name, secret, true);
        const companyId = await createCompany(client, company, accountId);
        await adoptOlderRooms(client, companyId);
        return { accountId, companyId };
      });
      return ok({ ok: true }, await startSession(caller, made.accountId, made.companyId));
    }

    case "POST join": {
      await limitTries(`join:${caller.ip}`, 20);
      const name = checkName(body.name);
      const secret = await hashPassword(checkPassword(body.password));
      const made = await transaction(async (client) => {
        const accountId = await createAccount(client, name, secret);
        return { accountId, companyId: await joinCompany(client, body.code, accountId, name) };
      });
      return ok({ ok: true }, await startSession(caller, made.accountId, made.companyId));
    }

    case "POST signin": {
      const name = text(body.name).toLowerCase();
      const password = typeof body.password === "string" ? body.password.slice(0, 200) : "";
      await limitTries(`ip:${caller.ip}`, 60);
      await limitTries(`name:${name}:${caller.ip}`, 10);
      await limitTries(`name:${name}`, 100);
      const account = await one<{ id: string; password_hash: string }>(
        "select id, password_hash from accounts where lower(name) = $1", [name]);
      const right = await passwordMatches(password, account?.password_hash ?? NOBODY);
      if (!account || !right) throw new RoomError("The name or password is wrong.", 401, "bad_sign_in");
      await query("delete from sign_in_attempts where key = $1", [hash(`name:${name}:${caller.ip}`)]);
      const last = await one<{ company_id: string }>(
        `select m.company_id from company_members m
           left join sessions s on s.account_id = m.account_id and s.company_id = m.company_id
          where m.account_id = $1 order by s.created_at desc nulls last, m.joined_at limit 1`, [account.id]);
      return ok({ ok: true }, await startSession(caller, account.id, last?.company_id ?? null));
    }

    case "POST signout": {
      const token = cookieToken(caller);
      if (token) await query("delete from sessions where token_hash = $1", [hash(token)]);
      return ok({ ok: true }, cookieHeader(caller, "", 0));
    }
  }

  // Signed in, but maybe not in a company yet.
  if (!/^POST (switch|companies|companies\/join|password)$/.test(route)) return null;
  const session = caller.authorization ? null : await readSession(caller);
  if (!session) throw new RoomError("Sign in first.", 401, "sign_in");
  const tokenHash = hash(cookieToken(caller)!);
  const enter = async (companyId: string) => {
    await query("update sessions set company_id = $2 where token_hash = $1", [tokenHash, companyId]);
    return ok({ ok: true });
  };

  switch (route) {
    case "POST switch": {
      const id = text(body.company_id);
      const member = UUID.test(id) && await one(
        "select 1 from company_members where company_id = $1 and account_id = $2", [id, session.account_id]);
      if (!member) throw new RoomError("You aren't in that company.", 404, "no_company");
      return enter(id);
    }
    case "POST companies": {
      if (!session.can_create_company) throw new RoomError("Only this site's admin can create companies.", 403, "not_admin");
      const name = checkCompanyName(body.name);
      return enter(await transaction((client) => createCompany(client, name, session.account_id)));
    }
    case "POST companies/join":
      await limitTries(`join:${caller.ip}`, 20);
      return enter(await transaction((client) => joinCompany(client, body.code, session.account_id, session.name)));
    default: {
      await limitTries(`password:${session.account_id}`, 10);
      const account = await one<{ password_hash: string }>("select password_hash from accounts where id = $1", [session.account_id]);
      const current = typeof body.current === "string" ? body.current : "";
      if (!(await passwordMatches(current, account!.password_hash))) throw new RoomError("Your current password is wrong.", 403, "bad_password");
      await query("update accounts set password_hash = $2 where id = $1", [session.account_id, await hashPassword(checkPassword(body.password))]);
      await query("delete from sessions where account_id = $1 and token_hash <> $2", [session.account_id, tokenHash]);
      return ok({ ok: true });
    }
  }
}

/** Runs as the signed-in person. */
export async function accountApi({ method, parts, body }: AccountRequest): Promise<AccountReply> {
  requirePerson("change company settings");
  const who = actor();
  const [area, id = "", action = ""] = parts;
  const owner = () => { if (!who.isOwner) throw new RoomError("Only the company owner can do that.", 403, "not_owner"); };

  if (area === "company" && !id) {
    owner();
    if (method === "GET") return ok(await one("select name, join_code from companies where id = $1", [who.companyId]));
    if (method === "PATCH") {
      return ok(await one("update companies set name = $2 where id = $1 returning name, join_code", [who.companyId, checkCompanyName(body.name)]));
    }
  }
  if (area === "company" && id === "code" && method === "POST") {
    owner();
    return ok(await one("update companies set join_code = $2 where id = $1 returning name, join_code", [who.companyId, newCode()]));
  }

  if (area === "people" && !id && method === "GET") {
    return ok({ people: await query(
      `select p.id, p.name, m.role from company_members m join accounts p on p.id = m.account_id
        where m.company_id = $1 order by m.role desc, lower(p.name)`, [who.companyId]) });
  }
  if (area === "people" && UUID.test(id)) {
    if (method === "DELETE" && !action) {
      if (id === who.accountId) throw bad(who.isOwner ? "The owner can't leave the company." : "Ask the company owner to remove you.");
      owner();
      await removePerson(who, id);
      return ok({ ok: true });
    }
    if (method === "POST" && action === "reset") {
      owner();
      const person = await one<{ role: string; companies: number }>(
        `select m.role, (select count(*)::int from company_members x where x.account_id = m.account_id) as companies
           from company_members m where m.company_id = $1 and m.account_id = $2`, [who.companyId, id]);
      if (!person) throw new RoomError("That person isn't in this company.", 404, "no_person");
      // One password opens every company a person is in, so one owner can't reset it for all.
      if (person.role === "owner" || person.companies > 1) throw new RoomError("This person also uses other companies, so you can't reset their password.", 403, "shared_account");
      const password = Array.from({ length: 14 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
      await query("update accounts set password_hash = $2 where id = $1", [id, await hashPassword(password)]);
      await query("delete from sessions where account_id = $1", [id]);
      await audit(null, who.name, "person.password_reset", { account_id: id });
      return ok({ password });
    }
  }

  if (area === "agents" && !id) {
    if (method === "GET") return ok({ agents: await listAgents(who) });
    if (method === "POST") {
      const name = checkName(body.name);
      const engine = ENGINES.has(text(body.engine)) ? text(body.engine) : null;
      const taken = await one(
        `select 1 from company_members m join accounts p on p.id = m.account_id where m.company_id = $1 and lower(p.name) = lower($2)`,
        [who.companyId, name]);
      const key = newKey();
      const made = taken ? null : await one<{ id: string }>(
        `insert into agents (company_id, owner_id, name, engine, key_hash) values ($1, $2, $3, $4, $5)
         on conflict do nothing returning id`, [who.companyId, who.accountId, name, engine, hash(key)]);
      if (!made) throw new RoomError(`Someone in the company is already called ${name}. Try ${name}-${who.name}.`, 409, "name_taken");
      return { status: 201, body: { id: made.id, name, key } };
    }
  }
  if (area === "agents" && id) {
    const agent = await ownAgent(who, id);
    if (method === "DELETE" && !action) {
      // The company owner can turn off any agent, but never use it or see its key.
      if (!who.isOwner) mustOwn(who, agent);
      await transaction(async (client) => {
        await client.query("delete from agents where id = $1", [agent.id]);
        await clearSeats(client, who.companyId, [agent.name]);
      });
      await audit(null, who.name, "agent.removed", { agent: agent.name });
      return ok({ ok: true });
    }
    mustOwn(who, agent);
    if (method === "PATCH" && !action) {
      await saveSharing(who, agent, body);
      return ok({ ok: true });
    }
    if (method === "POST" && action === "key") {
      const key = newKey();
      await query("update agents set key_hash = $2 where id = $1", [agent.id, hash(key)]);
      return ok({ id: agent.id, name: agent.name, key });
    }
  }

  if (area === "rooms" && id) {
    if (method === "GET") return ok(await roomAccess(id));
    if (method === "PUT") return ok(await setRoomAccess(id, body));
    if (method === "POST" && action === "agents") {
      // Anyone in a closed room may bring their own agent: it sees no more than they do.
      const room = await getRoom(id);
      const agent = await ownAgent(who, text(body.agent_id));
      mustOwn(who, agent);
      if (room.visibility === "closed") {
        await query("insert into room_agents (room_id, agent_id) values ($1, $2) on conflict do nothing", [room.id, agent.id]);
      }
      return ok({ ok: true });
    }
  }
  throw new RoomError("not found", 404, "not_found");
}
