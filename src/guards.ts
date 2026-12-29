/**
 * Billing guards.
 *
 * This project runs entirely on $20/mo subscriptions. It must never spend
 * metered API credit. Two documented failure modes drive everything here:
 *
 *  1. A set API key silently wins over subscription auth. One reported case
 *     ran up $1,800 in two days from headless CLI calls that the user
 *     believed were covered by their subscription.
 *     https://github.com/anthropics/claude-code/issues/43333
 *
 *  2. A redirected *_BASE_URL sends traffic somewhere that bills differently
 *     (or to a token-proxy, which is separately a terms violation).
 *
 * So: refuse to boot if the ambient environment can bill us, and strip those
 * variables from every child process regardless of what the parent had.
 *
 * There is intentionally no override flag. An escape hatch here defeats the
 * only thing this file does.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Values that are the vendor default and therefore harmless if present. */
const DEFAULT_BASE_URLS: Record<string, string> = {
  ANTHROPIC_BASE_URL: "https://api.anthropic.com",
  OPENAI_BASE_URL: "https://api.openai.com/v1",
};

/** Stripped from every child process env, always. */
export const BILLING_ENV_VARS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  // cursor-agent accepts --api-key or CURSOR_API_KEY and will prefer it over
  // the logged-in Cursor account, which moves the Reviewer seat off the $20
  // plan and onto metered billing.
  "CURSOR_API_KEY",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
] as const;

export interface GuardFinding {
  level: "fatal" | "warn";
  variable: string;
  message: string;
}

/**
 * Inspect an environment for anything that could route us onto metered
 * billing. Pure — takes the env, returns findings, touches nothing.
 */
export function inspectEnv(env: NodeJS.ProcessEnv = process.env): GuardFinding[] {
  const findings: GuardFinding[] = [];

  for (const key of [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "OPENAI_API_KEY",
    "CURSOR_API_KEY",
  ]) {
    if (env[key]) {
      findings.push({
        level: "fatal",
        variable: key,
        message:
          `${key} is set. A present API key silently overrides subscription ` +
          `auth, so every agent turn would bill as metered API usage. Unset it.`,
      });
    }
  }

  // A base URL pinned to the vendor default is fine — some shells export it
  // explicitly. Anything else is a redirect we did not ask for.
  for (const [key, expected] of Object.entries(DEFAULT_BASE_URLS)) {
    const actual = env[key];
    if (actual && actual.replace(/\/+$/, "") !== expected) {
      findings.push({
        level: "fatal",
        variable: key,
        message:
          `${key}=${actual} is not the vendor default (${expected}). ` +
          `Traffic would be redirected, which changes how it bills and may ` +
          `route subscription credentials through a third party.`,
      });
    }
  }

  for (const key of ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]) {
    const v = env[key];
    if (v && v !== "0" && v.toLowerCase() !== "false") {
      findings.push({
        level: "fatal",
        variable: key,
        message: `${key}=${v} routes to a cloud provider that bills per token.`,
      });
    }
  }

  return findings;
}

/** Throws if the current environment could bill us. Call before anything else. */
export function assertNoMeteredBilling(env: NodeJS.ProcessEnv = process.env): void {
  const fatal = inspectEnv(env).filter((f) => f.level === "fatal");
  if (fatal.length === 0) return;

  const detail = fatal.map((f) => `  - ${f.message}`).join("\n");
  throw new Error(
    `Refusing to start: the environment can bill metered API usage.\n\n${detail}\n\n` +
      `agent-room runs on subscription auth only. There is no override flag.`,
  );
}

/**
 * Environment for a spawned engine. Strips every billing variable so a child
 * cannot inherit one even if the parent was started oddly.
 *
 * This is belt-and-braces with assertNoMeteredBilling: that check runs once at
 * boot, this runs at every spawn.
 */
export function cleanChildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const key of BILLING_ENV_VARS) delete out[key];
  return out;
}

export interface CodexAuthStatus {
  ok: boolean;
  mode: string | null;
  detail: string;
}

/**
 * Verify Codex is on ChatGPT subscription auth rather than an API key.
 *
 * ~/.codex/auth.json holds either an `OPENAI_API_KEY` string (metered) or a
 * `tokens` object from "Sign in with ChatGPT" (subscription). We want the
 * latter and only the latter.
 */
export function checkCodexAuth(path = join(homedir(), ".codex", "auth.json")): CodexAuthStatus {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { ok: false, mode: null, detail: `no auth file at ${path} — run: codex login` };
  }

  let parsed: { auth_mode?: string; OPENAI_API_KEY?: string | null; tokens?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, mode: null, detail: `${path} is not valid JSON: ${String(err)}` };
  }

  if (parsed.OPENAI_API_KEY) {
    return {
      ok: false,
      mode: parsed.auth_mode ?? "apikey",
      detail: `${path} contains an API key — codex would bill metered. Run: codex logout && codex login`,
    };
  }

  if (!parsed.tokens) {
    return {
      ok: false,
      mode: parsed.auth_mode ?? null,
      detail: `${path} has no ChatGPT tokens — run: codex login`,
    };
  }

  return {
    ok: true,
    mode: parsed.auth_mode ?? "chatgpt",
    detail: "ChatGPT subscription auth (no API key present)",
  };
}
