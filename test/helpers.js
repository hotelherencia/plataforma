// Utilidades de test: usa SIEMPRE la base de prueba, nunca la de desarrollo, y no envía correos.
import { inflateSync } from 'node:zlib';
import { computeDv } from '../public/js/rut.js';

if (!process.env.TEST_DATABASE_URL) {
  throw new Error('Falta TEST_DATABASE_URL (ver .env.example).');
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
// Nunca se envían correos reales, aunque .env tenga un SMTP configurado: van a la consola.
process.env.SMTP_HOST = '';

const { query } = await import('../server/db.js');
const { applySchema } = await import('../server/setup-db.js');

export const TODAY = '2030-01-10';

export async function resetDb() {
  await applySchema();
  await query('TRUNCATE room_assignments, booking_items, bookings, blocks, rooms, shift_reports RESTART IDENTITY CASCADE');
  await query(`UPDATE room_types SET max_guests = CASE slug WHEN 'single' THEN 1 WHEN 'triple' THEN 3 WHEN 'matrimonial-plus' THEN 3 ELSE 2 END`);
  await applySchema(); // vuelve a cargar las 17 piezas provisionales (101–117, con 115–117 Triple)
}

/** Deja exactamente `total` piezas activas del tipo (agrega piezas si faltan). */
export async function setTotal(slug, total) {
  const { rows } = await query('SELECT id FROM rooms WHERE room_type = $1', [slug]);
  // Iniciales del tipo: matrimonial → XM0, matrimonial-plus → XMP0
  const prefix = slug.split('-').map((w) => w[0].toUpperCase()).join('');
  for (let i = rows.length; i < total; i++) {
    await query('INSERT INTO rooms (number, room_type) VALUES ($1, $2)', [`X${prefix}${i}`, slug]);
  }
  await query(
    `UPDATE rooms SET active = id IN (
       SELECT id FROM rooms WHERE room_type = $1 ORDER BY length(number), number LIMIT $2)
     WHERE room_type = $1`,
    [slug, total]
  );
}

/** id de la pieza con ese número. */
export async function roomId(number) {
  const { rows } = await query('SELECT id FROM rooms WHERE number = $1', [number]);
  return Number(rows[0].id);
}

/** RUT válido distinto para cada n. */
export function rutFor(n) {
  const body = String(10_000_000 + n);
  return body + computeDv(body);
}

/** Solicitud de reserva válida, con valores que se pueden sobrescribir. */
/** Nombres de los acompañantes (huéspedes 2…N) para una cantidad de huéspedes. */
export const companionsFor = (huespedes) =>
  Array.from({ length: Math.max(0, Number(huespedes) - 1) }, (_, i) => `Acompañante ${i + 2}`);

export function request(overrides = {}) {
  const huespedes = overrides.huespedes ?? 2;
  return {
    llegada: '2030-02-01',
    salida: '2030-02-03',
    huespedes,
    habitaciones: { doble: 1 },
    nombre: 'Ana Pérez',
    acompanantes: companionsFor(huespedes),
    rut: rutFor(1),
    correo: 'ana@correo.cl',
    telefono: '+56 9 1234 5678',
    comentarios: '',
    acepta: true,
    website: '',
    ...overrides,
  };
}

/** Inserta una reserva directamente (para estadías pasadas o en curso). */
export async function insertBooking({ checkIn, checkOut, rut, email, roomType = 'doble', quantity = 1, status = 'confirmed' }) {
  const { rows } = await query(
    `INSERT INTO bookings (code, check_in, check_out, guests, full_name, rut, email, phone, status)
     VALUES ('T-' || substr(md5(random()::text), 1, 8), $1, $2, 1, 'Test', $3, $4, '+56912345678', $5) RETURNING id`,
    [checkIn, checkOut, rut, email, status]
  );
  await query('INSERT INTO booking_items (booking_id, room_type, quantity) VALUES ($1, $2, $3)', [rows[0].id, roomType, quantity]);
  return rows[0].id;
}

/** Texto de un PDF creado con housekeepingPdf, una línea por cada texto escrito, y su cantidad de páginas. */
export function pdfText(pdf) {
  const raw = pdf.toString('latin1');
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(([, body]) => {
    const bytes = Buffer.from(body, 'latin1');
    try {
      return inflateSync(bytes).toString('latin1');
    } catch {
      return body; // sin comprimir
    }
  });
  // WinAnsi: igual a latin1, salvo algunos signos (Node 22 no los traduce con TextDecoder)
  const decode = (hex) => Buffer.from(hex, 'hex').toString('latin1').replaceAll('\x96', '–').replaceAll('\x85', '…');
  const lines = streams.flatMap((s) => [...s.matchAll(/\[((?:<[0-9a-f]*>|[-\d.\s])+)\] TJ/g)].map(([, parts]) =>
    [...parts.matchAll(/<([0-9a-f]*)>/g)].map(([, hex]) => decode(hex)).join('')));
  return { text: lines.join('\n'), pages: raw.match(/\/Type \/Page\b/g).length };
}
