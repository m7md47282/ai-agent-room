/**
 * Scripted stub participant — the phase 1 milestone.
 *
 * Joins a room and responds with canned replies. No engine, no model, no
 * tokens. Its only job is to prove the room mechanics work end to end before
 * anything that costs subscription budget is wired in:
 *
 *   - join / seat assignment
 *   - long-poll wakeup via LISTEN/NOTIFY
 *   - turn accounting against the ceiling
 *   - the room pausing (resumably) instead of running away
 *
 * Usage: npm run stub -- <room-slug> [name]
 */

import { config } from "../config.js";

const slug = process.argv[2];
const name = process.argv[3] ?? "stub";

if (!slug) {
  console.error("usage: npm run stub -- <room-slug> [name]");
  process.exit(1);
}

const DIM = "\x1b[2m";
const CYAN = "\x1b[36m";
const RESET = "\x1b[0m";

async function api<T = any>(path: string, init: RequestInit = {}, timeoutSec = 70): Promise<T> {
  const res = await fetch(`${config.orchestratorUrl}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutSec * 1000),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((payload as any).error ?? `HTTP ${res.status}`);
  return payload as T;
}

const REPLIES = [
  "Acked. Reading the room goal now.",
  "That splits cleanly into two tasks — I'd take the first.",
  "One concern: we haven't defined what 'done' means here.",
  "Agreed on the approach. Flagging that I have no repo access yet.",
  "Nothing further from me on this point.",
];

let replyIndex = 0;

const joined = await api<{ latest_seq: number; rejoined: boolean }>(
  `/rooms/${encodeURIComponent(slug)}/join`,
  {
    method: "POST",
    body: JSON.stringify({
      name,
      kind: "stub",
      role: "scripted test participant (no engine, no tokens)",
    }),
  },
);

console.log(
  `${CYAN}[${name}]${RESET} ${joined.rejoined ? "rejoined" : "joined"} "${slug}" ` +
    `${DIM}from seq ${joined.latest_seq}${RESET}`,
);

let cursor = joined.latest_seq;
let running = true;

process.on("SIGINT", () => {
  running = false;
  console.log(`\n${CYAN}[${name}]${RESET} leaving.`);
  process.exit(0);
});

while (running) {
  const res = await api<{
    messages: Array<{ seq: number; author: string; kind: string; body: string }>;
    latest_seq: number;
    timed_out: boolean;
    room_status: string;
    turns_remaining: number;
  }>(`/rooms/${encodeURIComponent(slug)}/wait?after=${cursor}&agent=${encodeURIComponent(name)}`);

  cursor = res.latest_seq;

  if (res.room_status === "closed") {
    console.log(`${CYAN}[${name}]${RESET} room closed — exiting.`);
    break;
  }

  if (res.timed_out) continue;

  for (const msg of res.messages) {
    if (msg.author === name) continue;
    console.log(`  ${DIM}${msg.seq} ${msg.author}:${RESET} ${msg.body}`);
  }

  // Only respond to human 'say' turns, and never to our own or system noise —
  // two stubs replying to each other is the degenerate loop this whole design
  // exists to prevent.
  const worthAnswering = res.messages.some((m) => m.author !== name && m.kind === "say");
  if (!worthAnswering) continue;

  if (res.room_status === "paused") {
    console.log(`${CYAN}[${name}]${RESET} ${DIM}room paused at ceiling — staying quiet.${RESET}`);
    continue;
  }

  const body = REPLIES[replyIndex % REPLIES.length]!;
  replyIndex += 1;

  try {
    const said = await api<{ seq: number; turns_used: number; turn_ceiling: number }>(
      `/rooms/${encodeURIComponent(slug)}/say`,
      { method: "POST", body: JSON.stringify({ author: name, body }) },
    );
    console.log(
      `${CYAN}[${name}]${RESET} ${body} ${DIM}(turn ${said.turns_used}/${said.turn_ceiling})${RESET}`,
    );
    cursor = Math.max(cursor, said.seq);
  } catch (err) {
    console.log(`${CYAN}[${name}]${RESET} ${DIM}could not speak: ${(err as Error).message}${RESET}`);
  }
}
