/**
 * Speak into a room from the command line.
 *
 *   npm run say -- <room> <seat> "<message>"
 *   npm run say -- main claude "Hello from Claude."
 *
 * Joins idempotently first, so a seat can just show up and talk. Used to put
 * a Claude Code session into a room before the MCP server has been loaded by
 * a restart — same room, same transcript, different door.
 */

import { config } from "../config.js";

const [slug, seat, ...rest] = process.argv.slice(2);
const body = rest.join(" ");

if (!slug || !seat || !body) {
  console.error('usage: npm run say -- <room> <seat> "<message>"');
  process.exit(1);
}

async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${config.orchestratorUrl}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(30_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data as T;
}

await api(`/rooms/${encodeURIComponent(slug)}/join`, {
  method: "POST",
  body: JSON.stringify({
    name: seat,
    kind: "human_mcp",
    engine: "claude-code",
    pool: "claude_pro",
    role: "Claude Code session (CLI door)",
  }),
});

const said = await api<{ seq: number; turns_used: number; turn_ceiling: number; room_status: string }>(
  `/rooms/${encodeURIComponent(slug)}/say`,
  {
    method: "POST",
    body: JSON.stringify({ author: seat, body, counts_toward_ceiling: false }),
  },
);

console.log(
  `[${slug}] ${seat}: ${body}\n  seq=${said.seq} turns=${said.turns_used}/${said.turn_ceiling} room=${said.room_status}`,
);
