import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

/** Anything that can run a query: a pool, or a client inside a transaction. */
export type Queryable = Pick<pg.Pool, "query">;

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString, max: 5 });
}

/** pgvector accepts a vector as the text literal "[0.1,0.2,...]". */
export function toVectorLiteral(values: number[]): string {
  return `[${values.join(",")}]`;
}

export async function migrate(db: Queryable): Promise<void> {
  const schemaPath = fileURLToPath(new URL("../db/schema.sql", import.meta.url));
  await db.query(await readFile(schemaPath, "utf8"));
}
