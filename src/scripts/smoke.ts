/**
 * Phase 1 milestone test.
 *
 * Proves the room mechanics that everything later depends on:
 *   1. long-poll genuinely blocks and is woken by LISTEN/NOTIFY (not spinning)
 *   2. Chair turns do not burn the ceiling; agent turns do
 *   3. the room pauses at the ceiling instead of running away
 *   4. a paused room rejects agent turns but still accepts the Chair
 *   5. room_extend resumes a paused room
 *
 * Run against a live orchestrator: npm run smoke
 */

import { config } from "../config.js";

const PASS = "\x1b[32m  PASS\x1b[0m";
const FAIL = "\x1b[31m  FAIL\x1b[0m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

let failures = 0;

function check(label: string, condition: boolean, detail = ""): void {
  console.log(`${condition ? PASS : FAIL}  ${label}${detail ? ` ${DIM}${detail}${RESET}` : ""}`);
  if (!condition) failures += 1;
}

async function api<T = any>(path: string, init: RequestInit = {}, timeoutSec = 90): Promise<T> {
  const res = await fetch(`${config.orchestratorUrl}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutSec * 1000),
  });
  const payload: any = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(payload.error ?? `HTTP ${res.status}`), { payload });
  return payload as T;
}

const slug = `smoke-${Date.now()}`;

console.log(`\nPhase 1 milestone — room "${slug}"\n`);

// Ceiling of 3 so we reach it quickly.
await api("/rooms", {
  method: "POST",
  body: JSON.stringify({
    slug,
    title: "Phase 1 milestone",
    goal: "Prove room mechanics before any engine is wired in",
    turn_ceiling: 3,
  }),
});

const chair = await api<{ latest_seq: number }>(`/rooms/${slug}/join`, {
  method: "POST",
  body: JSON.stringify({
    name: "chair",
    kind: "human_mcp",
    engine: "claude-code",
    pool: "claude_pro",
    role: "chair",
  }),
});

await api(`/rooms/${slug}/join`, {
  method: "POST",
  body: JSON.stringify({ name: "worker", kind: "stub", role: "scripted worker" }),
});

const say = (author: string, body: string, counts: boolean) =>
  api<{ seq: number; turns_used: number; turn_ceiling: number; room_status: string }>(
    `/rooms/${slug}/say`,
    { method: "POST", body: JSON.stringify({ author, body, counts_toward_ceiling: counts }) },
  );

// ---------------------------------------------------------------- 1. block
console.log("1. long-poll blocks, then wakes on NOTIFY");

const cursor = (await api<{ latest_seq: number }>(`/rooms/${slug}/status`)).latest_seq;

const started = Date.now();
const waiting = api<{ messages: any[]; timed_out: boolean; latest_seq: number }>(
  `/rooms/${slug}/wait?after=${cursor}&timeout=55&agent=chair`,
);

// Give it time to genuinely park, then confirm the server sees it parked.
await new Promise((r) => setTimeout(r, 1500));
const health = await api<{ waiters: number }>("/health");
check("waiter is parked server-side", health.waiters >= 1, `waiters=${health.waiters}`);

await say("chair", "Team: review the auth module for security issues.", false);

const woke = await waiting;
const elapsed = Date.now() - started;

check("wait returned a message, did not time out", !woke.timed_out && woke.messages.length > 0);
check(
  "woke on notify rather than running the full 55s timeout",
  elapsed < 10_000,
  `${elapsed}ms`,
);

// ------------------------------------------------------------- 2. ceiling
console.log("\n2. turn accounting");

const chairTurn = await say("chair", "Second chair message.", false);
check(
  "chair turns do not burn the ceiling",
  chairTurn.turns_used === 0,
  `turns_used=${chairTurn.turns_used}`,
);

const w1 = await say("worker", "Working on it.", true);
check("agent turn burns the ceiling", w1.turns_used === 1, `turns_used=${w1.turns_used}/3`);

const w2 = await say("worker", "Still working.", true);
check("second agent turn counted", w2.turns_used === 2, `turns_used=${w2.turns_used}/3`);

// -------------------------------------------------------------- 3. pause
console.log("\n3. room pauses at the ceiling");

const w3 = await say("worker", "Third turn — this hits the ceiling.", true);
check(
  "room auto-paused on reaching ceiling",
  w3.room_status === "paused",
  `status=${w3.room_status} turns=${w3.turns_used}/${w3.turn_ceiling}`,
);

let rejected = false;
let rejectCode = "";
try {
  await say("worker", "Trying to speak past the ceiling.", true);
} catch (err: any) {
  rejected = true;
  rejectCode = err.payload?.code ?? "";
}
check("paused room rejects further agent turns", rejected, `code=${rejectCode}`);

let chairStillWorks = true;
try {
  await say("chair", "Chair can still talk while paused.", false);
} catch {
  chairStillWorks = false;
}
check("paused room still accepts the chair", chairStillWorks);

// ------------------------------------------------------------- 4. resume
console.log("\n4. resume");

const extended = await api<{ room: { status: string; turn_ceiling: number } }>(
  `/rooms/${slug}/extend`,
  { method: "POST", body: JSON.stringify({ additional_turns: 5 }) },
);
check(
  "extend reopens the paused room",
  extended.room.status === "open" && extended.room.turn_ceiling === 8,
  `status=${extended.room.status} ceiling=${extended.room.turn_ceiling}`,
);

const afterResume = await say("worker", "Back to work after the extension.", true);
check("agent can speak again after resume", afterResume.room_status === "open");

// ------------------------------------------------------------ 5. cleanup
await api(`/rooms/${slug}/close`, { method: "POST" });

let closedRejects = false;
try {
  await say("chair", "Should not land.", false);
} catch {
  closedRejects = true;
}
check("closed room rejects all messages", closedRejects);

const history = await api<{ messages: any[] }>(`/rooms/${slug}/messages?after=0`);
console.log(`\n${DIM}transcript (${history.messages.length} messages):${RESET}`);
for (const m of history.messages) {
  console.log(`${DIM}  ${String(m.seq).padStart(2)} [${m.kind}] ${m.author}: ${m.body}${RESET}`);
}

console.log(
  failures === 0
    ? `\n\x1b[32mPhase 1 milestone: all checks passed\x1b[0m\n`
    : `\n\x1b[31mPhase 1 milestone: ${failures} check(s) failed\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);
