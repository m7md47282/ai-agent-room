import { one, query, transaction } from "../db.js";

export interface Room {
  id: string;
  slug: string;
  title: string;
  goal: string | null;
  status: "open" | "paused" | "closed";
  turn_ceiling: number;
  turns_used: number;
  created_at: string;
  closed_at: string | null;
}

export interface Participant {
  id: string;
  room_id: string;
  name: string;
  kind: "human_mcp" | "spawned" | "stub";
  engine: string | null;
  pool: string | null;
  role: string;
  status: string;
  joined_at: string;
  last_seen_at: string;
}

export interface Message {
  seq: string;
  author: string;
  kind: string;
  body: string;
  meta: Record<string, unknown>;
  created_at: string;
}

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

// ------------------------------------------------------------------ rooms

export async function createRoom(input: {
  slug: string;
  title: string;
  goal?: string | null;
  turnCeiling?: number;
}): Promise<Room> {
  const existing = await one<Room>("select * from rooms where slug = $1", [input.slug]);
  if (existing) {
    throw new RoomError(`room "${input.slug}" already exists`, 409, "room_exists");
  }

  const room = await one<Room>(
    `insert into rooms (slug, title, goal, turn_ceiling)
     values ($1, $2, $3, coalesce($4, 30))
     returning *`,
    [input.slug, input.title, input.goal ?? null, input.turnCeiling ?? null],
  );
  if (!room) throw new Error("failed to create room");

  await audit(room.id, "system", "room.created", { slug: room.slug });
  return room;
}

export async function getRoom(slug: string): Promise<Room> {
  const room = await one<Room>("select * from rooms where slug = $1", [slug]);
  if (!room) throw new RoomError(`no room "${slug}"`, 404, "room_not_found");
  return room;
}

export interface RoomListing extends Room {
  /** Highest message seq, so a client can tell which rooms have unread messages. */
  last_seq: number;
  last_message_at: string | null;
}

/** Every room, most recently active first. */
export function listRooms(): Promise<RoomListing[]> {
  return query<RoomListing>(
    `select r.*,
            coalesce(m.seq, 0)::int as last_seq,
            m.created_at as last_message_at
       from rooms r
       left join lateral (
         select seq, created_at from messages where room_id = r.id order by seq desc limit 1
       ) m on true
      order by coalesce(m.created_at, r.created_at) desc`,
  );
}

/** Change a room's title or goal, or reopen a closed one. */
export async function updateRoom(
  slug: string,
  input: { title?: string; goal?: string | null; reopen?: boolean },
): Promise<Room> {
  const room = await getRoom(slug);
  const title = input.title?.trim();
  if (input.title !== undefined && !title) {
    throw new RoomError("title cannot be empty", 400, "bad_title");
  }

  const updated = await one<Room>(
    `update rooms
        set title = coalesce($2, title),
            goal = case when $3::boolean then $4 else goal end,
            -- A room closed at its turn ceiling reopens paused, not past the ceiling.
            status = case
              when $5::boolean and status = 'closed'
                then case when turns_used >= turn_ceiling then 'paused' else 'open' end
              else status end,
            closed_at = case when $5::boolean then null else closed_at end
      where id = $1
      returning *`,
    [room.id, title ?? null, input.goal !== undefined, input.goal?.trim() || null, Boolean(input.reopen)],
  );
  await audit(room.id, "human", "room.updated", { ...input });
  return updated!;
}

export async function closeRoom(slug: string): Promise<Room> {
  const room = await getRoom(slug);
  const updated = await one<Room>(
    `update rooms set status = 'closed', closed_at = now() where id = $1 returning *`,
    [room.id],
  );
  await audit(room.id, "system", "room.closed", {});
  return updated!;
}

/**
 * Permanently remove a room and everything said in it. Distinct from
 * closeRoom, which only flips status and keeps the transcript readable —
 * this is the "I never want to see this again" case for the smoke-test and
 * demo rooms that pile up.
 *
 * Participants, messages, tasks and docs all cascade (see schema.sql).
 * Audit rows deliberately do not: their room_id is `on delete set null`, so
 * the trail survives the room. That means the slug has to be written into
 * the detail payload here — after the delete there is nothing left to join
 * against, and an audit entry that can't name what it refers to is useless.
 */
export async function deleteRoom(slug: string): Promise<{ slug: string }> {
  const room = await getRoom(slug);
  await audit(room.id, "system", "room.deleted", { slug: room.slug, title: room.title });
  await query("delete from rooms where id = $1", [room.id]);
  return { slug: room.slug };
}

/** Raise the ceiling on a paused room and reopen it. Chair-only in practice. */
export async function extendRoom(slug: string, additionalTurns: number): Promise<Room> {
  const room = await getRoom(slug);
  if (room.status === "closed") {
    throw new RoomError("room is closed", 409, "room_closed");
  }

  const updated = await one<Room>(
    `update rooms
        set turn_ceiling = turn_ceiling + $2,
            status = case when status = 'paused' then 'open' else status end
      where id = $1
      returning *`,
    [room.id, additionalTurns],
  );

  await audit(room.id, "chair", "room.extended", {
    additional_turns: additionalTurns,
    new_ceiling: updated!.turn_ceiling,
  });
  return updated!;
}

// ----------------------------------------------------------- participants

export async function joinRoom(
  slug: string,
  input: {
    name: string;
    kind: Participant["kind"];
    engine?: string | null;
    pool?: string | null;
    role: string;
  },
): Promise<{
  room: Room;
  participant: Participant;
  rejoined: boolean;
  rules: SharedDoc;
  globalRules: SharedDoc;
}> {
  const room = await getRoom(slug);
  if (room.status === "closed") {
    throw new RoomError("room is closed", 409, "room_closed");
  }

  const prior = await one<Participant>(
    "select * from participants where room_id = $1 and name = $2",
    [room.id, input.name],
  );

  // Re-joining is normal: an IDE session reconnects after a restart and should
  // resume its seat rather than collide with itself.
  const participant = await one<Participant>(
    `insert into participants (room_id, name, kind, engine, pool, role)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (room_id, name) do update
       set status = 'idle', last_seen_at = now(), role = excluded.role,
           -- A seat that comes back from another IDE must be charged to that
           -- IDE's pool; a client that doesn't say keeps what was known.
           engine = coalesce(excluded.engine, participants.engine),
           pool = coalesce(excluded.pool, participants.pool)
     returning *`,
    [room.id, input.name, input.kind, input.engine ?? null, input.pool ?? null, input.role],
  );

  if (!prior) {
    await postMessage(slug, {
      author: input.name,
      kind: "join",
      body: `${input.name} joined as ${input.role}.`,
      countsTowardCeiling: false,
    });
  }

  // Surfaced on join, not on every room_wait: codex's spec (seq 242) said
  // "on join/wait", but a rules doc changes rarely, so pushing its full body
  // on every poll response is needless payload for something a seat has
  // already seen. Re-fetch via room_doc_get if the rules might have changed
  // mid-session.
  const [rules, globalRules] = await Promise.all([
    getSharedDoc(slug, "rules"),
    getGlobalRulesDoc(),
  ]);

  return { room, participant: participant!, rejoined: Boolean(prior), rules, globalRules };
}

export function listParticipants(roomId: string): Promise<Participant[]> {
  return query<Participant>(
    "select * from participants where room_id = $1 order by joined_at",
    [roomId],
  );
}

export async function leaveRoom(slug: string, name: string): Promise<{ slug: string; name: string }> {
  const room = await getRoom(slug);
  const participant = await one<Participant>(
    "select * from participants where room_id = $1 and name = $2",
    [room.id, name],
  );
  if (!participant) {
    throw new RoomError(`"${name}" has not joined room "${slug}"`, 404, "not_a_participant");
  }

  await postMessage(slug, {
    author: name,
    kind: "leave",
    body: `${name} left the room.`,
    countsTowardCeiling: false,
  });
  await query("delete from participants where id = $1", [participant.id]);
  await audit(room.id, name, "room.left", { name });
  return { slug: room.slug, name };
}

export async function touchParticipant(roomId: string, name: string): Promise<void> {
  await query("update participants set last_seen_at = now() where room_id = $1 and name = $2", [
    roomId,
    name,
  ]);
}

// ------------------------------------------------------------------ tasks

export interface Task {
  id: string;
  room_id: string;
  title: string;
  body: string | null;
  status: "open" | "claimed" | "in_progress" | "review" | "done" | "abandoned";
  claimed_by: string | null;
  branch: string | null;
  pr_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskWithAssignees extends Task {
  assignees: string[]; // participant names
}

export interface CharacterProfile {
  id: string;
  name: string;
  display_name: string;
  engine: "claude-code" | "codex" | "cursor-agent" | "agy" | null;
  role: string;
  personality: string;
  avatar_url: string | null;
  assets: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface SeatCharacter {
  seat_name: string;
  character_name: string;
  updated_at: string;
}

export interface RoomItem {
  id: string;
  room_id: string;
  kind: string;
  label: string;
  asset_url: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  z: number;
  meta: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

const ACTIVE_TASK_STATUSES = ["claimed", "in_progress", "review"];

/** Resolve a seat name to its participant row, or throw 403 like other writes. */
async function requireParticipant(roomId: string, name: string, slug: string): Promise<Participant> {
  const p = await one<Participant>(
    "select * from participants where room_id = $1 and name = $2",
    [roomId, name],
  );
  if (!p) {
    throw new RoomError(`"${name}" has not joined room "${slug}"`, 403, "not_a_participant");
  }
  return p;
}

export async function listTasks(roomSlug: string): Promise<TaskWithAssignees[]> {
  const room = await getRoom(roomSlug);
  return query<TaskWithAssignees>(
    `select t.*,
            coalesce(
              array_agg(p.name order by p.name) filter (where p.name is not null),
              '{}'
            ) as assignees
       from tasks t
       left join task_assignees ta on ta.task_id = t.id
       left join participants p on p.id = ta.participant_id
      where t.room_id = $1
      group by t.id
      order by t.created_at`,
    [room.id],
  );
}

export async function createTask(
  roomSlug: string,
  authorName: string,
  input: { title: string; body?: string | null },
): Promise<Task> {
  const room = await getRoom(roomSlug);
  await requireParticipant(room.id, authorName, roomSlug);

  const task = await one<Task>(
    "insert into tasks (room_id, title, body) values ($1, $2, $3) returning *",
    [room.id, input.title, input.body ?? null],
  );
  await audit(room.id, authorName, "task.created", { task_id: task!.id, title: input.title });
  return task!;
}

/**
 * Add a seat as an assignee. Deliberately additive rather than exclusive:
 * a second agent joining an existing task is the "pair on this together"
 * case, which is exactly what puts two characters in the same room on the
 * world map. `claimed_by` records whoever claimed first, so the original
 * single-holder lease semantics still mean something.
 */
export async function claimTask(
  roomSlug: string,
  taskId: string,
  name: string,
): Promise<TaskWithAssignees> {
  const room = await getRoom(roomSlug);
  const participant = await requireParticipant(room.id, name, roomSlug);

  const task = await one<Task>("select * from tasks where id = $1 and room_id = $2", [
    taskId,
    room.id,
  ]);
  if (!task) throw new RoomError(`no task ${taskId} in "${roomSlug}"`, 404, "task_not_found");
  if (task.status === "done" || task.status === "abandoned") {
    throw new RoomError(`task is ${task.status}`, 409, "task_closed");
  }

  await query(
    `insert into task_assignees (task_id, participant_id) values ($1, $2)
     on conflict (task_id, participant_id) do nothing`,
    [taskId, participant.id],
  );
  await query(
    `update tasks
        set claimed_by = coalesce(claimed_by, $2),
            status = case when status = 'open' then 'claimed' else status end,
            updated_at = now()
      where id = $1`,
    [taskId, participant.id],
  );

  await audit(room.id, name, "task.claimed", { task_id: taskId });
  const all = await listTasks(roomSlug);
  return all.find((t) => t.id === taskId)!;
}

export async function leaveTask(
  roomSlug: string,
  taskId: string,
  name: string,
): Promise<TaskWithAssignees> {
  const room = await getRoom(roomSlug);
  const participant = await requireParticipant(room.id, name, roomSlug);

  await query("delete from task_assignees where task_id = $1 and participant_id = $2", [
    taskId,
    participant.id,
  ]);
  await audit(room.id, name, "task.left", { task_id: taskId });

  const all = await listTasks(roomSlug);
  const task = all.find((t) => t.id === taskId);
  if (!task) throw new RoomError(`no task ${taskId}`, 404, "task_not_found");
  return task;
}

export async function updateTask(
  roomSlug: string,
  taskId: string,
  name: string,
  input: { status?: Task["status"]; branch?: string; pr_url?: string },
): Promise<TaskWithAssignees> {
  const room = await getRoom(roomSlug);
  await requireParticipant(room.id, name, roomSlug);

  const updated = await one<Task>(
    `update tasks
        set status   = coalesce($3, status),
            branch   = coalesce($4, branch),
            pr_url   = coalesce($5, pr_url),
            updated_at = now()
      where id = $1 and room_id = $2
      returning *`,
    [taskId, room.id, input.status ?? null, input.branch ?? null, input.pr_url ?? null],
  );
  if (!updated) throw new RoomError(`no task ${taskId}`, 404, "task_not_found");

  await audit(room.id, name, "task.updated", { task_id: taskId, ...input });
  const all = await listTasks(roomSlug);
  return all.find((t) => t.id === taskId)!;
}

// ---------------------------------------------------------- characters

export function listCharacters(): Promise<CharacterProfile[]> {
  return query<CharacterProfile>("select * from characters order by display_name, name");
}

/** What the pages need to draw everyone: no stored pictures, only the chosen look. */
export function listCharacterLooks(): Promise<CharacterProfile[]> {
  return query<CharacterProfile>(
    `select id, name, display_name, engine, role, personality, null as avatar_url,
            case when assets ? 'look' then jsonb_build_object('look', assets->'look') else '{}'::jsonb end as assets,
            created_at, updated_at
       from characters order by display_name, name`,
  );
}

export async function upsertCharacter(input: {
  name: string;
  displayName?: string | null;
  engine?: CharacterProfile["engine"];
  role?: string | null;
  personality?: string | null;
  avatarUrl?: string | null;
  assets?: Record<string, unknown>;
}): Promise<CharacterProfile> {
  const name = input.name.trim();
  if (!name || !/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new RoomError("character name must use letters, numbers, _ or -", 400, "bad_character_name");
  }

  const character = await one<CharacterProfile>(
    `insert into characters
       (name, display_name, engine, role, personality, avatar_url, assets, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, now())
     on conflict (name) do update
       set display_name = excluded.display_name,
           engine = excluded.engine,
           role = excluded.role,
           personality = excluded.personality,
           avatar_url = excluded.avatar_url,
           assets = excluded.assets,
           updated_at = now()
     returning *`,
    [
      name,
      input.displayName?.trim() || name,
      input.engine ?? null,
      input.role ?? "",
      input.personality ?? "",
      input.avatarUrl ?? null,
      JSON.stringify(input.assets ?? {}),
    ],
  );
  if (!character) throw new Error("failed to save character");
  await audit(null, "human", "character.upserted", { name });
  return character;
}

export async function deleteCharacter(name: string): Promise<{ name: string }> {
  const deleted = await one<{ name: string }>(
    "delete from characters where name = $1 returning name",
    [name],
  );
  if (!deleted) throw new RoomError(`no character "${name}"`, 404, "character_not_found");
  await audit(null, "human", "character.deleted", { name });
  return deleted;
}

export function listSeatCharacters(): Promise<SeatCharacter[]> {
  return query<SeatCharacter>("select * from seat_characters order by seat_name");
}

export async function assignSeatCharacter(
  seatName: string,
  characterName: string,
): Promise<SeatCharacter> {
  const seat = seatName.trim();
  const character = characterName.trim();
  if (!seat || !/^[a-zA-Z0-9_-]+$/.test(seat)) {
    throw new RoomError("seat name must use letters, numbers, _ or -", 400, "bad_seat_name");
  }
  const exists = await one<CharacterProfile>("select * from characters where name = $1", [character]);
  if (!exists) throw new RoomError(`no character "${character}"`, 404, "character_not_found");

  const row = await one<SeatCharacter>(
    `insert into seat_characters (seat_name, character_name, updated_at)
     values ($1, $2, now())
     on conflict (seat_name) do update
       set character_name = excluded.character_name, updated_at = now()
     returning *`,
    [seat, character],
  );
  if (!row) throw new Error("failed to assign character");
  await audit(null, "human", "seat_character.assigned", { seat_name: seat, character_name: character });
  return row;
}

export async function clearSeatCharacter(seatName: string): Promise<{ seat_name: string }> {
  const deleted = await one<{ seat_name: string }>(
    "delete from seat_characters where seat_name = $1 returning seat_name",
    [seatName],
  );
  if (!deleted) throw new RoomError(`no character assignment for "${seatName}"`, 404, "seat_character_not_found");
  await audit(null, "human", "seat_character.cleared", { seat_name: seatName });
  return deleted;
}

// ------------------------------------------------------------ room items

export async function listRoomItems(roomSlug: string): Promise<RoomItem[]> {
  const room = await getRoom(roomSlug);
  return query<RoomItem>(
    "select * from room_items where room_id = $1 order by z, created_at",
    [room.id],
  );
}

/**
 * Items with their pictures replaced by an address the browser can cache. The
 * office asks for them every few seconds, and one photo can be megabytes.
 */
async function listLightItems(room: Room): Promise<RoomItem[]> {
  const items = await query<RoomItem & { asset_size: number | null }>(
    `select id, room_id, kind, label, x, y, w, h, rotation, z, meta, created_at, updated_at,
            case when asset_url like 'data:%' then null else asset_url end as asset_url,
            case when asset_url like 'data:%' then length(asset_url) end as asset_size
       from room_items where room_id = $1 order by z, created_at`,
    [room.id],
  );
  return items.map(({ asset_size, ...item }) =>
    asset_size ? { ...item, asset_url: `/rooms/${room.slug}/items/${item.id}/picture?v=${asset_size}` } : item,
  );
}

/** One placed picture as bytes. Only real image types: an SVG could carry script. */
export async function getItemPicture(
  roomSlug: string,
  itemId: string,
): Promise<{ type: string; bytes: Buffer }> {
  const room = await getRoom(roomSlug);
  const item = await one<{ asset_url: string | null }>(
    "select asset_url from room_items where id::text = $1 and room_id = $2",
    [itemId, room.id],
  );
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,/.exec(item?.asset_url ?? "");
  if (!item?.asset_url || !match) throw new RoomError("no such picture", 404, "picture_not_found");
  return { type: match[1]!, bytes: Buffer.from(item.asset_url.slice(match[0].length), "base64") };
}

export async function createRoomItem(
  roomSlug: string,
  input: {
    kind: string;
    label?: string | null;
    assetUrl?: string | null;
    x: number;
    y: number;
    w: number;
    h: number;
    rotation?: number;
    z?: number;
    meta?: Record<string, unknown>;
  },
): Promise<RoomItem> {
  const room = await getRoom(roomSlug);
  const item = await one<RoomItem>(
    `insert into room_items
       (room_id, kind, label, asset_url, x, y, w, h, rotation, z, meta)
     values ($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9, 0), coalesce($10, 0), $11)
     returning *`,
    [
      room.id,
      input.kind,
      input.label?.trim() || input.kind,
      input.assetUrl ?? null,
      input.x,
      input.y,
      input.w,
      input.h,
      input.rotation ?? 0,
      input.z ?? 0,
      JSON.stringify(input.meta ?? {}),
    ],
  );
  if (!item) throw new Error("failed to create room item");
  await audit(room.id, "human", "room_item.created", { id: item.id, kind: item.kind });
  return item;
}

export async function updateRoomItem(
  roomSlug: string,
  itemId: string,
  input: Partial<{
    kind: string;
    label: string;
    assetUrl: string | null;
    x: number;
    y: number;
    w: number;
    h: number;
    rotation: number;
    z: number;
    meta: Record<string, unknown>;
  }>,
): Promise<RoomItem> {
  const room = await getRoom(roomSlug);
  const item = await one<RoomItem>(
    `update room_items
        set kind = coalesce($3, kind),
            label = coalesce($4, label),
            asset_url = case when $5::boolean then $6 else asset_url end,
            x = coalesce($7, x),
            y = coalesce($8, y),
            w = coalesce($9, w),
            h = coalesce($10, h),
            rotation = coalesce($11, rotation),
            z = coalesce($12, z),
            meta = case when $13::boolean then $14 else meta end,
            updated_at = now()
      where id = $1 and room_id = $2
      returning *`,
    [
      itemId,
      room.id,
      input.kind ?? null,
      input.label ?? null,
      // Only rewrite asset_url / meta when the caller actually supplied a value.
      // `undefined` means "leave unchanged"; an explicit `null` still clears the
      // image. Testing `!== undefined` (not Object.hasOwn) matters because the
      // PATCH route always sets these keys to `undefined` when the request body
      // omits them — so a hasOwn check would wipe the image on every move/
      // resize/rotate. See the room-items PATCH handler in server.ts.
      input.assetUrl !== undefined,
      input.assetUrl ?? null,
      input.x ?? null,
      input.y ?? null,
      input.w ?? null,
      input.h ?? null,
      input.rotation ?? null,
      input.z ?? null,
      input.meta !== undefined,
      JSON.stringify(input.meta ?? {}),
    ],
  );
  if (!item) throw new RoomError(`no room item ${itemId}`, 404, "room_item_not_found");
  await audit(room.id, "human", "room_item.updated", { id: item.id });
  return item;
}

export async function deleteRoomItem(
  roomSlug: string,
  itemId: string,
): Promise<{ id: string }> {
  const room = await getRoom(roomSlug);
  const deleted = await one<{ id: string }>(
    "delete from room_items where id = $1 and room_id = $2 returning id",
    [itemId, room.id],
  );
  if (!deleted) throw new RoomError(`no room item ${itemId}`, 404, "room_item_not_found");
  await audit(room.id, "human", "room_item.deleted", { id: itemId });
  return deleted;
}

let artifactSchemaReady: Promise<void> | null = null;

export function ensureArtifactSchema(): Promise<void> {
  artifactSchemaReady ??= query(`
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

    create index if not exists room_items_room_z_idx
      on room_items (room_id, z, created_at);

    create table if not exists seat_characters (
      seat_name      text primary key,
      character_name text not null references characters(name) on delete cascade,
      updated_at     timestamptz not null default now()
    );

    -- Per-seat display scale for the office floor sprite. Independent of the
    -- assigned character, so any seat (even one on the default look) can be
    -- resized. 1 = base height.
    create table if not exists seat_scales (
      seat_name  text primary key,
      scale      double precision not null default 1 check (scale > 0),
      updated_at timestamptz not null default now()
    );
  `).then(() => undefined);
  return artifactSchemaReady;
}

export interface SeatScale { seat_name: string; scale: number; }

export function listSeatScales(): Promise<SeatScale[]> {
  return query<SeatScale>("select seat_name, scale from seat_scales order by seat_name");
}

// Upsert a seat's scale, clamped to a sane range. scale === 1 removes the row
// so the seat falls back to the base size rather than storing a redundant 1.
export async function setSeatScale(seatName: string, scale: number): Promise<SeatScale> {
  const seat = seatName.trim();
  if (!seat) throw new RoomError("seat_name is required", 400, "bad_seat");
  const clamped = Math.max(0.5, Math.min(2.5, Number(scale) || 1));
  if (Math.abs(clamped - 1) < 1e-6) {
    await query("delete from seat_scales where seat_name = $1", [seat]);
    return { seat_name: seat, scale: 1 };
  }
  const row = await one<SeatScale>(
    `insert into seat_scales (seat_name, scale, updated_at)
       values ($1, $2, now())
     on conflict (seat_name) do update set scale = excluded.scale, updated_at = now()
     returning seat_name, scale`,
    [seat, clamped],
  );
  if (!row) throw new Error("failed to set seat scale");
  return row;
}

// ------------------------------------------------------------- world view

export interface WorldRoom {
  room: Room;
  participants: Participant[];
  lastMessage: { author: string; body: string; kind: string; created_at: string } | null;
  /** Live (non-done) tasks — what actually drives where agents stand. */
  tasks: TaskWithAssignees[];
  items: RoomItem[];
}

/**
 * Everything the map view needs in one round trip: every non-closed room,
 * its live seats, and the single most recent message. A map showing N rooms
 * must not turn into N parallel per-room polls — that's the exact pattern
 * this endpoint exists to avoid.
 *
 * Closed rooms are omitted: the map is "what's happening right now", and a
 * closed room isn't happening anymore. One query per room rather than a
 * single mega-join — room counts are small (single digits in practice), and
 * this stays consistent with how the rest of the codebase queries per room.
 * Revisit if room counts ever grow into the hundreds.
 */
export async function getWorldSnapshot(): Promise<WorldRoom[]> {
  const rooms = await query<Room>(
    "select * from rooms where status != 'closed' order by created_at",
  );

  return Promise.all(
    rooms.map(async (room) => {
      const [participants, lastMessages, tasks, items] = await Promise.all([
        listParticipants(room.id),
        query<{ author: string; body: string; kind: string; created_at: string }>(
          "select author, body, kind, created_at from messages where room_id = $1 order by seq desc limit 1",
          [room.id],
        ),
        // Only live work — a done/abandoned task shouldn't keep an agent
        // pinned to a desk on the map.
        query<TaskWithAssignees>(
          `select t.*,
                  coalesce(
                    array_agg(p.name order by p.name) filter (where p.name is not null),
                    '{}'
                  ) as assignees
             from tasks t
             left join task_assignees ta on ta.task_id = t.id
             left join participants p on p.id = ta.participant_id
            where t.room_id = $1 and t.status = any($2)
            group by t.id
            order by t.created_at`,
          [room.id, ACTIVE_TASK_STATUSES],
        ),
        listLightItems(room),
      ]);
      return { room, participants, lastMessage: lastMessages[0] ?? null, tasks, items };
    }),
  );
}

// --------------------------------------------------------------- mentions

/**
 * Extract @seat mentions from a message body.
 *
 * Resolved against the room's actual seats rather than accepted as free text,
 * so "@everyone" or a typo'd name cannot silently address nobody. Matching is
 * case-insensitive; the stored value is the seat's canonical name.
 *
 * Worth being clear about what this is: a mention marks and routes a message,
 * it does not compel anyone. An MCP seat still chooses whether to act. This is
 * visibility, not enforcement.
 */
export function parseMentions(body: string, seatNames: string[]): string[] {
  // Seat names are simple identifiers; anchor on word boundaries so an email
  // address or a mid-word @ does not read as a mention.
  const found = new Set<string>();
  const byLower = new Map(seatNames.map((n) => [n.toLowerCase(), n]));

  for (const match of body.matchAll(/(?:^|[^\w@])@([a-zA-Z0-9_-]+)/g)) {
    const canonical = byLower.get((match[1] ?? "").toLowerCase());
    if (canonical) found.add(canonical);
  }
  return [...found];
}

// --------------------------------------------------------------- messages

export async function postMessage(
  slug: string,
  input: {
    author: string;
    body: string;
    kind?: Message["kind"];
    meta?: Record<string, unknown>;
    /**
     * Only agent turns burn the ceiling. The Chair is a human typing in their
     * own IDE session — throttling them defeats the point of the room.
     */
    countsTowardCeiling?: boolean;
  },
): Promise<{ seq: number; room: Room; mentions: string[] }> {
  return transaction(async (client) => {
    // Lock the room row so concurrent posts cannot race on seq or on the
    // ceiling check. Contention is per-room and rooms are small.
    const roomRes = await client.query<Room>(
      "select * from rooms where slug = $1 for update",
      [slug],
    );
    const room = roomRes.rows[0];
    if (!room) throw new RoomError(`no room "${slug}"`, 404, "room_not_found");

    if (room.status === "closed") {
      throw new RoomError("room is closed", 409, "room_closed");
    }

    const counts = input.countsTowardCeiling ?? true;

    if (counts && room.status === "paused") {
      throw new RoomError(
        `room is paused at its turn ceiling (${room.turns_used}/${room.turn_ceiling}). ` +
          `The chair can raise it with room_extend.`,
        409,
        "room_paused",
      );
    }

    const participantRes = await client.query<Participant>(
      "select * from participants where room_id = $1 and name = $2",
      [room.id, input.author],
    );
    const participant = participantRes.rows[0];
    if (!participant) {
      throw new RoomError(
        `"${input.author}" has not joined room "${slug}"`,
        403,
        "not_a_participant",
      );
    }

    const seqRes = await client.query<{ next: string }>(
      "select coalesce(max(seq), 0) + 1 as next from messages where room_id = $1",
      [room.id],
    );
    const seq = Number(seqRes.rows[0]!.next);

    // Resolve mentions against the seats actually in this room, inside the
    // same transaction, so a seat that leaves mid-post cannot be addressed.
    const seatsRes = await client.query<{ name: string }>(
      "select name from participants where room_id = $1",
      [room.id],
    );
    const mentions = parseMentions(input.body, seatsRes.rows.map((r) => r.name));

    const meta = { ...(input.meta ?? {}), ...(mentions.length ? { mentions } : {}) };

    await client.query(
      `insert into messages (room_id, seq, participant_id, author, kind, body, meta)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        room.id,
        seq,
        participant.id,
        input.author,
        input.kind ?? "say",
        input.body,
        JSON.stringify(meta),
      ],
    );

    let updated = room;
    if (counts) {
      const turnsUsed = room.turns_used + 1;
      // Pause rather than reject at the boundary, so the meeting is resumable
      // instead of lost mid-thought.
      const nextStatus = turnsUsed >= room.turn_ceiling ? "paused" : room.status;

      const updRes = await client.query<Room>(
        "update rooms set turns_used = $2, status = $3 where id = $1 returning *",
        [room.id, turnsUsed, nextStatus],
      );
      updated = updRes.rows[0]!;

      if (nextStatus === "paused" && room.status !== "paused") {
        const pauseSeq = seq + 1;
        await client.query(
          `insert into messages (room_id, seq, author, kind, body)
           values ($1, $2, 'system', 'system', $3)`,
          [
            room.id,
            pauseSeq,
            `Room paused: turn ceiling ${room.turn_ceiling} reached. ` +
              `Chair can resume with room_extend.`,
          ],
        );
      }
    }

    await client.query(
      "update participants set last_seen_at = now(), status = 'idle' where id = $1",
      [participant.id],
    );

    return { seq, room: updated, mentions };
  });
}

/**
 * Messages after `afterSeq`, oldest first.
 *
 * `limit` truncates from the OLDEST end, which is correct for incremental
 * polling (`after=cursor`) but wrong for an initial load: a room with more
 * than `limit` messages would return only its earliest ones and silently hide
 * everything recent. Pass `tail: true` for "the most recent N", which is what
 * opening a transcript actually wants.
 */
export async function getMessages(
  roomId: string,
  afterSeq: number,
  limit = 200,
  tail = false,
): Promise<Message[]> {
  if (tail) {
    // Take the newest N, then flip back to chronological order for rendering.
    const rows = await query<Message>(
      `select seq, author, kind, body, meta, created_at
         from messages
        where room_id = $1 and seq > $2
        order by seq desc
        limit $3`,
      [roomId, afterSeq, limit],
    );
    return rows.reverse();
  }

  return query<Message>(
    `select seq, author, kind, body, meta, created_at
       from messages
      where room_id = $1 and seq > $2
      order by seq
      limit $3`,
    [roomId, afterSeq, limit],
  );
}

/**
 * The cursor to hand back with a page of messages: the last one actually in the
 * page. Never the room's newest seq — a message that lands between the read and
 * that lookup, or that falls past the page limit, would be skipped for good.
 */
export function pageCursor(messages: Message[], after: number, latest: number): number {
  const last = messages.at(-1);
  return last ? Number(last.seq) : Math.min(after, latest);
}

export async function latestSeq(roomId: string): Promise<number> {
  const row = await one<{ seq: string | null }>(
    "select max(seq) as seq from messages where room_id = $1",
    [roomId],
  );
  return Number(row?.seq ?? 0);
}

// ------------------------------------------------------------ system/audit

export async function audit(
  roomId: string | null,
  actor: string,
  action: string,
  detail: Record<string, unknown>,
): Promise<void> {
  await query("insert into audit (room_id, actor, action, detail) values ($1, $2, $3, $4)", [
    roomId,
    actor,
    action,
    JSON.stringify(detail),
  ]);
}

export interface BillingPreflight {
  status: "unverified" | "passed" | "failed";
  confirmed_at?: string;
  note?: string;
}

export async function getBillingPreflight(): Promise<BillingPreflight> {
  const row = await one<{ value: BillingPreflight }>(
    "select value from system_state where key = 'billing_preflight'",
  );
  return row?.value ?? { status: "unverified" };
}

export async function setBillingPreflight(
  status: BillingPreflight["status"],
  note?: string,
): Promise<BillingPreflight> {
  const value: BillingPreflight = {
    status,
    confirmed_at: new Date().toISOString(),
    ...(note ? { note } : {}),
  };

  await query(
    `insert into system_state (key, value, updated_at)
     values ('billing_preflight', $1, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [JSON.stringify(value)],
  );

  await audit(null, "human", "billing.preflight", value as unknown as Record<string, unknown>);
  return value;
}

// ------------------------------------------------------------ shared docs

export interface SharedDoc {
  id: string;
  room_id: string;
  slug: string;
  title: string;
  body: string;
  version: number;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

const DEFAULT_DOCS: Record<string, { title: string; body: string }> = {
  main: {
    title: "Shared notes",
    body: "# Shared Notes\n\n## Decisions\n\n## Task List\n\n## Open Questions\n",
  },
  // Distinct from the notes doc: house rules for the room, meant to be read
  // once on join rather than edited turn-by-turn. Same storage/versioning as
  // any other shared_docs row — codex's spec (seq 242) was "an Instructions
  // doc, separate from notes, versioned like shared docs", not a new table.
  rules: {
    title: "Room rules",
    body: "# Room Rules\n\n(No rules set yet. The chair can edit this doc to add them.)\n",
  },
  "global-rules": {
    title: "Global rules",
    body: "# Global Rules\n\n(These apply across rooms. Add durable operating rules here.)\n",
  },
};

function defaultDoc(docSlug: string): { title: string; body: string } {
  return DEFAULT_DOCS[docSlug] ?? { title: docSlug, body: "" };
}

/** Fetch a room's shared doc, creating it with seed content on first read. */
export async function getSharedDoc(roomSlug: string, docSlug = "main"): Promise<SharedDoc> {
  const room = await getRoom(roomSlug);

  return transaction(async (client) => {
    const existing = await client.query<SharedDoc>(
      "select * from shared_docs where room_id = $1 and slug = $2",
      [room.id, docSlug],
    );
    if (existing.rows[0]) return existing.rows[0];

    const seed = defaultDoc(docSlug);
    const created = await client.query<SharedDoc>(
      `insert into shared_docs (room_id, slug, title, body) values ($1, $2, $3, $4)
       on conflict (room_id, slug) do update set slug = excluded.slug
       returning *`,
      [room.id, docSlug, seed.title, seed.body],
    );
    return created.rows[0]!;
  });
}

export async function getGlobalRulesDoc(): Promise<SharedDoc> {
  try {
    return await getSharedDoc("main", "global-rules");
  } catch (err) {
    if (!(err instanceof RoomError) || err.code !== "room_not_found") throw err;
    try {
      await createRoom({
        slug: "main",
        title: "Main room",
        goal: "Open floor. State a goal when you join.",
      });
    } catch (createErr) {
      if (!(createErr instanceof RoomError) || createErr.code !== "room_exists") throw createErr;
    }
    return getSharedDoc("main", "global-rules");
  }
}

/**
 * Replace a doc's body under optimistic concurrency.
 *
 * `expectedVersion`, when given, must match the current version or the write
 * is rejected with 409 — this is what stops two seats editing at once from
 * silently clobbering each other, which was the exact concern codex raised
 * (seq 88) about shared state needing to be "auditable rather than silently
 * overwritten".
 */
export async function updateSharedDoc(
  roomSlug: string,
  docSlug: string,
  authorName: string,
  input: { body: string; expectedVersion?: number },
): Promise<SharedDoc> {
  return transaction(async (client) => {
    const roomRes = await client.query<Room>("select * from rooms where slug = $1", [roomSlug]);
    const room = roomRes.rows[0];
    if (!room) throw new RoomError(`no room "${roomSlug}"`, 404, "room_not_found");

    const participantRes = await client.query<Participant>(
      "select * from participants where room_id = $1 and name = $2",
      [room.id, authorName],
    );
    const participant = participantRes.rows[0];
    if (!participant) {
      throw new RoomError(`"${authorName}" has not joined room "${roomSlug}"`, 403, "not_a_participant");
    }

    const docRes = await client.query<SharedDoc>(
      "select * from shared_docs where room_id = $1 and slug = $2 for update",
      [room.id, docSlug],
    );
    let doc = docRes.rows[0];
    if (!doc) {
      const seed = defaultDoc(docSlug);
      const created = await client.query<SharedDoc>(
        "insert into shared_docs (room_id, slug, title, body) values ($1, $2, $3, $4) returning *",
        [room.id, docSlug, seed.title, seed.body],
      );
      doc = created.rows[0]!;
    }

    if (input.expectedVersion !== undefined && input.expectedVersion !== doc.version) {
      throw new RoomError(
        `doc "${docSlug}" is at version ${doc.version}, not ${input.expectedVersion}. ` +
          `Fetch the latest and re-apply your change.`,
        409,
        "doc_version_conflict",
      );
    }

    const updated = await client.query<SharedDoc>(
      `update shared_docs
          set body = $3, version = version + 1, updated_by = $4, updated_at = now()
        where id = $1 and room_id = $2
        returning *`,
      [doc.id, room.id, input.body, participant.id],
    );

    await client.query(
      "insert into audit (room_id, actor, action, detail) values ($1, $2, 'shared_doc.updated', $3)",
      [room.id, authorName, JSON.stringify({ slug: docSlug, version: updated.rows[0]!.version })],
    );

    return updated.rows[0]!;
  });
}

// ----------------------------------------------------------------- pools

export type PoolName = "claude_pro" | "chatgpt_plus" | "cursor_pro" | "google";

export interface Pool {
  name: string;
  display_name: string;
  enabled: boolean;
  hard_stop_turns: number | null;
  turns_used: number;
  window_started_at: string;
  window_hours: number;
}

/**
 * Whether a pool has room for another turn.
 *
 * Windows roll: once `window_hours` have elapsed the counter resets, matching
 * how subscription rate limits actually behave. A pool with a hard stop is one
 * that bills past its included usage, so exhaustion is a stop rather than a
 * warning.
 */
export async function poolHeadroom(
  name: PoolName,
): Promise<{ ok: boolean; reason: string; used: number; cap: number | null }> {
  const pool = await one<Pool>("select * from pools where name = $1", [name]);
  if (!pool) return { ok: true, reason: "pool not tracked", used: 0, cap: null };

  if (!pool.enabled) {
    return { ok: false, reason: `pool ${name} is disabled`, used: pool.turns_used, cap: pool.hard_stop_turns };
  }

  const windowAge = Date.now() - new Date(pool.window_started_at).getTime();
  if (windowAge > pool.window_hours * 3_600_000) {
    await query(
      "update pools set turns_used = 0, window_started_at = now() where name = $1",
      [name],
    );
    return { ok: true, reason: "window rolled", used: 0, cap: pool.hard_stop_turns };
  }

  if (pool.hard_stop_turns !== null && pool.turns_used >= pool.hard_stop_turns) {
    const mins = Math.ceil((pool.window_hours * 3_600_000 - windowAge) / 60_000);
    return {
      ok: false,
      reason:
        `hard stop reached (${pool.turns_used}/${pool.hard_stop_turns} turns this window). ` +
        `Past this point ${name} bills real money. Window resets in ~${mins}m.`,
      used: pool.turns_used,
      cap: pool.hard_stop_turns,
    };
  }

  return { ok: true, reason: "ok", used: pool.turns_used, cap: pool.hard_stop_turns };
}

/** Record one engine turn against a pool. */
export async function chargePool(
  name: PoolName,
  engine: string,
  roomSlug: string,
  note: string,
): Promise<void> {
  await query("update pools set turns_used = turns_used + 1 where name = $1", [name]);

  const room = await one<{ id: string }>("select id from rooms where slug = $1", [roomSlug]);
  await query(
    "insert into budget_ledger (room_id, pool, engine, kind, units, note) values ($1, $2, $3, 'turn', 1, $4)",
    [room?.id ?? null, name, engine, note],
  );
}

/**
 * Gate for phase 2. No engine subprocess may start until a human has confirmed
 * where a test call actually landed.
 */
export async function assertSpawnAllowed(): Promise<void> {
  const preflight = await getBillingPreflight();
  if (preflight.status !== "passed") {
    throw new RoomError(
      `billing preflight is "${preflight.status}" — refusing to spawn any engine. ` +
        `Run: npm run preflight`,
      412,
      "preflight_not_passed",
    );
  }
}
