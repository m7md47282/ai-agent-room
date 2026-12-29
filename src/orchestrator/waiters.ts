/**
 * Long-poll fan-out.
 *
 * A single dedicated connection LISTENs on the `agent_room` channel; the
 * insert trigger on `messages` NOTIFYs it. Waiters register here and are woken
 * in-process, so N pollers cost one Postgres connection rather than N.
 *
 * This is what lets an idle IDE session sit in a room without burning turns:
 * `room_wait` blocks server-side instead of the agent polling in a loop.
 */

import pg from "pg";
import { config } from "../config.js";

const { Client } = pg;

interface Waiter {
  roomId: string;
  /** Only wake for messages strictly newer than this. */
  afterSeq: number;
  resolve: () => void;
}

const waiters = new Set<Waiter>();

let client: pg.Client | null = null;
let starting: Promise<void> | null = null;

async function connect(): Promise<void> {
  const c = new Client({ connectionString: config.databaseUrl });

  c.on("notification", (msg) => {
    if (msg.channel !== "agent_room" || !msg.payload) return;

    let payload: { room_id?: string; seq?: number };
    try {
      payload = JSON.parse(msg.payload);
    } catch {
      return;
    }
    if (!payload.room_id || typeof payload.seq !== "number") return;

    for (const waiter of [...waiters]) {
      if (waiter.roomId === payload.room_id && payload.seq > waiter.afterSeq) {
        waiters.delete(waiter);
        waiter.resolve();
      }
    }
  });

  // A dropped listener would silently strand every poller until timeout, so
  // reconnect rather than leaving the channel dead.
  c.on("error", (err) => {
    console.error("[waiters] listener connection error, reconnecting:", err.message);
    client = null;
    starting = null;
    setTimeout(() => void ensureListening(), 1000);
  });

  await c.connect();
  await c.query("listen agent_room");
  client = c;
  console.error("[waiters] listening on channel agent_room");
}

export function ensureListening(): Promise<void> {
  if (client) return Promise.resolve();
  starting ??= connect().catch((err) => {
    starting = null;
    throw err;
  });
  return starting;
}

/**
 * Resolve when a message newer than `afterSeq` lands in `roomId`, or when
 * `timeoutMs` elapses. Returns true if woken by a message.
 */
export async function waitForMessage(
  roomId: string,
  afterSeq: number,
  timeoutMs: number,
): Promise<boolean> {
  await ensureListening();

  return new Promise<boolean>((resolve) => {
    let settled = false;

    const waiter: Waiter = {
      roomId,
      afterSeq,
      resolve: () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(true);
      },
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      waiters.delete(waiter);
      resolve(false);
    }, timeoutMs);

    waiters.add(waiter);
  });
}

export function waiterCount(): number {
  return waiters.size;
}

export async function stopListening(): Promise<void> {
  for (const waiter of [...waiters]) {
    waiters.delete(waiter);
    waiter.resolve();
  }
  await client?.end().catch(() => {});
  client = null;
  starting = null;
}
