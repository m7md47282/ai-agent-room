/**
 * Billing preflight.
 *
 * Makes exactly one trivial call per engine, then STOPS and makes a human go
 * look at where it landed. Nothing about billing routing is inferred — a
 * subscription that silently bills as API looks identical from inside the
 * process, which is precisely how the $1,800 case happened.
 *
 *   npm run preflight            -- run the probes, print what to check
 *   npm run preflight -- passed  -- record that you verified it
 *   npm run preflight -- failed  -- record that it billed metered
 */

import { execFileSync } from "node:child_process";
import { assertNoMeteredBilling, checkCodexAuth, cleanChildEnv } from "../guards.js";
import { closePool } from "../db.js";
import { getBillingPreflight, setBillingPreflight } from "../orchestrator/store.js";

const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

const verdict = process.argv[2];

if (verdict === "passed" || verdict === "failed") {
  const result = await setBillingPreflight(
    verdict,
    verdict === "passed" ? "human-verified on vendor dashboards" : "billed as metered API",
  );
  console.log(
    verdict === "passed"
      ? `\n${GREEN}Preflight recorded as passed.${RESET} Engine spawning is unlocked.\n`
      : `\n${RED}Preflight recorded as failed.${RESET} Engine spawning stays locked.\n`,
  );
  console.log(DIM + JSON.stringify(result) + RESET + "\n");
  await closePool();
  process.exit(0);
}

assertNoMeteredBilling();

console.log(`\n${BOLD}agent-room billing preflight${RESET}`);
console.log(`${DIM}One trivial call per engine. Nothing is spawned in bulk until you confirm.${RESET}\n`);

const env = cleanChildEnv();

function probe(bin: string, args: string[]): { ok: boolean; output: string } {
  try {
    const out = execFileSync(bin, args, {
      env,
      encoding: "utf8",
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, output: out.trim().slice(0, 400) };
  } catch (err) {
    const e = err as { message?: string; stderr?: string };
    return { ok: false, output: (e.stderr || e.message || String(err)).trim().slice(0, 400) };
  }
}

function have(bin: string): boolean {
  try {
    execFileSync("which", [bin], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------- claude
console.log(`${BOLD}Claude Pro${RESET}`);
console.log(
  `  ${GREEN}skipped by design.${RESET} The Chair seat is your live Claude Code session\n` +
    `  over MCP, so this project never invokes ${BOLD}claude -p${RESET}. The known headless\n` +
    `  OAuth billing bug (anthropics/claude-code#43333) cannot apply to us.\n`,
);

// -------------------------------------------------------------------- codex
console.log(`${BOLD}ChatGPT Plus (codex)${RESET}`);
const codexAuth = checkCodexAuth();
console.log(`  auth file: ${codexAuth.ok ? GREEN + codexAuth.detail : RED + codexAuth.detail}${RESET}`);

if (!codexAuth.ok) {
  console.log(`  ${RED}Fix auth before probing.${RESET} Run: codex logout && codex login\n`);
} else if (!have("codex")) {
  console.log(
    `  ${YELLOW}CLI not on PATH${RESET} — install with: npm i -g @openai/codex\n` +
      `  ${DIM}Auth is already subscription-based, so install is the only gap.${RESET}\n`,
  );
} else {
  const res = probe("codex", ["exec", "--skip-git-repo-check", "Reply with exactly: PREFLIGHT_OK"]);
  console.log(`  probe: ${res.ok ? GREEN + "ran" : RED + "failed"}${RESET}`);
  console.log(`  ${DIM}${res.output.split("\n").slice(-4).join("\n  ")}${RESET}\n`);
}

// ------------------------------------------------------------- cursor-agent
console.log(`${BOLD}Cursor Pro (cursor-agent)${RESET}`);
if (!have("cursor-agent")) {
  console.log(`  ${YELLOW}CLI not on PATH${RESET}\n`);
} else {
  const res = probe("cursor-agent", ["-p", "Reply with exactly: PREFLIGHT_OK"]);
  console.log(`  probe: ${res.ok ? GREEN + "ran" : RED + "failed"}${RESET}`);
  console.log(`  ${DIM}${res.output.split("\n").slice(-4).join("\n  ")}${RESET}\n`);
}

// ------------------------------------------------------------------ verdict
console.log(`${BOLD}Now go look. This is the part that cannot be automated.${RESET}\n`);
console.log(`  ChatGPT  ${DIM}->${RESET} https://platform.openai.com/usage`);
console.log(`             ${DIM}Any new spend here means codex billed metered, not your Plus plan.${RESET}`);
console.log(`  Cursor   ${DIM}->${RESET} https://cursor.com/settings`);
console.log(`             ${DIM}Check included-usage consumption, not overage spend.${RESET}\n`);

const current = await getBillingPreflight();
console.log(`Current status: ${BOLD}${current.status}${RESET}\n`);
console.log(`Then record the verdict:`);
console.log(`  ${BOLD}npm run preflight -- passed${RESET}   ${DIM}nothing metered — unlock spawning${RESET}`);
console.log(`  ${BOLD}npm run preflight -- failed${RESET}   ${DIM}something billed — keep it locked${RESET}\n`);

await closePool();
