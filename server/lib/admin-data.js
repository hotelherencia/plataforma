// ==========================================================================
// Datos del panel de recepción: inventario y reservas por otros canales
// (tabla blocks). La lista de reservas está en rooms.js (listStays).
// ==========================================================================
import { query, tx } from '../db.js';
import { BookingError, getOccupancy } from './bookings.js';
import { todayInChile, isISODate, diffDays, formatDate } from './dates.js';
import { CHANNELS } from './channels.js';
import { assignRoomIn } from './rooms.js';

const BOOKING_LOCK_KEY = 74_201_751; // el mismo candado que usan las reservas

/* ------------------------------------------------------------------ */
/* Inventario                                                          */
/* ------------------------------------------------------------------ */

/** Tipos con su inventario: la cantidad de piezas activas de cada uno. */
export async function listRoomTypes() {
  const { rows } = await query(
    `SELECT rt.slug, rt.name, rt.max_guests,
       count(r.id) FILTER (WHERE r.active)::int AS total_rooms
     FROM room_types rt LEFT JOIN rooms r ON r.room_type = rt.slug
     GROUP BY rt.slug ORDER BY rt.sort`
  );
  return rows;
}

/** Cambia cuántas personas recibe cada habitación de un tipo. */
export async function updateRoomType(slug, { maxGuests }) {
  const guests = Number(maxGuests);
  if (!Number.isInteger(guests) || guests < 1 || guests > 10) {
    throw new BookingError('INVALID', 'La capacidad debe ser un número entre 1 y 10 personas.');
  }
  const { rowCount } = await query('UPDATE room_types SET max_guests = $2 WHERE slug = $1', [slug, guests]);
  if (!rowCount) throw new BookingError('NOT_FOUND', 'Ese tipo de habitación no existe.');
}

/* ------------------------------------------------------------------ */
/* Reservas por otros canales (tabla blocks)                           */
/* ------------------------------------------------------------------ */

/**
 * Registra una reserva por otro canal. Se vende por tipo y cantidad o, con `pieza` (su
 * número), esa pieza: entonces el tipo es el de la pieza, la cantidad es 1 y queda asignada
 * en la misma transacción (si no se puede asignar, no se registra nada).
 */
export async function createBlock({ canal, roomType, desde, hasta, cantidad, nota, pieza = '' }, { today = todayInChile() } = {}) {
  const qty = pieza ? 1 : Number(cantidad);
  if (!Object.hasOwn(CHANNELS, String(canal ?? ''))) throw new BookingError('INVALID', 'Elige el canal de venta.');
  if (!isISODate(desde) || !isISODate(hasta)) throw new BookingError('INVALID', 'Indica fechas válidas.');
  if (desde < today) throw new BookingError('INVALID', 'La reserva debe empezar desde hoy en adelante.');
  if (diffDays(desde, hasta) < 1) throw new BookingError('INVALID', '"Hasta" debe ser posterior a "Desde" (es el día de salida).');
  if (diffDays(desde, hasta) > 366) throw new BookingError('INVALID', 'Una reserva por otro canal puede durar como máximo un año.');
  if (!Number.isInteger(qty) || qty < 1 || qty > 200) throw new BookingError('INVALID', 'La cantidad debe ser 1 o más.');

  return tx(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [BOOKING_LOCK_KEY]);
    let room = null;
    if (pieza) {
      const { rows } = await client.query('SELECT id, room_type, active FROM rooms WHERE number = $1', [String(pieza)]);
      room = rows[0];
      if (!room || !room.active) throw new BookingError('INVALID', 'La pieza no existe o está fuera de servicio.');
    }
    const type = room ? room.room_type : roomType;
    const nights = (await getOccupancy(desde, hasta, client)).filter((r) => r.slug === type);
    if (!nights.length) throw new BookingError('INVALID', 'Ese tipo de habitación no existe.');
    const short = nights.find((r) => r.available < qty);
    if (short) {
      throw new BookingError(
        'INVALID',
        `${nights[0].name}: el ${formatDate(short.night)} quedan ${Math.max(0, short.available)} libres y quieres registrar ${qty}.${room ? ' Revisa las reservas sin pieza asignada.' : ''}`
      );
    }
    const { rows: [block] } = await client.query(
      'INSERT INTO blocks (channel, room_type, start_date, end_date, quantity, note) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [canal, type, desde, hasta, qty, String(nota ?? '').trim().slice(0, 200) || null]
    );
    if (room) await assignRoomIn(client, { kind: 'block', id: block.id, roomId: room.id }, { today });
  });
}

export async function deleteBlock(id) {
  const { rowCount } = await query('DELETE FROM blocks WHERE id = $1', [id]);
  if (!rowCount) throw new BookingError('NOT_FOUND', 'Esa reserva por otro canal no existe.');
}
