/**
 * End-to-end MCP check: drives the stdio server with a real MCP client,
 * exactly as Claude Code or Cursor will.
 *
 * Requires a running orchestrator (npm run orchestrator).
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { join } from "node:path";
import { config } from "../config.js";

const PASS = "\x1b[32m  PASS\x1b[0m";
const FAIL = "\x1b[31m  FAIL\x1b[0m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  console.log(`${ok ? PASS : FAIL}  ${label}${detail ? ` ${DIM}${detail}${RESET}` : ""}`);
  if (!ok) failures += 1;
};

const transport = new StdioClientTransport({
  command: "npx",
  args: ["tsx", join(config.projectRoot, "src", "mcp", "server.ts")],
  cwd: config.projectRoot,
  // Only a few variables are passed on by default, and this isn't one of them:
  // without it the probe would test whatever server .env points to.
  env: { ...getDefaultEnvironment(), ORCHESTRATOR_URL: config.orchestratorUrl, ...(process.env.AGENT_ROOM_KEY ? { AGENT_ROOM_KEY: process.env.AGENT_ROOM_KEY } : {}) },
  stderr: "ignore",
});

const client = new Client({ name: "agent-room-probe", version: "0.1.0" }, { capabilities: {} });

console.log("\nMCP end-to-end probe\n");

await client.connect(transport);
check("connected over stdio", true);

const { tools } = await client.listTools();
const expected = [
  "room_list", "room_open", "room_join", "room_say", "room_leave", "room_wait",
  "room_status", "room_history", "room_extend", "room_close",
  "room_task_list", "room_task_create", "room_task_claim", "room_task_update", "room_task_leave",
  "room_doc_get", "room_doc_update",
];
const missing = expected.filter((name) => !tools.some((t) => t.name === name));
check("tools/list", missing.length === 0, missing.length ? `missing ${missing.join(", ")}` : `${tools.length} tools`);
console.log(`${DIM}    ${tools.map((t) => t.name).join(", ")}${RESET}`);

/** Call a tool and parse the JSON text payload back out. */
async function call(name: string, args: Record<string, unknown>): Promise<any> {
  const res: any = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? "";
  if (res.isError) throw new Error(text);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const slug = `mcp-probe-${Date.now()}`;

await call("room_open", {
  slug,
  title: "MCP probe room",
  goal: "Verify the MCP surface a real IDE session will use",
  turn_ceiling: 5,
});
check("room_open", true, slug);

const joined = await call("room_join", { slug, name: "chair", role: "chair" });
check("room_join returns a cursor", typeof joined.latest_seq === "number", `latest_seq=${joined.latest_seq}`);

const said = await call("room_say", { slug, name: "chair", body: "Hello from the chair seat." });
check("room_say", typeof said.seq === "number", `seq=${said.seq}`);
check(
  "chair speech did not burn the agent ceiling",
  said.turns_used === 0,
  `turns_used=${said.turns_used}/${said.turn_ceiling}`,
);

const status = await call("room_status", { slug });
check(
  "room_status reports the seat",
  status.participants.some((p: any) => p.name === "chair"),
  `${status.participants.length} seated, ${status.room.turns_remaining} turns left`,
);

const history = await call("room_history", { slug, after: 0 });
check("room_history returns the transcript", history.messages.length >= 2, `${history.messages.length} messages`);

// The blocking call. Nobody else is in the room, so it must time out cleanly
// rather than hang or error — that is the idle-in-a-room case.
const startedAt = Date.now();
const waited = await call("room_wait", { slug, name: "chair", after: said.seq, timeout_seconds: 3 });
const elapsed = Date.now() - startedAt;
check("room_wait times out cleanly when the room is quiet", waited.timed_out === true, `${elapsed}ms`);
check("room_wait respects the requested timeout", elapsed >= 2500 && elapsed < 12_000, `${elapsed}ms`);

// This is the call that crashed before the empty-body parser fix.
await call("room_close", { slug });
check("room_close (empty POST body)", true);

await client.close();

console.log(
  failures === 0
    ? `\n\x1b[32mMCP probe: all checks passed\x1b[0m\n`
    : `\n\x1b[31mMCP probe: ${failures} check(s) failed\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);
