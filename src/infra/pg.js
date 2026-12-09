import { readFileSync } from 'node:fs';
import pg from 'pg';

const { Pool } = pg;

let pool = null;

export function pgEnabled() {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getPgPool() {
  if (!pgEnabled()) return null;
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      // Tuned for 2C 2GiB ECS: keep connection overhead lean.
      max: Number(process.env.PG_POOL_MAX || 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
    pool.on('error', err => {
      console.error('[pg] unexpected pool error:', err.message);
    });
  }
  return pool;
}

export async function initPgSchema() {
  const client = getPgPool();
  if (!client) return { enabled: false };
  const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  const dims = Number(process.env.EMBEDDING_DIMENSIONS || 512);
  const adapted = dims === 512 ? sql : sql.replace(/vector\(512\)/g, `vector(${dims})`);
  await client.query(adapted);
  return { enabled: true, dimensions: dims };
}

export async function checkPgHealth() {
  if (!pgEnabled()) return { enabled: false, status: 'disabled' };
  try {
    const start = Date.now();
    await getPgPool().query('SELECT 1');
    return { enabled: true, status: 'ok', latencyMs: Date.now() - start };
  } catch (err) {
    return { enabled: true, status: 'error', error: err.message };
  }
}

export async function closePgPool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
