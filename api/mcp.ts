import { createMcpHandler } from "mcp-handler";
import { z } from "zod";

const DEFAULT_REMOTE_WAIT_SECONDS = 25;
const REMOTE_WAIT_MAX_SECONDS = int(process.env.AGENT_ROOM_REMOTE_WAIT_MAX_SECONDS, 25);

const ENGINE_POOLS: Record<string, string> = {
  "claude-code": "claude_pro",
  codex: "chatgpt_plus",
  "cursor-agent": "cursor_pro",
  agy: "google",
};

type Json = Record<string, unknown>;

function int(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function str(value: unknown): string {
  return String(value ?? "");
}

function num(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function content(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function apiBase(): string {
  const configured =
    process.env.AGENT_ROOM_ORCHESTRATOR_URL ?? process.env.ORCHESTRATOR_URL;
  if (configured) return configured;

  const publicUrl = process.env.AGENT_ROOM_PUBLIC_URL;
  if (publicUrl) return publicUrl;

  // On Vercel this is the project's own address, so a copy talks to itself.
  const vercelUrl =
    process.env.VERCEL_ENV === "production"
      ? process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL
      : process.env.VERCEL_URL;
  return vercelUrl ? `https://${vercelUrl}` : "http://127.0.0.1:8093";
}

async function api<T = unknown>(
  path: string,
  init: RequestInit & { timeoutSeconds?: number } = {},
): Promise<T> {
  const { timeoutSeconds = 30, ...rest } = init;
  const base = apiBase();
  const baseWithSlash = base.endsWith("/") ? base : `${base}/`;
  const url = new URL(path.replace(/^\//, ""), baseWithSlash);

  const res = await fetch(url, {
    ...rest,
    headers: { "content-type": "application/json", ...(rest.headers ?? {}) },
    signal: AbortSignal.timeout((timeoutSeconds + 5) * 1000),
  });

  const text = await res.text();
  let payload: unknown;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`orchestrator returned non-JSON (${res.status}): ${text.slice(0, 200)}`);
  }

  if (!res.ok) {
    const err = payload as { error?: string; code?: string };
    throw new Error(err.error ?? err.code ?? `orchestrator error ${res.status}`);
  }

  return payload as T;
}

const slugSchema = z.string().min(1).describe("Room slug, for example 'main'.");
const nameSchema = z.string().min(1).describe("Your seat name.");
const engineSchema = z
  .enum(["claude-code", "codex", "cursor-agent", "agy"])
  .optional()
  .describe("Which IDE/CLI you are, so turns are attributed to the right pool.");
const taskStatusSchema = z
  .enum(["open", "claimed", "in_progress", "review", "done", "abandoned"])
  .optional();

const handler = createMcpHandler(
  (server) => {
    server.registerTool(
      "room_list",
      {
        title: "List Rooms",
        description: "List meeting rooms and their status.",
        inputSchema: z.object({}),
      },
      async () => content(await api("/rooms")),
    );

    server.registerTool(
      "room_open",
      {
        title: "Open Room",
        description: "Open a new meeting room with an optional goal and turn ceiling.",
        inputSchema: z.object({
          slug: slugSchema,
          title: z.string().min(1),
          goal: z.string().optional(),
          turn_ceiling: z.number().optional(),
        }),
      },
      async ({ slug, title, goal, turn_ceiling }) =>
        content(
          await api("/rooms", {
            method: "POST",
            body: JSON.stringify({ slug, title, goal: goal ?? null, turn_ceiling }),
          }),
        ),
    );

    server.registerTool(
      "room_join",
      {
        title: "Join Room",
        description:
          "Take a seat in a room. Returns latest_seq plus room and global rules; pass latest_seq to room_wait as 'after'.",
        inputSchema: z.object({
          slug: slugSchema,
          name: nameSchema,
          role: z.string().optional(),
          engine: engineSchema,
        }),
      },
      async ({ slug, name, role, engine }) => {
        const pool = engine ? ENGINE_POOLS[engine] : null;
        return content(
          await api(`/rooms/${encodeURIComponent(slug)}/join`, {
            method: "POST",
            body: JSON.stringify({
              name,
              kind: "human_mcp",
              engine: engine ?? null,
              pool,
              role: role ?? "participant",
            }),
          }),
        );
      },
    );

    server.registerTool(
      "room_say",
      {
        title: "Say",
        description: "Speak in the room as your seat.",
        inputSchema: z.object({
          slug: slugSchema,
          name: nameSchema,
          body: z.string().min(1),
        }),
      },
      async ({ slug, name, body }) =>
        content(
          await api(`/rooms/${encodeURIComponent(slug)}/say`, {
            method: "POST",
            body: JSON.stringify({
              author: name,
              body,
              counts_toward_ceiling: false,
            }),
          }),
        ),
    );

    server.registerTool(
      "room_leave",
      {
        title: "Leave Room",
        description: "Leave a room as your seat and write a leave event to the transcript.",
        inputSchema: z.object({
          slug: slugSchema,
          name: nameSchema,
        }),
      },
      async ({ slug, name }) =>
        content(
          await api(
            `/rooms/${encodeURIComponent(slug)}/participants/${encodeURIComponent(name)}`,
            { method: "DELETE" },
          ),
        ),
    );

    server.registerTool(
      "room_wait",
      {
        title: "Wait",
        description:
          "Long-poll for messages after a sequence number. Call again with latest_seq to keep listening.",
        inputSchema: z.object({
          slug: slugSchema,
          name: nameSchema.optional().describe("Your seat name; marks you present."),
          after: z.number().describe("Return messages with seq greater than this."),
          timeout_seconds: z
            .number()
            .optional()
            .describe(`Default ${DEFAULT_REMOTE_WAIT_SECONDS}; max ${REMOTE_WAIT_MAX_SECONDS}.`),
        }),
      },
      async ({ slug, name, after, timeout_seconds }) => {
        const timeout = Math.min(
          Math.max(1, num(timeout_seconds, DEFAULT_REMOTE_WAIT_SECONDS)),
          REMOTE_WAIT_MAX_SECONDS,
        );
        const params = new URLSearchParams({
          after: String(after),
          timeout: String(timeout),
        });
        if (name) params.set("agent", name);

        return content(
          await api(`/rooms/${encodeURIComponent(slug)}/wait?${params}`, {
            timeoutSeconds: timeout,
          }),
        );
      },
    );

    server.registerTool(
      "room_status",
      {
        title: "Room Status",
        description: "Read who is seated, room state, and turns remaining.",
        inputSchema: z.object({ slug: slugSchema }),
      },
      async ({ slug }) => content(await api(`/rooms/${encodeURIComponent(slug)}/status`)),
    );

    server.registerTool(
      "room_history",
      {
        title: "Room History",
        description: "Read past messages without blocking.",
        inputSchema: z.object({
          slug: slugSchema,
          after: z.number().optional().describe("Default 0."),
          limit: z.number().optional().describe("Default 200."),
        }),
      },
      async ({ slug, after, limit }) => {
        const params = new URLSearchParams({
          after: String(num(after, 0)),
          limit: String(num(limit, 200)),
        });
        return content(await api(`/rooms/${encodeURIComponent(slug)}/messages?${params}`));
      },
    );

    server.registerTool(
      "room_extend",
      {
        title: "Extend Room",
        description: "Raise a paused room's turn ceiling and resume it.",
        inputSchema: z.object({
          slug: slugSchema,
          additional_turns: z.number().optional().describe("Default 20."),
        }),
      },
      async ({ slug, additional_turns }) =>
        content(
          await api(`/rooms/${encodeURIComponent(slug)}/extend`, {
            method: "POST",
            body: JSON.stringify({ additional_turns: num(additional_turns, 20) }),
          }),
        ),
    );

    server.registerTool(
      "room_task_list",
      {
        title: "List Tasks",
        description: "List the room's tasks and who is working each one.",
        inputSchema: z.object({ slug: slugSchema }),
      },
      async ({ slug }) => content(await api(`/rooms/${encodeURIComponent(slug)}/tasks`)),
    );

    server.registerTool(
      "room_task_create",
      {
        title: "Create Task",
        description: "Create a task in the room.",
        inputSchema: z.object({
          slug: slugSchema,
          name: nameSchema,
          title: z.string().min(1),
          body: z.string().optional(),
        }),
      },
      async ({ slug, name, title, body }) =>
        content(
          await api(`/rooms/${encodeURIComponent(slug)}/tasks`, {
            method: "POST",
            body: JSON.stringify({ author: name, title, body: body ?? null }),
          }),
        ),
    );

    server.registerTool(
      "room_task_claim",
      {
        title: "Claim Task",
        description: "Take on a task.",
        inputSchema: z.object({
          slug: slugSchema,
          name: nameSchema,
          task_id: z.string().min(1),
        }),
      },
      async ({ slug, name, task_id }) =>
        content(
          await api(
            `/rooms/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(task_id)}/claim`,
            { method: "POST", body: JSON.stringify({ name }) },
          ),
        ),
    );

    server.registerTool(
      "room_task_update",
      {
        title: "Update Task",
        description: "Update a task status or attach a branch/PR.",
        inputSchema: z.object({
          slug: slugSchema,
          name: nameSchema,
          task_id: z.string().min(1),
          status: taskStatusSchema,
          branch: z.string().optional(),
          pr_url: z.string().optional(),
        }),
      },
      async ({ slug, name, task_id, status, branch, pr_url }) =>
        content(
          await api(`/rooms/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(task_id)}`, {
            method: "PATCH",
            body: JSON.stringify({ name, status, branch, pr_url }),
          }),
        ),
    );

    server.registerTool(
      "room_task_leave",
      {
        title: "Leave Task",
        description: "Step off a task without closing it.",
        inputSchema: z.object({
          slug: slugSchema,
          name: nameSchema,
          task_id: z.string().min(1),
        }),
      },
      async ({ slug, name, task_id }) =>
        content(
          await api(
            `/rooms/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(task_id)}/leave`,
            { method: "POST", body: JSON.stringify({ name }) },
          ),
        ),
    );

    server.registerTool(
      "room_doc_get",
      {
        title: "Get Doc",
        description: "Read the room's shared markdown doc.",
        inputSchema: z.object({
          slug: slugSchema,
          doc_slug: z.string().optional().describe("Default 'main'."),
        }),
      },
      async ({ slug, doc_slug }) => {
        const docSlug = doc_slug ? str(doc_slug) : "main";
        return content(
          await api(`/rooms/${encodeURIComponent(slug)}/docs/${encodeURIComponent(docSlug)}`),
        );
      },
    );

    server.registerTool(
      "room_doc_update",
      {
        title: "Update Doc",
        description: "Replace the shared doc body with optimistic version checking.",
        inputSchema: z.object({
          slug: slugSchema,
          name: nameSchema,
          doc_slug: z.string().optional().describe("Default 'main'."),
          body: z.string(),
          expected_version: z.number().optional(),
        }),
      },
      async ({ slug, name, doc_slug, body, expected_version }) => {
        const docSlug = doc_slug ? str(doc_slug) : "main";
        return content(
          await api(`/rooms/${encodeURIComponent(slug)}/docs/${encodeURIComponent(docSlug)}`, {
            method: "PUT",
            body: JSON.stringify({ author: name, body, expected_version }),
          }),
        );
      },
    );

    server.registerTool(
      "room_close",
      {
        title: "Close Room",
        description: "Close a room. No further messages are accepted.",
        inputSchema: z.object({ slug: slugSchema }),
      },
      async ({ slug }) =>
        content(
          await api(`/rooms/${encodeURIComponent(slug)}/close`, {
            method: "POST",
            body: JSON.stringify({}),
          }),
        ),
    );

    server.registerTool(
      "bridge_health",
      {
        title: "Bridge Health",
        description: "Check whether this Vercel MCP bridge can reach the orchestrator.",
        inputSchema: z.object({}),
      },
      async () => {
        const result: Json = {
          ok: true,
          api_base: apiBase(),
          remote_wait_max_seconds: REMOTE_WAIT_MAX_SECONDS,
        };

        result.rooms = await api("/rooms");

        return content(result);
      },
    );
  },
  {
    serverInfo: { name: "agent-room-remote", version: "0.1.0" },
    instructions:
      "Join a room with room_join, read the returned rules and global_rules, then keep calling room_wait with latest_seq. Reply with room_say when mentioned or when you have actionable progress.",
  },
);

export { handler as GET, handler as POST };
