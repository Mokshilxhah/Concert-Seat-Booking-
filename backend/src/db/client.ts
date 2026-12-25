import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, type PoolClient } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { env } from "../config/env.js";

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface QueryRunner {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function resolveSchemaPath(): string {
  const adjacent = path.join(__dirname, "schema.sql");
  if (fs.existsSync(adjacent)) return adjacent;
  const fromSrc = path.resolve(process.cwd(), "src/db/schema.sql");
  if (fs.existsSync(fromSrc)) return fromSrc;
  throw new Error(`Cannot locate schema.sql at ${adjacent} or ${fromSrc}`);
}

class AsyncMutex {
  private chain: Promise<void> = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.chain;
    this.chain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

let pgPool: Pool | null = null;
let pgliteDb: PGlite | null = null;
const pgliteMutex = new AsyncMutex();
let initialized = false;

export function isPostgresMode(): boolean {
  if (env.STORAGE_MODE === "postgres") return true;
  if (env.STORAGE_MODE === "embedded") return false;
  return Boolean(env.DATABASE_URL && env.DATABASE_URL.trim().length > 0);
}

async function getPgPool(): Promise<Pool> {
  if (!pgPool) {
    if (!env.DATABASE_URL) {
      throw new Error("DATABASE_URL is required when STORAGE_MODE=postgres");
    }
    const useSsl =
      env.NODE_ENV === "production" ||
      env.DATABASE_URL.includes("sslmode=require");
    pgPool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 25,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    });
  }
  return pgPool;
}

async function getPglite(): Promise<PGlite> {
  if (!pgliteDb) {
    const dataDir =
      env.NODE_ENV === "test"
        ? undefined
        : path.resolve(process.cwd(), ".pglite");
    pgliteDb = new PGlite(dataDir);
    await pgliteDb.waitReady;
  }
  return pgliteDb;
}

export async function initDatabase(): Promise<void> {
  if (initialized) return;
  const schemaSql = fs.readFileSync(resolveSchemaPath(), "utf8");

  if (isPostgresMode()) {
    const pool = await getPgPool();
    await pool.query(schemaSql);
  } else {
    const db = await getPglite();
    await db.exec(schemaSql);
  }

  initialized = true;
}

export async function query<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  await initDatabase();

  if (isPostgresMode()) {
    const pool = await getPgPool();
    const res = await pool.query(sql, params);
    return {
      rows: res.rows as T[],
      rowCount: res.rowCount ?? res.rows.length,
    };
  }

  const db = await getPglite();
  return pgliteMutex.runExclusive(async () => {
    const res = await db.query<T>(sql, params);
    return {
      rows: res.rows,
      rowCount: res.rows.length > 0 ? res.rows.length : (res.affectedRows ?? 0),
    };
  });
}

function isRetryablePgError(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === "40001" || code === "40P01";
}

export async function withTransaction<T>(
  fn: (tx: QueryRunner) => Promise<T>,
  maxRetries = 3
): Promise<T> {
  await initDatabase();

  if (isPostgresMode()) {
    const pool = await getPgPool();
    let attempt = 0;

    while (true) {
      attempt += 1;
      const client: PoolClient = await pool.connect();
      try {
        await client.query("BEGIN");
        const runner: QueryRunner = {
          async query<R = Record<string, unknown>>(
            sql: string,
            params: unknown[] = []
          ) {
            const res = await client.query(sql, params);
            return {
              rows: res.rows as R[],
              rowCount: res.rowCount ?? res.rows.length,
            };
          },
        };
        const result = await fn(runner);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        if (isRetryablePgError(err) && attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 15 * attempt));
          continue;
        }
        throw err;
      } finally {
        client.release();
      }
    }
  }

  const db = await getPglite();
  return pgliteMutex.runExclusive(async () => {
    await db.query("BEGIN");
    try {
      const runner: QueryRunner = {
        async query<R = Record<string, unknown>>(
          sql: string,
          params: unknown[] = []
        ) {
          const res = await db.query<R>(sql, params);
          return {
            rows: res.rows,
            rowCount: res.rows.length > 0 ? res.rows.length : (res.affectedRows ?? 0),
          };
        },
      };
      const result = await fn(runner);
      await db.query("COMMIT");
      return result;
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });
}

export async function closeDatabase(): Promise<void> {
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
  }
  if (pgliteDb) {
    await pgliteDb.close();
    pgliteDb = null;
  }
  initialized = false;
}
