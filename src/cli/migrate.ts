import { config } from "../config.ts";
import { createPool, migrate } from "../db.ts";

const pool = createPool(config.DATABASE_URL);
try {
  await migrate(pool);
  console.log("Schema is up to date.");
} finally {
  await pool.end();
}
