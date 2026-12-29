import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";
import { closePool, pool } from "../db.js";

const sql = readFileSync(join(config.projectRoot, "db", "schema.sql"), "utf8");

try {
  await pool.query(sql);
  console.log("schema applied to", config.databaseUrl.replace(/:[^:@]+@/, ":***@"));
} catch (err) {
  console.error("migration failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await closePool();
}
