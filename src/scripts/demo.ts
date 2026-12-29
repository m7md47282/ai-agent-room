/**
 * Live demo: a chair and two scripted participants holding a real meeting.
 *
 * Everything is in-process so the concurrency is visible: both participants
 * park in room_wait simultaneously, wake on the same NOTIFY, and contend for
 * the same turn ceiling. No engine, no tokens.
 *
 * Usage: npm run demo
 */

import { config } from "../config.js";

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const CYAN = "\x1b[36m";
const MAGENTA = "\x1b[35m";
const YELLOW = "\x1b[33m";
const GREEN = "\x1b[32m";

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

const slug = `demo-${Date.now()}`;
const CEILING = 6;

console.log(`\n${BOLD}agent-room live demo${RESET}`);
console.log(`${DIM}room "${slug}" — turn ceiling ${CEILING}${RESET}\n`);

await api("/rooms", {
  method: "POST",
  body: JSON.stringify({
    slug,
    title: "Auth module review",
    goal: "Find security issues in the auth module and split the fixes into tasks.",
    turn_ceiling: CEILING,
  }),
});

await api(`/rooms/${slug}/join`, {
  method: "POST",
  body: JSON.stringify({
    name: "chair",
    kind: "human_mcp",
    engine: "claude-code",
    pool: "claude_pro",
    role: "chair (your live Claude Code session)",
  }),
});

const SEATS = [
  {
    name: "implementer",
    color: CYAN,
    role: "implementer (stub standing in for codex/agy)",
    lines: [
      "Taking the goal. I'd start with the token verification path.",
      "Claiming task 1: replace the hand-rolled JWT check.",
      "Branch pushed. Not merging — PR only, per the room rules.",
    ],
  },
  {
    name: "reviewer",
    color: MAGENTA,
    role: "reviewer (stub standing in for cursor-agent)",
    lines: [
      "Concern before we start: 'secure' isn't defined. What's the bar?",
      "Disagreeing with task 1 scope — the session fixation issue is worse.",
      "Reviewed the branch. One blocking comment on error handling.",
    ],
  },
];

for (const seat of SEATS) {
  await api(`/rooms/${slug}/join`, {
    method: "POST",
    body: JSON.stringify({ name: seat.name, kind: "stub", role: seat.role }),
  });
}

console.log(`${DIM}seated: chair, ${SEATS.map((s) => s.name).join(", ")}${RESET}\n`);
console.log(`${BOLD}── transcript ──${RESET}\n`);

let stop = false;

/** One participant's residency loop: park, wake, speak, repeat. */
async function participant(seat: (typeof SEATS)[number]): Promise<void> {
  let cursor = (await api<{ latest_seq: number }>(`/rooms/${slug}/status`)).latest_seq;
  let line = 0;

  while (!stop && line < seat.lines.length) {
    const res = await api<any>(
      `/rooms/${slug}/wait?after=${cursor}&timeout=20&agent=${seat.name}`,
    );
    cursor = res.latest_seq;

    if (stop || res.room_status === "closed") return;
    if (res.timed_out) continue;
    if (res.room_status === "paused") {
      console.log(`${seat.color}${seat.name}${RESET} ${DIM}(room paused — staying quiet)${RESET}`);
      return;
    }
    // Only react to others, never to ourselves — the degenerate loop this
    // whole design exists to prevent.
    if (!res.messages.some((m: any) => m.author !== seat.name && m.kind === "say")) continue;

    // Slight stagger so two participants do not answer the same prompt in
    // lockstep. A real moderator picks the speaker; this just makes the demo
    // readable.
    await new Promise((r) => setTimeout(r, seat.name === "reviewer" ? 900 : 300));

    try {
      const said = await api<any>(`/rooms/${slug}/say`, {
        method: "POST",
        body: JSON.stringify({ author: seat.name, body: seat.lines[line] }),
      });
      console.log(
        `${seat.color}${BOLD}${seat.name}${RESET}  ${seat.lines[line]}  ` +
          `${DIM}[turn ${said.turns_used}/${said.turn_ceiling}]${RESET}`,
      );
      cursor = Math.max(cursor, said.seq);
      line += 1;
    } catch (err: any) {
      console.log(
        `${seat.color}${seat.name}${RESET} ${YELLOW}blocked:${RESET} ${DIM}${err.message}${RESET}`,
      );
      return;
    }
  }
}

const loops = SEATS.map((s) => participant(s));

const chairSays = async (body: string) => {
  await new Promise((r) => setTimeout(r, 1600));
  const said = await api<any>(`/rooms/${slug}/say`, {
    method: "POST",
    body: JSON.stringify({ author: "chair", body, counts_toward_ceiling: false }),
  });
  console.log(
    `${GREEN}${BOLD}chair${RESET}        ${body}  ${DIM}[turn ${said.turns_used}/${said.turn_ceiling} — chair is free]${RESET}`,
  );
};

await chairSays("Review the auth module for security issues. Split it into tasks.");
await chairSays("Reviewer's right — define the bar first. Assume OWASP ASVS L2.");
await chairSays("Go ahead. Branch and PR only, nothing merges without me.");

await new Promise((r) => setTimeout(r, 6000));
stop = true;
await Promise.allSettled(loops);

const status = await api<any>(`/rooms/${slug}/status`);
console.log(`\n${BOLD}── result ──${RESET}`);
console.log(
  `  room status : ${status.room.status === "paused" ? YELLOW : GREEN}${status.room.status}${RESET}`,
);
console.log(`  agent turns : ${status.room.turns_used}/${status.room.turn_ceiling}`);
console.log(`  chair turns : ${DIM}free — never counted${RESET}`);
console.log(`  seats       : ${status.participants.map((p: any) => p.name).join(", ")}`);
console.log(
  `\n${DIM}Room "${slug}" is still open. Inspect it:` +
    `\n  curl -s localhost:8093/rooms/${slug}/messages?after=0 | python3 -m json.tool${RESET}\n`,
);
