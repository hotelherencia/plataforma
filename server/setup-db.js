// Crea o actualiza las tablas de reservas: npm run db:setup
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { query, closePool } from './db.js';

const schemaUrl = new URL('./schema.sql', import.meta.url);

export async function applySchema() {
  const sql = await readFile(schemaUrl, 'utf8');
  await query(sql);
}

// Solo se ejecuta al llamarlo directamente (no al importarlo desde los tests)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await applySchema();
    const { rows } = await query(
      `SELECT rt.slug, rt.name, rt.max_guests,
         count(r.id) FILTER (WHERE r.active)::int AS piezas_activas,
         string_agg(r.number, ', ' ORDER BY length(r.number), r.number) FILTER (WHERE r.active) AS numeros
       FROM room_types rt LEFT JOIN rooms r ON r.room_type = rt.slug
       GROUP BY rt.slug ORDER BY rt.sort`
    );
    console.log('Base de datos lista. Tipos de habitación y piezas:');
    console.table(rows);
  } catch (err) {
    console.error('No se pudo preparar la base de datos:', err.message);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
