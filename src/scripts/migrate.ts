import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";
import { closePool, pool } from "../db.js";

const sql = ["schema.sql", "companies.sql"]
  .map((file) => readFileSync(join(config.projectRoot, "db", file), "utf8"))
  .join("\n");

try {
  await pool.query(sql);
  console.log("schema applied to", config.databaseUrl.replace(/:[^:@]+@/, ":***@"));
} catch (err) {
  console.error("migration failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await closePool();
}
