import { config as loadDotenv } from "dotenv";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

loadDotenv({ path: join(projectRoot, ".env"), quiet: true });

function int(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  projectRoot,
  databaseUrl:
    process.env.DATABASE_URL ?? "postgres://agentroom:agentroom@localhost:5437/agentroom",
  orchestratorPort: int(process.env.ORCHESTRATOR_PORT, 8093),
  orchestratorUrl: process.env.ORCHESTRATOR_URL ?? "http://127.0.0.1:8093",
  /** Upper bound for a single long-poll, kept under common 60s client timeouts. */
  roomWaitMaxSeconds: int(process.env.ROOM_WAIT_MAX_SECONDS, 55),
  /**
   * Directory the /media/* route serves, so local images and
   * videos show up inline in the chat. Defaults to ./media; override with
   * AGENT_ROOM_MEDIA_ROOT.
   * Files outside this root are never served — the route resolves and re-checks.
   */
  mediaRoot:
    process.env.AGENT_ROOM_MEDIA_ROOT ??
    join(projectRoot, "media"),
} as const;
