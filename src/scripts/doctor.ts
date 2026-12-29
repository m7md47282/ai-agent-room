/**
 * Environment check. Answers one question: can anything here spend money?
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { checkCodexAuth, inspectEnv } from "../guards.js";
import { closePool, pool } from "../db.js";
import { config } from "../config.js";

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

const ok = (m: string) => console.log(`${GREEN}  ok${RESET}   ${m}`);
const bad = (m: string) => console.log(`${RED}  FAIL${RESET} ${m}`);
const warn = (m: string) => console.log(`${YELLOW}  warn${RESET} ${m}`);

let failed = false;

console.log("\nagent-room doctor\n");

// ---------------------------------------------------------- billing safety
console.log("Billing safety");
const findings = inspectEnv();
if (findings.length === 0) {
  ok("no metered-billing environment variables present");
} else {
  for (const f of findings) {
    if (f.level === "fatal") {
      bad(f.message);
      failed = true;
    } else {
      warn(f.message);
    }
  }
}

// ------------------------------------------------------------------ engines
console.log("\nEngines (subscription auth only)");

function which(bin: string): string | null {
  try {
    return execFileSync("which", [bin], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

// The Chair is your live Claude Code session over MCP, so no claude binary is
// needed — which also means `claude -p` is never invoked and the known headless
// billing bug cannot bite us.
ok(`claude   ${DIM}not required — Chair is your live session over MCP${RESET}`);

const codexPath = which("codex");
if (codexPath) {
  const auth = checkCodexAuth();
  if (auth.ok) ok(`codex    ${codexPath} ${DIM}(${auth.detail})${RESET}`);
  else {
    bad(`codex    ${auth.detail}`);
    failed = true;
  }
} else {
  const auth = checkCodexAuth();
  warn(
    `codex    CLI not on PATH — needed for the Implementer seat in phase 2.\n` +
      `         install: npm i -g @openai/codex\n` +
      `         auth already present: ${auth.ok ? `yes (${auth.detail})` : `no — ${auth.detail}`}`,
  );
}

const cursorPath = which("cursor-agent");
if (cursorPath) {
  ok(`cursor-agent ${cursorPath} ${DIM}(hard-stopped at 40 turns/window — bills past included)${RESET}`);
} else {
  warn("cursor-agent CLI not on PATH — needed for the Reviewer seat in phase 2.");
}

// Antigravity ships an IDE and a separate Go CLI (`agy`) with a headless -p
// mode. The IDE alone is enough to seat Antigravity over MCP; the CLI is what
// would let us spawn it as a worker.
const agyPath = which("agy");
if (agyPath) {
  ok(`agy      ${agyPath} ${DIM}(Antigravity CLI — headless -p available)${RESET}`);
} else {
  const ideInstalled =
    existsSync("/Applications/Antigravity IDE.app") || existsSync("/Applications/Antigravity.app");
  warn(
    `agy      Antigravity CLI not on PATH.\n` +
      `         IDE installed: ${ideInstalled ? "yes" : "no"} — enough to seat Antigravity over MCP,\n` +
      `         but spawning it as a worker needs the separate 'agy' CLI.`,
  );
}

// ---------------------------------------------------------------- database
console.log("\nDatabase");
try {
  const res = await pool.query<{ n: string }>("select count(*)::text as n from rooms");
  ok(`postgres reachable on 5437 ${DIM}(${res.rows[0]!.n} rooms)${RESET}`);

  const pre = await pool.query<{ value: { status: string } }>(
    "select value from system_state where key = 'billing_preflight'",
  );
  const status = pre.rows[0]?.value.status ?? "unverified";
  if (status === "passed") ok("billing preflight: passed — engine spawning unlocked");
  else warn(`billing preflight: ${status} — engine spawning is LOCKED (npm run preflight)`);
} catch (err) {
  bad(`postgres unreachable: ${err instanceof Error ? err.message : err}`);
  console.log(`       start it with: npm run db:up && npm run db:migrate`);
  failed = true;
} finally {
  await closePool();
}

// ------------------------------------------------------------ orchestrator
console.log("\nOrchestrator");
try {
  const res = await fetch(`${config.orchestratorUrl}/health`, {
    signal: AbortSignal.timeout(2000),
  });
  ok(`reachable at ${config.orchestratorUrl} ${DIM}(${res.status})${RESET}`);
} catch {
  warn(`not running at ${config.orchestratorUrl} — start with: npm run orchestrator`);
}

console.log(failed ? `\n${RED}doctor failed${RESET}\n` : `\n${GREEN}doctor passed${RESET}\n`);
process.exit(failed ? 1 : 0);
