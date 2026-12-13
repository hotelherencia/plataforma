import pg from 'pg';

// Las columnas DATE se leen como texto 'AAAA-MM-DD' para evitar
// desfases de zona horaria al convertirlas a objetos Date.
pg.types.setTypeParser(1082, (value) => value);

let pool = null;

export function getPool() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('Falta la variable DATABASE_URL (ver .env.example).');
    }
    pool = new pg.Pool({
      connectionString,
      max: 10,
      ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    pool.on('error', (err) => console.error('[db] Error en una conexión inactiva:', err.message));
  }
  return pool;
}

export function query(text, params) {
  return getPool().query(text, params);
}

/** Ejecuta fn(client) dentro de una transacción. Si fn lanza un error, se revierte todo. */
export async function tx(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
