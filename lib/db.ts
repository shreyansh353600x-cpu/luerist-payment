import { Pool, PoolClient, types } from 'pg';

// numeric -> number, bigint -> number, date -> 'YYYY-MM-DD' string
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));
types.setTypeParser(1082, (v) => v);

const g = globalThis as any;

function connString() {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING ||
    ''
  );
}

export function dbConfigured() {
  return !!connString();
}

export function pool(): Pool {
  if (!g.__luPool) {
    const cs = connString();
    if (!cs) throw new HttpError(503, 'Database is not connected yet. Add a Neon Postgres database to this Vercel project.');
    const local = /localhost|127\.0\.0\.1|host=\/tmp/.test(cs);
    g.__luPool = new Pool({
      connectionString: cs,
      max: 5,
      idleTimeoutMillis: 10000,
      ssl: local ? undefined : { rejectUnauthorized: false },
    });
  }
  return g.__luPool;
}

export type Q = { query: (text: string, params?: any[]) => Promise<any> };

export async function q<T = any>(text: string, params: any[] = [], c?: Q): Promise<T[]> {
  const r = await (c || pool()).query(text, params);
  return r.rows as T[];
}

export async function one<T = any>(text: string, params: any[] = [], c?: Q): Promise<T | null> {
  const rows = await q<T>(text, params, c);
  return rows[0] || null;
}

export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool().connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch {}
    throw e;
  } finally {
    c.release();
  }
}

export class HttpError extends Error {
  status: number;
  details?: any;
  constructor(status: number, message: string, details?: any) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const bad = (msg: string, details?: any) => new HttpError(400, msg, details);
export const forbidden = (msg = 'You do not have permission for this action') => new HttpError(403, msg);
export const notFound = (what = 'Record') => new HttpError(404, `${what} not found`);
