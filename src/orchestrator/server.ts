/**
 * Orchestrator HTTP API.
 *
 * Owns the database and every rule about who may speak and when. The MCP
 * server is a thin client over this, so the rules live in exactly one place
 * and a misbehaving participant cannot route around them.
 */

import Fastify from "fastify";
import { readFileSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { config } from "../config.js";
import { closePool } from "../db.js";
import { assertNoMeteredBilling, checkCodexAuth, inspectEnv } from "../guards.js";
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
  ensureArtifactSchema,
  extendRoom,
  leaveTask,
  listCharacters,
  listCharacterLooks,
  getItemPicture,
  listRoomItems,
  listTasks,
  listSeatCharacters,
  listSeatScales,
  pageCursor,
  updateRoom,
  setSeatScale,
  updateTask,
  getBillingPreflight,
  getMessages,
  getRoom,
  getSharedDoc,
  getWorldSnapshot,
  joinRoom,
  leaveRoom,
  latestSeq,
  listParticipants,
  listRooms,
  postMessage,
  RoomError,
  setBillingPreflight,
  touchParticipant,
  updateRoomItem,
  updateSharedDoc,
  upsertCharacter,
} from "./store.js";
import { ensureListening, stopListening, waitForMessage, waiterCount } from "./waiters.js";

// Before anything else. If the environment can bill us, we do not start.
assertNoMeteredBilling();

// Character/room-item uploads embed images as base64 data URLs, so the default
// 1 MB body limit is far too small — a single photo blows past it. Allow 25 MB.
const app = Fastify({
  logger: { level: process.env.LOG_LEVEL ?? "info" },
  bodyLimit: 25 * 1024 * 1024,
});

// Several endpoints (close, extend) take no body. Fastify's default JSON parser
// rejects an empty body when content-type is application/json, which clients
// that always set that header — including our own MCP server — will hit.
// Treat an empty body as {}.
app.addContentTypeParser(
  "application/json",
  { parseAs: "string" },
  (_req, body: string | Buffer, done) => {
    const text = typeof body === "string" ? body : body.toString("utf8");
    if (text.trim() === "") return done(null, {});
    try {
      done(null, JSON.parse(text));
    } catch (err) {
      done(err as Error, undefined);
    }
  },
);

app.setErrorHandler((err, _req, reply) => {
  if (err instanceof RoomError) {
    return reply.code(err.statusCode).send({ error: err.message, code: err.code });
  }
  app.log.error(err);
  const message = err instanceof Error ? err.message : String(err);
  return reply.code(500).send({ error: message, code: "internal_error" });
});

function num(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

app.addHook("preHandler", async () => {
  await ensureArtifactSchema();
});

// -------------------------------------------------------------------- ui

// Single static page, read per request so edits show up without a restart.
// Served from the orchestrator rather than a separate port so the browser
// shares an origin with the API and needs no CORS.
app.get("/", async (_req, reply) => {
  const html = readFileSync(join(config.projectRoot, "public", "index.html"), "utf8");
  return reply.type("text/html; charset=utf-8").send(html);
});

app.get("/world", async (_req, reply) => {
  const html = readFileSync(join(config.projectRoot, "public", "world.html"), "utf8");
  return reply.type("text/html; charset=utf-8").send(html);
});

/**
 * Static sprite assets for the world view.
 *
 * Filename is matched against a strict pattern rather than joined straight
 * onto the path — otherwise "../../.env" walks straight out of the assets
 * directory. No slashes, no dots beyond the extension.
 */
const ASSET_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

app.get<{ Params: { "*": string } }>("/assets/*", async (req, reply) => {
  const name = req.params["*"];
  if (!/^[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(name)) {
    return reply.code(404).send({ error: "not found" });
  }

  const ext = name.split(".").pop()!.toLowerCase();
  try {
    const buf = readFileSync(join(config.projectRoot, "public", "assets", name));
    return reply
      .type(ASSET_TYPES[ext] ?? "application/octet-stream")
      // Sprites change rarely and are fetched on every world-view load.
      .header("cache-control", "public, max-age=3600")
      .send(buf);
  } catch {
    return reply.code(404).send({ error: "not found" });
  }
});

/** Page scripts, styles and 3D characters, from public/ui. Same strict-name rule as /assets. */
const UI_TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  glb: "model/gltf-binary",
  png: "image/png",
  webp: "image/webp",
};

app.get<{ Params: { "*": string } }>("/ui/*", async (req, reply) => {
  const name = req.params["*"];
  const ext = /^(?:(?:vendor|people|office)\/)?[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(js|css|glb|png|webp)$/.exec(name)?.[1];
  if (!ext) return reply.code(404).send({ error: "not found" });
  try {
    const buf = readFileSync(join(config.projectRoot, "public", "ui", name));
    return reply.type(UI_TYPES[ext]!).header("cache-control", "no-cache").send(buf);
  } catch {
    return reply.code(404).send({ error: "not found" });
  }
});

/**
 * Locally-generated media served inline into chat.
 *
 * A message can carry `http://<orchestrator>/media/<path>` and the browser
 * renders it as an image or video. Two guards keep this from becoming an
 * arbitrary-file read:
 *   1. Only known image/video extensions are served.
 *   2. The requested path is resolved and must stay inside config.mediaRoot —
 *      so "../../.env" or an absolute path resolves outside and 404s.
 */
const MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  bmp: "image/bmp",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
  ogv: "video/ogg",
};

app.get<{ Params: { "*": string } }>("/media/*", async (req, reply) => {
  let rel: string;
  try {
    rel = decodeURIComponent(req.params["*"]);
  } catch {
    return reply.code(400).send({ error: "bad path" });
  }

  const ext = rel.split(".").pop()?.toLowerCase() ?? "";
  const type = MEDIA_TYPES[ext];
  if (!type || isAbsolute(rel) || rel.includes("\0")) {
    return reply.code(404).send({ error: "not found" });
  }

  // Resolve against the media root and confirm we did not escape it. relative()
  // starting with ".." (or an absolute path) means the target is outside.
  const root = resolve(config.mediaRoot);
  const full = resolve(root, rel);
  const inside = full === root ? false : !relative(root, full).startsWith("..");
  if (!inside) {
    return reply.code(404).send({ error: "not found" });
  }

  try {
    const buf = readFileSync(full);
    return reply
      .type(type)
      .header("cache-control", "public, max-age=300")
      .send(buf);
  } catch {
    return reply.code(404).send({ error: "not found" });
  }
});

// ----------------------------------------------------------------- system

app.get("/health", async () => ({
  ok: true,
  waiters: waiterCount(),
  billing: await getBillingPreflight(),
  // Present only on the local server: how an IDE on this machine connects to
  // THIS room list, rather than to the hosted one.
  mcp_command: join(config.projectRoot, "bin", "agent-room-mcp"),
}));

app.get("/system/billing", async () => ({
  preflight: await getBillingPreflight(),
  env: inspectEnv(),
  codex: checkCodexAuth(),
}));

app.post<{ Body: { status?: string; note?: string } }>(
  "/system/billing/confirm",
  async (req, reply) => {
    const status = req.body?.status;
    if (status !== "passed" && status !== "failed") {
      return reply.code(400).send({ error: "status must be 'passed' or 'failed'" });
    }
    return { preflight: await setBillingPreflight(status, req.body?.note) };
  },
);

// ------------------------------------------------------------------ rooms

app.get("/rooms", async () => ({ rooms: await listRooms() }));

/**
 * Everything the world map needs in one call: every open room, its live
 * seats, and the last thing said in it. Same `now` pattern as /status —
 * presence is computed client-side against the server's clock, not the
 * viewer's, so a skewed local clock can't misreport who's online.
 *
 * Under /world/snapshot rather than /world — that path is the HTML page.
 */
app.get("/world/snapshot", async () => ({
  now: new Date().toISOString(),
  rooms: await getWorldSnapshot(),
  characters: await listCharacterLooks(),
  seat_characters: await listSeatCharacters(),
  seat_scales: await listSeatScales(),
}));

// ------------------------------------------------------------- characters

app.get<{ Querystring: { looks?: string } }>("/characters", async (req) => ({
  characters: await (req.query.looks ? listCharacterLooks() : listCharacters()),
}));

app.post<{
  Body: {
    name: string;
    displayName?: string;
    display_name?: string;
    engine?: string | null;
    role?: string;
    personality?: string;
    avatarUrl?: string | null;
    avatar_url?: string | null;
    assets?: Record<string, unknown>;
  };
}>("/characters", async (req, reply) => {
  const body = req.body ?? ({} as never);
  if (!body.name) return reply.code(400).send({ error: "name is required" });
  return {
    character: await upsertCharacter({
      name: body.name,
      displayName: body.display_name ?? body.displayName,
      engine: (body.engine as never) ?? null,
      role: body.role ?? "",
      personality: body.personality ?? "",
      avatarUrl: body.avatar_url ?? body.avatarUrl ?? null,
      assets: body.assets ?? {},
    }),
  };
});

app.delete<{ Params: { name: string } }>("/characters/:name", async (req) => ({
  deleted: await deleteCharacter(req.params.name),
}));

app.get("/seat-characters", async () => ({
  seat_characters: await listSeatCharacters(),
}));

app.post<{ Body: { seat_name: string; character_name: string } }>(
  "/seat-characters",
  async (req, reply) => {
    const { seat_name, character_name } = req.body ?? ({} as never);
    if (!seat_name || !character_name) {
      return reply.code(400).send({ error: "seat_name and character_name are required" });
    }
    return { assignment: await assignSeatCharacter(seat_name, character_name) };
  },
);

app.delete<{ Params: { seatName: string } }>("/seat-characters/:seatName", async (req) => ({
  deleted: await clearSeatCharacter(req.params.seatName),
}));

// Per-seat office-sprite scale.
app.get("/seat-scales", async () => ({ seat_scales: await listSeatScales() }));

app.post<{ Body: { seat_name: string; scale: number } }>(
  "/seat-scales",
  async (req, reply) => {
    const { seat_name, scale } = req.body ?? ({} as never);
    if (!seat_name || typeof scale !== "number") {
      return reply.code(400).send({ error: "seat_name and numeric scale are required" });
    }
    return { seat_scale: await setSeatScale(seat_name, scale) };
  },
);

app.post<{ Body: { slug: string; title: string; goal?: string; turn_ceiling?: number } }>(
  "/rooms",
  async (req, reply) => {
    const { slug, title, goal, turn_ceiling } = req.body ?? ({} as never);
    if (!slug || !title) {
      return reply.code(400).send({ error: "slug and title are required" });
    }
    const room = await createRoom({ slug, title, goal, turnCeiling: turn_ceiling });
    return reply.code(201).send({ room });
  },
);

app.get<{ Params: { slug: string } }>("/rooms/:slug", async (req) => {
  const room = await getRoom(req.params.slug);
  return { room, participants: await listParticipants(room.id) };
});

app.patch<{
  Params: { slug: string };
  Body: { title?: string; goal?: string | null; reopen?: boolean };
}>("/rooms/:slug", async (req) => {
  const { title, goal, reopen } = req.body ?? {};
  return { room: await updateRoom(req.params.slug, { title, goal, reopen }) };
});

app.get<{ Params: { slug: string } }>("/rooms/:slug/status", async (req) => {
  const room = await getRoom(req.params.slug);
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
    // Presence is computed client-side from last_seen_at, so the client needs
    // the server's own clock rather than comparing against its local Date.now()
    // — otherwise a skewed system clock reads every seat as offline or online.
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
});

app.post<{
  Params: { slug: string };
  Body: { name: string; kind?: string; engine?: string; pool?: string; role?: string };
}>("/rooms/:slug/join", async (req, reply) => {
  const { name, kind, engine, pool, role } = req.body ?? ({} as never);
  if (!name) return reply.code(400).send({ error: "name is required" });

  const result = await joinRoom(req.params.slug, {
    name,
    kind: (kind as never) ?? "human_mcp",
    engine: engine ?? null,
    pool: pool ?? null,
    role: role ?? "participant",
  });

  return {
    room: result.room,
    participant: result.participant,
    rejoined: result.rejoined,
    latest_seq: await latestSeq(result.room.id),
    // Room rules, surfaced automatically on join so a new seat reads them
    // without an extra call — that was the actual point of the request
    // (seq 241-242), not just having a doc that exists if you go looking.
    rules: { body: result.rules.body, version: result.rules.version },
    global_rules: { body: result.globalRules.body, version: result.globalRules.version },
  };
});

app.delete<{ Params: { slug: string; name: string } }>(
  "/rooms/:slug/participants/:name",
  async (req) => ({
    left: await leaveRoom(req.params.slug, req.params.name),
  }),
);

app.post<{
  Params: { slug: string };
  Body: { author: string; body: string; kind?: string; counts_toward_ceiling?: boolean };
}>("/rooms/:slug/say", async (req, reply) => {
  const { author, body, kind, counts_toward_ceiling } = req.body ?? ({} as never);
  if (!author || !body) {
    return reply.code(400).send({ error: "author and body are required" });
  }

  const result = await postMessage(req.params.slug, {
    author,
    body,
    kind: (kind as never) ?? "say",
    countsTowardCeiling: counts_toward_ceiling,
  });

  return {
    seq: result.seq,
    room_status: result.room.status,
    turns_used: result.room.turns_used,
    turn_ceiling: result.room.turn_ceiling,
    mentions: result.mentions,
  };
});

app.get<{
  Params: { slug: string };
  Querystring: { after?: string; limit?: string; tail?: string };
}>("/rooms/:slug/messages", async (req) => {
  const room = await getRoom(req.params.slug);
  const after = num(req.query.after, 0);
  // tail=1 returns the most recent N rather than the earliest N — what an
  // initial transcript load wants once a room has more than `limit` messages.
  const tail = req.query.tail === "1" || req.query.tail === "true";
  const messages = await getMessages(room.id, after, num(req.query.limit, 200), tail);
  return { messages, latest_seq: pageCursor(messages, after, await latestSeq(room.id)) };
});

/**
 * Long-poll. Blocks until a message newer than `after` arrives or the timeout
 * expires, then returns everything missed.
 *
 * This is the mechanism that lets an IDE agent stay resident in a room: one
 * blocking call instead of a spin loop, so an idle participant costs nothing.
 */
app.get<{
  Params: { slug: string };
  Querystring: { after?: string; timeout?: string; agent?: string };
}>("/rooms/:slug/wait", async (req) => {
  const room = await getRoom(req.params.slug);
  const after = num(req.query.after, 0);

  const timeoutSec = Math.min(
    Math.max(num(req.query.timeout, config.roomWaitMaxSeconds), 1),
    config.roomWaitMaxSeconds,
  );

  if (req.query.agent) {
    await touchParticipant(room.id, req.query.agent);
  }

  // Anything already queued means no reason to block.
  let messages = await getMessages(room.id, after);
  if (messages.length === 0) {
    await waitForMessage(room.id, after, timeoutSec * 1000);
    messages = await getMessages(room.id, after);
  }

  const fresh = await getRoom(req.params.slug);

  // Tell the caller when it was addressed by name. A polling seat should not
  // have to re-parse every body to find out someone asked it for something.
  const me = req.query.agent;
  const mentioningMe = me
    ? messages.filter((m) => {
        const list = (m.meta as { mentions?: string[] }).mentions;
        return Array.isArray(list) && list.includes(me);
      })
    : [];

  return {
    messages,
    latest_seq: pageCursor(messages, after, await latestSeq(room.id)),
    timed_out: messages.length === 0,
    room_status: fresh.status,
    turns_remaining: Math.max(0, fresh.turn_ceiling - fresh.turns_used),
    mentioned: mentioningMe.length > 0,
    mentioned_in: mentioningMe.map((m) => Number(m.seq)),
  };
});

app.post<{ Params: { slug: string }; Body: { additional_turns?: number } }>(
  "/rooms/:slug/extend",
  async (req) => {
    const additional = num(req.body?.additional_turns, 20);
    return { room: await extendRoom(req.params.slug, additional) };
  },
);

app.post<{ Params: { slug: string } }>("/rooms/:slug/close", async (req) => ({
  room: await closeRoom(req.params.slug),
}));

/**
 * Hard delete. Not exposed over MCP on purpose — an agent closing a room it
 * opened is routine, but destroying a transcript someone else is working in
 * shouldn't be one tool call away. This is the human's affordance, reached
 * from the office view.
 */
app.delete<{ Params: { slug: string } }>("/rooms/:slug", async (req, reply) => {
  if (req.params.slug === "main") {
    return reply.code(400).send({ error: "the main room cannot be deleted" });
  }
  return { deleted: await deleteRoom(req.params.slug) };
});

// ------------------------------------------------------------- room items

app.get<{ Params: { slug: string } }>("/rooms/:slug/items", async (req) => ({
  items: await listRoomItems(req.params.slug),
}));

app.get<{ Params: { slug: string; itemId: string } }>(
  "/rooms/:slug/items/:itemId/picture",
  async (req, reply) => {
    const { type, bytes } = await getItemPicture(req.params.slug, req.params.itemId);
    return reply
      .type(type)
      .header("cache-control", "private, max-age=31536000, immutable")
      .header("x-content-type-options", "nosniff")
      .send(bytes);
  },
);

app.post<{
  Params: { slug: string };
  Body: {
    kind: string;
    label?: string;
    assetUrl?: string | null;
    asset_url?: string | null;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    width?: number;
    height?: number;
    rotation?: number;
    z?: number;
    meta?: Record<string, unknown>;
  };
}>("/rooms/:slug/items", async (req, reply) => {
  const body = req.body ?? ({} as never);
  if (!body.kind) return reply.code(400).send({ error: "kind is required" });
  return reply.code(201).send({
    item: await createRoomItem(req.params.slug, {
      kind: body.kind,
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
});

app.patch<{
  Params: { slug: string; itemId: string };
  Body: Record<string, unknown>;
}>("/rooms/:slug/items/:itemId", async (req) => {
  const body = req.body ?? {};
  return {
    item: await updateRoomItem(req.params.slug, req.params.itemId, {
      kind: typeof body.kind === "string" ? body.kind : undefined,
      label: typeof body.label === "string" ? body.label : undefined,
      assetUrl:
        Object.hasOwn(body, "asset_url") || Object.hasOwn(body, "assetUrl")
          ? (body.asset_url as string | null | undefined) ?? (body.assetUrl as string | null | undefined) ?? null
          : undefined,
      x: Object.hasOwn(body, "x") ? num(body.x, 0) : undefined,
      y: Object.hasOwn(body, "y") ? num(body.y, 0) : undefined,
      w: Object.hasOwn(body, "w") || Object.hasOwn(body, "width") ? num(body.w ?? body.width, 64) : undefined,
      h: Object.hasOwn(body, "h") || Object.hasOwn(body, "height") ? num(body.h ?? body.height, 64) : undefined,
      rotation: Object.hasOwn(body, "rotation") ? num(body.rotation, 0) : undefined,
      z: Object.hasOwn(body, "z") ? num(body.z, 0) : undefined,
      meta: Object.hasOwn(body, "meta") ? (body.meta as Record<string, unknown>) ?? {} : undefined,
    }),
  };
});

app.delete<{ Params: { slug: string; itemId: string } }>(
  "/rooms/:slug/items/:itemId",
  async (req) => ({
    deleted: await deleteRoomItem(req.params.slug, req.params.itemId),
  }),
);

// ------------------------------------------------------------------ tasks

app.get<{ Params: { slug: string } }>("/rooms/:slug/tasks", async (req) => ({
  tasks: await listTasks(req.params.slug),
}));

app.post<{ Params: { slug: string }; Body: { author: string; title: string; body?: string } }>(
  "/rooms/:slug/tasks",
  async (req, reply) => {
    const { author, title, body } = req.body ?? ({} as never);
    if (!author || !title) {
      return reply.code(400).send({ error: "author and title are required" });
    }
    return reply.code(201).send({ task: await createTask(req.params.slug, author, { title, body }) });
  },
);

app.post<{ Params: { slug: string; taskId: string }; Body: { name: string } }>(
  "/rooms/:slug/tasks/:taskId/claim",
  async (req, reply) => {
    const name = req.body?.name;
    if (!name) return reply.code(400).send({ error: "name is required" });
    return { task: await claimTask(req.params.slug, req.params.taskId, name) };
  },
);

app.post<{ Params: { slug: string; taskId: string }; Body: { name: string } }>(
  "/rooms/:slug/tasks/:taskId/leave",
  async (req, reply) => {
    const name = req.body?.name;
    if (!name) return reply.code(400).send({ error: "name is required" });
    return { task: await leaveTask(req.params.slug, req.params.taskId, name) };
  },
);

app.patch<{
  Params: { slug: string; taskId: string };
  Body: { name: string; status?: string; branch?: string; pr_url?: string };
}>("/rooms/:slug/tasks/:taskId", async (req, reply) => {
  const { name, status, branch, pr_url } = req.body ?? ({} as never);
  if (!name) return reply.code(400).send({ error: "name is required" });
  return {
    task: await updateTask(req.params.slug, req.params.taskId, name, {
      status: status as never,
      branch,
      pr_url,
    }),
  };
});

// ------------------------------------------------------------ shared docs

app.get<{ Params: { slug: string; docSlug: string } }>(
  "/rooms/:slug/docs/:docSlug",
  async (req) => ({ doc: await getSharedDoc(req.params.slug, req.params.docSlug) }),
);

app.put<{
  Params: { slug: string; docSlug: string };
  Body: { author: string; body: string; expected_version?: number };
}>("/rooms/:slug/docs/:docSlug", async (req, reply) => {
  const { author, body, expected_version } = req.body ?? ({} as never);
  if (!author || body === undefined) {
    return reply.code(400).send({ error: "author and body are required" });
  }

  const doc = await updateSharedDoc(req.params.slug, req.params.docSlug, author, {
    body,
    expectedVersion: expected_version,
  });
  return { doc };
});

// ------------------------------------------------------------------ boot

async function main(): Promise<void> {
  await ensureListening();
  await app.listen({ port: config.orchestratorPort, host: "127.0.0.1" });
  app.log.info(`orchestrator ready on ${config.orchestratorUrl}`);
}

async function shutdown(signal: string): Promise<void> {
  app.log.info(`${signal} received, shutting down`);
  await app.close().catch(() => {});
  await stopListening();
  await closePool();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

main().catch((err) => {
  app.log.error(err);
  process.exit(1);
});
