/**
 * Who is asking, and what they may touch.
 *
 * The person or agent behind a request is kept in async-local storage, and the
 * store reads it. Rooms are only ever loaded through getRoom, which applies the
 * rules here, so a new endpoint is protected without having to remember to be.
 * With accounts on, code that runs without an actor is refused, not trusted.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { one, query } from "../db.js";

export const LOCAL_COMPANY = "00000000-0000-0000-0000-000000000000";

export const accountsOn = (): boolean => process.env.AGENT_ROOM_ACCOUNTS === "on";

/** Raised for conditions the caller should see as 4xx, not a 500. */
export class RoomError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
  }
}

export interface Actor {
  kind: "local" | "person" | "agent";
  companyId: string;
  /** The person, or the person an agent belongs to. */
  accountId: string | null;
  agentId: string | null;
  /** The seat this actor speaks as. */
  name: string;
  engine: string | null;
  isOwner: boolean;
}

const LOCAL: Actor = {
  kind: "local", companyId: LOCAL_COMPANY, accountId: null, agentId: null, name: "", engine: null, isOwner: true,
};

const actors = new AsyncLocalStorage<Actor>();

export const runAs = <T>(actor: Actor, fn: () => T): T => actors.run(actor, fn);

export function actor(): Actor {
  if (!accountsOn()) return LOCAL;
  const who = actors.getStore();
  if (!who) throw new RoomError("Sign in first.", 401, "sign_in");
  return who;
}

/** With accounts on, everyone speaks as themselves, whatever name they send. */
export function seatName(requested: string): string {
  const who = actor();
  return who.kind === "local" ? requested : who.name;
}

export function requirePerson(what: string): void {
  if (actor().kind === "agent") throw new RoomError(`Only people can ${what}.`, 403, "people_only");
}

interface RoomKeys {
  id: string;
  company_id: string;
  visibility: "open" | "closed";
  created_by: string | null;
}

/**
 * SQL for "this actor may see room r". Placeholders start at $1. In a closed
 * room an agent needs its own invitation and its owner in the room too: the
 * owner's computer reads everything the agent does.
 */
export function visibleRooms(): { where: string; params: unknown[] } {
  const who = actor();
  if (who.kind === "local") return { where: "r.company_id = $1", params: [who.companyId] };
  const member = "exists (select 1 from room_members m where m.room_id = r.id and m.account_id = $2)";
  if (who.kind === "person") {
    return { where: `r.company_id = $1 and (r.visibility = 'open' or ${member})`, params: [who.companyId, who.accountId] };
  }
  return {
    where: `r.company_id = $1 and (r.visibility = 'open' or (${member}
      and exists (select 1 from room_agents a where a.room_id = r.id and a.agent_id = $3)))`,
    params: [who.companyId, who.accountId, who.agentId],
  };
}

/** Closing, deleting and deciding who gets in: whoever made the room, or the company owner. */
export function canManage(room: RoomKeys): boolean {
  const who = actor();
  return who.isOwner || (who.accountId !== null && who.accountId === room.created_by);
}

export function requireManager(room: RoomKeys): void {
  if (!canManage(room)) {
    throw new RoomError("Only the person who made this room or the company owner can do that.", 403, "not_manager");
  }
}

/* -------------------------------------------------------- sharing an agent */

/** SQL for "account $who may use agent a". */
const usable = (who: string) => `(a.owner_id = ${who} or a.sharing = 'everyone'
  or (a.sharing = 'picked' and exists (select 1 from agent_shares s where s.agent_id = a.id and s.account_id = ${who})))`;

export interface SeatInfo {
  /** The person this agent belongs to. */
  owner: string;
  sharing: "me" | "picked" | "everyone";
  usable: boolean;
}

/** What the current actor should know about each agent in the company, by lower-case name. */
export async function agentSeats(): Promise<Map<string, SeatInfo>> {
  const who = actor();
  if (who.kind === "local") return new Map();
  const rows = await query<SeatInfo & { name: string }>(
    `select lower(a.name) as name, o.name as owner, a.sharing, ${usable("$2")} as usable
       from agents a join accounts o on o.id = a.owner_id where a.company_id = $1`,
    [who.companyId, who.accountId],
  );
  return new Map(rows.map(({ name, ...info }) => [name, info]));
}

/** Names (lower case) whose messages the current agent should act on. */
export async function instructors(): Promise<Set<string>> {
  const who = actor();
  const rows = await query<{ name: string }>(
    `with allowed as (
       select m.account_id as id from company_members m, agents a
        where a.id = $1 and m.company_id = a.company_id and ${usable("m.account_id")}
     )
     select lower(p.name) as name from accounts p join allowed on allowed.id = p.id
     union
     select lower(b.name) from agents b join allowed on allowed.id = b.owner_id where b.company_id = $2`,
    [who.agentId, who.companyId],
  );
  return new Set(rows.map((r) => r.name));
}

/** A look belongs to a person or to an agent's owner. Seats nobody owns are free to edit. */
export async function requireSeatControl(name: string): Promise<void> {
  const who = actor();
  if (who.kind === "local" || name.toLowerCase() === who.name.toLowerCase()) return;
  if (who.kind === "person") {
    if (who.isOwner) return;
    const holder = await one<{ id: string }>(
      `select p.id from accounts p join company_members m on m.account_id = p.id
        where m.company_id = $1 and lower(p.name) = lower($2)
       union all
       select a.owner_id from agents a where a.company_id = $1 and lower(a.name) = lower($2)`,
      [who.companyId, name],
    );
    if (!holder || holder.id === who.accountId) return;
  }
  throw new RoomError(`Only ${name}'s owner can change how ${name} looks.`, 403, "not_your_seat");
}
