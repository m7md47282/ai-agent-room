import {
  claimTask,
  assignSeatCharacter,
  clearSeatCharacter,
  closeRoom,
  createRoomItem,
  createRoom,
  createTask,
  deleteCharacter,
  deleteRoomItem,
  deleteRoom,
  extendRoom,
  ensureArtifactSchema,
  getBillingPreflight,
  getMessages,
  getRoom,
  getSharedDoc,
  getWorldSnapshot,
  joinRoom,
  latestSeq,
  pageCursor,
  updateRoom,
  leaveRoom,
  leaveTask,
  listCharacters,
  listCharacterLooks,
  getItemPicture,
  listSeatScales,
  setSeatScale,
  listParticipants,
  listRoomItems,
  listRooms,
  listSeatCharacters,
  listTasks,
  postMessage,
  RoomError,
  setBillingPreflight,
  touchParticipant,
  updateRoomItem,
  updateSharedDoc,
  updateTask,
  upsertCharacter,
} from "../src/orchestrator/store.js";
import { inspectEnv } from "../src/guards.js";
import { waitForMessage, waiterCount } from "../src/orchestrator/waiters.js";

function num(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function pathParts(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.join("/") : String(value ?? "");
  return raw.split("/").filter(Boolean);
}

async function json(req: any): Promise<any> {
  if (!req.body) return {};
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  return req.body;
}

function send(res: any, status: number, body: unknown) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.setHeader("Surrogate-Control", "no-store");
  res.status(status).json(body);
}

async function roomStatus(slug: string) {
  const room = await getRoom(slug);
  const [participants, seq] = await Promise.all([
    listParticipants(room.id),
    latestSeq(room.id),
  ]);

  return {
    room: {
      slug: room.slug,
      title: room.title,
      goal: room.goal,
      status: room.status,
      turns_used: room.turns_used,
      turn_ceiling: room.turn_ceiling,
      turns_remaining: Math.max(0, room.turn_ceiling - room.turns_used),
    },
    latest_seq: seq,
    now: new Date().toISOString(),
    participants: participants.map((p) => ({
      name: p.name,
      role: p.role,
      kind: p.kind,
      engine: p.engine,
      pool: p.pool,
      status: p.status,
      last_seen_at: p.last_seen_at,
    })),
  };
}

export default async function handler(req: any, res: any) {
  const parts = pathParts(req.query.path);

  try {
    await ensureArtifactSchema();

    if (req.method === "GET" && parts[0] === "health" && parts.length === 1) {
      return send(res, 200, {
        ok: true,
        waiters: waiterCount(),
        billing: await getBillingPreflight(),
      });
    }

    if (parts[0] === "system" && parts[1] === "billing") {
      if (req.method === "GET" && parts.length === 2) {
        return send(res, 200, { preflight: await getBillingPreflight(), env: inspectEnv() });
      }
      if (req.method === "POST" && parts[2] === "confirm") {
        const body = await json(req);
        if (body.status !== "passed" && body.status !== "failed") {
          return send(res, 400, { error: "status must be 'passed' or 'failed'" });
        }
        return send(res, 200, {
          preflight: await setBillingPreflight(body.status, body.note),
        });
      }
    }

    if (req.method === "GET" && parts[0] === "world" && parts[1] === "snapshot") {
      const [rooms, characters, seat_characters, seat_scales] = await Promise.all([
        getWorldSnapshot(),
        listCharacterLooks(),
        listSeatCharacters(),
        listSeatScales(),
      ]);
      return send(res, 200, { now: new Date().toISOString(), rooms, characters, seat_characters, seat_scales });
    }

    if (parts[0] === "characters" && parts.length === 1) {
      if (req.method === "GET") {
        return send(res, 200, { characters: await (req.query?.looks ? listCharacterLooks() : listCharacters()) });
      }
      if (req.method === "POST") {
        const body = await json(req);
        if (!body.name) return send(res, 400, { error: "name is required" });
        return send(res, 200, {
          character: await upsertCharacter({
            name: String(body.name),
            displayName: body.display_name ?? body.displayName,
            engine: body.engine ?? null,
            role: body.role ?? "",
            personality: body.personality ?? "",
            avatarUrl: body.avatar_url ?? body.avatarUrl ?? null,
            assets: body.assets ?? {},
          }),
        });
      }
    }

    if (parts[0] === "characters" && parts[1] && parts.length === 2 && req.method === "DELETE") {
      return send(res, 200, { deleted: await deleteCharacter(parts[1]) });
    }

    if (parts[0] === "seat-characters" && parts.length === 1) {
      if (req.method === "GET") return send(res, 200, { seat_characters: await listSeatCharacters() });
      if (req.method === "POST") {
        const body = await json(req);
        if (!body.seat_name || !body.character_name) {
          return send(res, 400, { error: "seat_name and character_name are required" });
        }
        return send(res, 200, {
          assignment: await assignSeatCharacter(String(body.seat_name), String(body.character_name)),
        });
      }
    }

    if (parts[0] === "seat-characters" && parts[1] && parts.length === 2 && req.method === "DELETE") {
      return send(res, 200, { deleted: await clearSeatCharacter(parts[1]) });
    }

    if (parts[0] === "seat-scales" && parts.length === 1) {
      if (req.method === "GET") return send(res, 200, { seat_scales: await listSeatScales() });
      if (req.method === "POST") {
        const body = await json(req);
        if (!body.seat_name || typeof body.scale !== "number") {
          return send(res, 400, { error: "seat_name and numeric scale are required" });
        }
        return send(res, 200, { seat_scale: await setSeatScale(String(body.seat_name), Number(body.scale)) });
      }
    }

    if (parts[0] === "rooms" && parts.length === 1) {
      if (req.method === "GET") return send(res, 200, { rooms: await listRooms() });
      if (req.method === "POST") {
        const body = await json(req);
        if (!body.slug || !body.title) {
          return send(res, 400, { error: "slug and title are required" });
        }
        return send(res, 201, {
          room: await createRoom({
            slug: body.slug,
            title: body.title,
            goal: body.goal ?? null,
            turnCeiling: body.turn_ceiling,
          }),
        });
      }
    }

    const slug = parts[1];
    if (parts[0] === "rooms" && slug && parts.length === 2) {
      if (req.method === "GET") {
        const room = await getRoom(slug);
        return send(res, 200, { room, participants: await listParticipants(room.id) });
      }
      if (req.method === "PATCH") {
        const body = await json(req);
        return send(res, 200, {
          room: await updateRoom(slug, { title: body.title, goal: body.goal, reopen: body.reopen }),
        });
      }
      if (req.method === "DELETE") {
        if (slug === "main") return send(res, 400, { error: "the main room cannot be deleted" });
        return send(res, 200, { deleted: await deleteRoom(slug) });
      }
    }

    if (parts[0] === "rooms" && slug && parts[2] === "status" && req.method === "GET") {
      return send(res, 200, await roomStatus(slug));
    }

    if (parts[0] === "rooms" && slug && parts[2] === "join" && req.method === "POST") {
      const body = await json(req);
      if (!body.name) return send(res, 400, { error: "name is required" });
      const result = await joinRoom(slug, {
        name: body.name,
        kind: body.kind ?? "human_mcp",
        engine: body.engine ?? null,
        pool: body.pool ?? null,
        role: body.role ?? "participant",
      });
      return send(res, 200, {
        room: result.room,
        participant: result.participant,
        rejoined: result.rejoined,
        latest_seq: await latestSeq(result.room.id),
        rules: { body: result.rules.body, version: result.rules.version },
        global_rules: { body: result.globalRules.body, version: result.globalRules.version },
      });
    }

    if (parts[0] === "rooms" && slug && parts[2] === "participants" && parts[3] && req.method === "DELETE") {
      return send(res, 200, { left: await leaveRoom(slug, parts[3]) });
    }

    if (parts[0] === "rooms" && slug && parts[2] === "say" && req.method === "POST") {
      const body = await json(req);
      if (!body.author || !body.body) return send(res, 400, { error: "author and body are required" });
      const result = await postMessage(slug, {
        author: body.author,
        body: body.body,
        kind: body.kind ?? "say",
        countsTowardCeiling: body.counts_toward_ceiling,
      });
      return send(res, 200, {
        seq: result.seq,
        room_status: result.room.status,
        turns_used: result.room.turns_used,
        turn_ceiling: result.room.turn_ceiling,
        mentions: result.mentions,
      });
    }

    if (parts[0] === "rooms" && slug && parts[2] === "messages" && req.method === "GET") {
      const room = await getRoom(slug);
      const after = num(req.query.after, 0);
      const messages = await getMessages(
        room.id,
        after,
        num(req.query.limit, 200),
        req.query.tail === "1" || req.query.tail === "true",
      );
      return send(res, 200, {
        messages,
        latest_seq: pageCursor(messages, after, await latestSeq(room.id)),
      });
    }

    if (parts[0] === "rooms" && slug && parts[2] === "wait" && req.method === "GET") {
      const room = await getRoom(slug);
      const after = num(req.query.after, 0);
      const timeoutSec = Math.min(Math.max(num(req.query.timeout, 25), 1), 25);
      if (req.query.agent) await touchParticipant(room.id, String(req.query.agent));

      let messages = await getMessages(room.id, after);
      if (messages.length === 0) {
        await waitForMessage(room.id, after, timeoutSec * 1000);
        messages = await getMessages(room.id, after);
      }

      const fresh = await getRoom(slug);
      const me = req.query.agent ? String(req.query.agent) : null;
      const mentioningMe = me
        ? messages.filter((m) => Array.isArray((m.meta as any).mentions) && (m.meta as any).mentions.includes(me))
        : [];

      return send(res, 200, {
        messages,
        latest_seq: pageCursor(messages, after, await latestSeq(room.id)),
        timed_out: messages.length === 0,
        room_status: fresh.status,
        turns_remaining: Math.max(0, fresh.turn_ceiling - fresh.turns_used),
        mentioned: mentioningMe.length > 0,
        mentioned_in: mentioningMe.map((m) => Number(m.seq)),
      });
    }

    if (parts[0] === "rooms" && slug && parts[2] === "extend" && req.method === "POST") {
      const body = await json(req);
      return send(res, 200, { room: await extendRoom(slug, num(body.additional_turns, 20)) });
    }

    if (parts[0] === "rooms" && slug && parts[2] === "close" && req.method === "POST") {
      return send(res, 200, { room: await closeRoom(slug) });
    }

    if (parts[0] === "rooms" && slug && parts[2] === "items") {
      const itemId = parts[3];
      if (itemId && parts[4] === "picture" && req.method === "GET") {
        const { type, bytes } = await getItemPicture(slug, itemId);
        res.setHeader("Content-Type", type);
        res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.status(200).send(bytes);
      }
      if (!itemId && req.method === "GET") {
        return send(res, 200, { items: await listRoomItems(slug) });
      }
      if (!itemId && req.method === "POST") {
        const body = await json(req);
        if (!body.kind) return send(res, 400, { error: "kind is required" });
        return send(res, 201, {
          item: await createRoomItem(slug, {
            kind: String(body.kind),
            label: body.label ?? body.kind,
            assetUrl: body.asset_url ?? body.assetUrl ?? null,
            x: num(body.x, 80),
            y: num(body.y, 80),
            w: num(body.w ?? body.width, 64),
            h: num(body.h ?? body.height, 64),
            rotation: num(body.rotation, 0),
            z: num(body.z, 0),
            meta: body.meta ?? {},
          }),
        });
      }
      if (itemId && req.method === "PATCH") {
        const body = await json(req);
        return send(res, 200, {
          item: await updateRoomItem(slug, itemId, {
            kind: body.kind,
            label: body.label,
            assetUrl:
              Object.hasOwn(body, "asset_url") || Object.hasOwn(body, "assetUrl")
                ? body.asset_url ?? body.assetUrl ?? null
                : undefined,
            x: Object.hasOwn(body, "x") ? num(body.x, 0) : undefined,
            y: Object.hasOwn(body, "y") ? num(body.y, 0) : undefined,
            w: Object.hasOwn(body, "w") || Object.hasOwn(body, "width") ? num(body.w ?? body.width, 64) : undefined,
            h: Object.hasOwn(body, "h") || Object.hasOwn(body, "height") ? num(body.h ?? body.height, 64) : undefined,
            rotation: Object.hasOwn(body, "rotation") ? num(body.rotation, 0) : undefined,
            z: Object.hasOwn(body, "z") ? num(body.z, 0) : undefined,
            meta: Object.hasOwn(body, "meta") ? body.meta ?? {} : undefined,
          }),
        });
      }
      if (itemId && req.method === "DELETE") {
        return send(res, 200, { deleted: await deleteRoomItem(slug, itemId) });
      }
    }

    if (parts[0] === "rooms" && slug && parts[2] === "tasks") {
      const taskId = parts[3];
      if (!taskId && req.method === "GET") return send(res, 200, { tasks: await listTasks(slug) });
      if (!taskId && req.method === "POST") {
        const body = await json(req);
        if (!body.author || !body.title) return send(res, 400, { error: "author and title are required" });
        return send(res, 201, { task: await createTask(slug, body.author, { title: body.title, body: body.body ?? null }) });
      }
      if (taskId && parts[4] === "claim" && req.method === "POST") {
        const body = await json(req);
        if (!body.name) return send(res, 400, { error: "name is required" });
        return send(res, 200, { task: await claimTask(slug, taskId, body.name) });
      }
      if (taskId && parts[4] === "leave" && req.method === "POST") {
        const body = await json(req);
        if (!body.name) return send(res, 400, { error: "name is required" });
        return send(res, 200, { task: await leaveTask(slug, taskId, body.name) });
      }
      if (taskId && req.method === "PATCH") {
        const body = await json(req);
        if (!body.name) return send(res, 400, { error: "name is required" });
        return send(res, 200, {
          task: await updateTask(slug, taskId, body.name, {
            status: body.status,
            branch: body.branch,
            pr_url: body.pr_url,
          }),
        });
      }
    }

    if (parts[0] === "rooms" && slug && parts[2] === "docs" && parts[3]) {
      if (req.method === "GET") return send(res, 200, { doc: await getSharedDoc(slug, parts[3]) });
      if (req.method === "PUT") {
        const body = await json(req);
        if (!body.author || body.body === undefined) {
          return send(res, 400, { error: "author and body are required" });
        }
        return send(res, 200, {
          doc: await updateSharedDoc(slug, parts[3], body.author, {
            body: body.body,
            expectedVersion: body.expected_version,
          }),
        });
      }
    }

    return send(res, 404, { error: "not found" });
  } catch (err) {
    if (err instanceof RoomError) {
      return send(res, err.statusCode, { error: err.message, code: err.code });
    }
    return send(res, 500, { error: err instanceof Error ? err.message : String(err), code: "internal_error" });
  }
}
