// ==========================================================================
// Reservas: disponibilidad, creación con reglas de negocio y cancelación.
// Todas las reglas se validan aquí, en el servidor.
// ==========================================================================
import { randomInt } from 'node:crypto';
import { query, tx } from '../db.js';
import { isValidRut, normalizeRut } from '../../public/js/rut.js';
import { todayInChile, isISODate, diffDays } from './dates.js';

export const RULES = Object.freeze({
  maxRoomsPerGuest: 2, // por RUT o correo, sumando reservas activas
  maxNights: 30,
  maxAdvanceDays: 365,
  maxGuests: 20,
});

// Clave del candado de Postgres que serializa la creación de reservas.
const BOOKING_LOCK_KEY = 74_201_751;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[0-9\s\-()]{8,20}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I

export class BookingError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'BookingError';
    this.code = code; // INVALID | SOLD_OUT | LIMIT_REACHED | NOT_FOUND
    this.details = details;
  }
}

const invalid = (errors, message = 'Revisa los datos marcados.') =>
  new BookingError('INVALID', message, { errors });

/* ------------------------------------------------------------------ */
/* Fechas                                                              */
/* ------------------------------------------------------------------ */

/** Valida llegada/salida. Devuelve la cantidad de noches o lanza INVALID. */
export function validateStay(llegada, salida, today = todayInChile()) {
  if (!isISODate(llegada)) throw invalid({ llegada: 'Elige una fecha de llegada válida.' });
  if (!isISODate(salida)) throw invalid({ salida: 'Elige una fecha de salida válida.' });
  if (llegada < today) throw invalid({ llegada: 'La llegada debe ser desde hoy en adelante.' });
  if (diffDays(today, llegada) > RULES.maxAdvanceDays) {
    throw invalid({ llegada: `Puedes reservar con hasta ${RULES.maxAdvanceDays} días de anticipación.` });
  }
  const nights = diffDays(llegada, salida);
  if (nights < 1) throw invalid({ salida: 'La salida debe ser posterior a la llegada.' });
  if (nights > RULES.maxNights) {
    throw invalid({ salida: `La estadía puede ser de hasta ${RULES.maxNights} noches. Para más, escríbenos.` });
  }
  return nights;
}

/* ------------------------------------------------------------------ */
/* Disponibilidad                                                      */
/* ------------------------------------------------------------------ */

// Ocupación por tipo y por noche: reservas del sitio (confirmadas) + reservas por
// otros canales (tabla blocks, columna blocked).
// El inventario (total_rooms) es la cantidad de piezas activas de cada tipo.
const OCCUPANCY_SQL = `
  WITH nights AS (
    SELECT d::date AS night
    FROM generate_series($1::date, $2::date - 1, interval '1 day') AS d
  )
  SELECT rt.slug, rt.name, rt.max_guests, rt.sort, n.night,
    (SELECT count(*) FROM rooms r WHERE r.room_type = rt.slug AND r.active)::int AS total_rooms,
    COALESCE((
      SELECT SUM(bi.quantity)
      FROM booking_items bi
      JOIN bookings b ON b.id = bi.booking_id
      WHERE bi.room_type = rt.slug
        AND b.status = 'confirmed'
        AND b.check_in <= n.night AND b.check_out > n.night
    ), 0)::int AS booked,
    COALESCE((
      SELECT SUM(bl.quantity)
      FROM blocks bl
      WHERE bl.room_type = rt.slug
        AND bl.start_date <= n.night AND bl.end_date > n.night
    ), 0)::int AS blocked
  FROM room_types rt
  CROSS JOIN nights n
  ORDER BY rt.sort, n.night`;

/** Ocupación noche a noche para el rango [desde, hasta). */
export async function getOccupancy(desde, hasta, db = { query }) {
  const { rows } = await db.query(OCCUPANCY_SQL, [desde, hasta]);
  return rows.map((r) => ({ ...r, available: r.total_rooms - r.booked - r.blocked }));
}

/** Habitaciones libres por tipo durante TODA la estadía (mínimo entre noches). */
async function availabilityByType(db, llegada, salida) {
  const rows = await getOccupancy(llegada, salida, db);
  const byType = new Map();
  for (const r of rows) {
    const current = byType.get(r.slug);
    if (!current) {
      byType.set(r.slug, { slug: r.slug, nombre: r.name, capacidad: r.max_guests, disponibles: r.available });
    } else {
      current.disponibles = Math.min(current.disponibles, r.available);
    }
  }
  return [...byType.values()].map((t) => ({ ...t, disponibles: Math.max(0, t.disponibles) }));
}

export async function getAvailability(llegada, salida, { today = todayInChile() } = {}) {
  const noches = validateStay(llegada, salida, today);
  const tipos = await availabilityByType({ query }, llegada, salida);
  return { llegada, salida, noches, tipos };
}

/* ------------------------------------------------------------------ */
/* Validación de una solicitud de reserva                              */
/* ------------------------------------------------------------------ */

function parseRooms(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rooms = {};
  for (const [slug, value] of Object.entries(raw)) {
    const qty = Number(value);
    if (!Number.isInteger(qty) || qty < 0 || qty > RULES.maxRoomsPerGuest) return null;
    if (qty > 0) rooms[slug] = qty;
  }
  return rooms;
}

const clean = (value, max) => String(value ?? '').trim().slice(0, max);

export function validateBookingInput(input, today = todayInChile()) {
  const data = input && typeof input === 'object' ? input : {};
  const errors = {};

  let noches = 0;
  try {
    noches = validateStay(data.llegada, data.salida, today);
  } catch (err) {
    if (err instanceof BookingError) Object.assign(errors, err.details.errors);
    else throw err;
  }

  const huespedes = Number(data.huespedes);
  if (!Number.isInteger(huespedes) || huespedes < 1 || huespedes > RULES.maxGuests) {
    errors.huespedes = 'Indica cuántos huéspedes serán (1 o más).';
  }

  const habitaciones = parseRooms(data.habitaciones);
  const totalRooms = habitaciones ? Object.values(habitaciones).reduce((a, b) => a + b, 0) : 0;
  if (!habitaciones || totalRooms < 1) {
    errors.habitaciones = 'Elige al menos una habitación.';
  } else if (totalRooms > RULES.maxRoomsPerGuest) {
    errors.habitaciones = `Puedes reservar hasta ${RULES.maxRoomsPerGuest} habitaciones.`;
  }

  const nombre = clean(data.nombre, 120);
  if (nombre.length < 3) errors.nombre = 'Escribe tu nombre completo.';

  // Acompañantes: el nombre completo de los huéspedes 2…N (el titular es el huésped 1).
  let acompanantes = [];
  if (!errors.huespedes) {
    const raw = data.acompanantes ?? (huespedes === 1 ? [] : null);
    if (!Array.isArray(raw) || raw.length !== huespedes - 1) {
      errors.acompanantes = 'Escribe el nombre completo de cada acompañante.';
    } else {
      acompanantes = raw.map((value) => clean(typeof value === 'string' ? value.replace(/\s+/g, ' ') : '', 120));
      acompanantes.forEach((name, i) => {
        if (name.length < 3) errors[`acompanante_${i + 2}`] = `Escribe el nombre completo del huésped ${i + 2}.`;
      });
    }
  }

  const rut = normalizeRut(data.rut);
  if (!isValidRut(rut)) errors.rut = 'Ingresa un RUT válido, por ejemplo 12.345.678-5.';

  const correo = clean(data.correo, 254).toLowerCase();
  if (!EMAIL_RE.test(correo)) errors.correo = 'Ingresa un correo válido, por ejemplo nombre@correo.cl.';

  const telefono = clean(data.telefono, 20);
  if (!PHONE_RE.test(telefono)) errors.telefono = 'Ingresa un teléfono válido, por ejemplo +56 9 1234 5678.';

  const comentarios = clean(data.comentarios, 1500);

  if (data.acepta !== true) errors.acepta = 'Debes aceptar el uso de tus datos para la reserva.';

  if (Object.keys(errors).length) throw invalid(errors);

  return {
    llegada: data.llegada,
    salida: data.salida,
    noches,
    huespedes,
    habitaciones,
    totalRooms,
    nombre,
    acompanantes,
    rut,
    correo,
    telefono,
    comentarios: comentarios || null,
  };
}

/* ------------------------------------------------------------------ */
/* Crear reserva                                                       */
/* ------------------------------------------------------------------ */

function newCode() {
  let code = 'HH-';
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** Habitaciones activas (estadía no terminada, no canceladas) de un RUT o correo. */
async function activeRoomsFor(db, rut, correo, today) {
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(bi.quantity), 0)::int AS rooms
     FROM bookings b
     JOIN booking_items bi ON bi.booking_id = b.id
     WHERE b.status = 'confirmed'
       AND b.check_out > $3::date
       AND (b.rut = $1 OR b.email = $2)`,
    [rut, correo, today]
  );
  return rows[0].rooms;
}

/**
 * Crea una reserva confirmada si hay disponibilidad y el RUT/correo no supera el límite.
 * Todo ocurre en una transacción serializada con un candado de Postgres, así dos
 * solicitudes simultáneas no pueden tomar la misma última habitación.
 */
export async function createBooking(input, { today = todayInChile() } = {}) {
  if (input && typeof input === 'object' && String(input.website ?? '').trim() !== '') {
    // Campo trampa completado: casi seguro un bot.
    throw new BookingError('INVALID', 'No pudimos procesar la solicitud.', { errors: {} });
  }

  const req = validateBookingInput(input, today);

  return tx(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [BOOKING_LOCK_KEY]);

    const tipos = await availabilityByType(client, req.llegada, req.salida);
    const bySlug = new Map(tipos.map((t) => [t.slug, t]));

    // ¿Existen los tipos pedidos y hay cupo en todas las noches?
    for (const [slug, qty] of Object.entries(req.habitaciones)) {
      const tipo = bySlug.get(slug);
      if (!tipo) throw invalid({ habitaciones: 'Uno de los tipos de habitación no existe.' });
      if (qty > tipo.disponibles) {
        throw new BookingError(
          'SOLD_OUT',
          tipo.disponibles === 0
            ? `La ${tipo.nombre} ya no tiene disponibilidad para esas fechas.`
            : `De la ${tipo.nombre} solo queda${tipo.disponibles === 1 ? '' : 'n'} ${tipo.disponibles} para esas fechas.`,
          { tipos }
        );
      }
    }

    // ¿Las habitaciones elegidas alcanzan para todos los huéspedes?
    const capacity = Object.entries(req.habitaciones)
      .reduce((sum, [slug, qty]) => sum + qty * bySlug.get(slug).capacidad, 0);
    if (capacity < req.huespedes) {
      throw invalid({
        huespedes: `Las habitaciones elegidas reciben hasta ${capacity} persona${capacity === 1 ? '' : 's'} y son ${req.huespedes} huéspedes.`,
      });
    }

    // Límite: máximo 2 habitaciones activas por RUT o correo.
    const active = await activeRoomsFor(client, req.rut, req.correo, today);
    if (active + req.totalRooms > RULES.maxRoomsPerGuest) {
      const restantes = Math.max(0, RULES.maxRoomsPerGuest - active);
      throw new BookingError(
        'LIMIT_REACHED',
        restantes === 0
          ? `Este RUT o correo ya tiene ${RULES.maxRoomsPerGuest} habitaciones reservadas, el máximo permitido. Podrás reservar de nuevo cuando termine o se cancele una de tus estadías.`
          : `Este RUT o correo ya tiene ${active} habitación reservada; solo puedes sumar ${restantes} más.`,
        { activas: active, restantes }
      );
    }

    // Insertar con un código único (reintenta si choca, algo muy improbable).
    let booking = null;
    for (let attempt = 0; attempt < 5 && !booking; attempt++) {
      const { rows } = await client.query(
        `INSERT INTO bookings (code, check_in, check_out, guests, full_name, companions, rut, email, phone, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (code) DO NOTHING
         RETURNING id, code, check_in, check_out, guests, full_name, companions, rut, email, phone, notes, created_at`,
        [newCode(), req.llegada, req.salida, req.huespedes, req.nombre, req.acompanantes, req.rut, req.correo, req.telefono, req.comentarios]
      );
      booking = rows[0] ?? null;
    }
    if (!booking) throw new Error('No se pudo generar un código de reserva único.');

    const items = [];
    for (const [slug, qty] of Object.entries(req.habitaciones)) {
      await client.query(
        'INSERT INTO booking_items (booking_id, room_type, quantity) VALUES ($1, $2, $3)',
        [booking.id, slug, qty]
      );
      items.push({ slug, nombre: bySlug.get(slug).nombre, cantidad: qty });
    }

    return { ...booking, nights: req.noches, items };
  });
}

/* ------------------------------------------------------------------ */
/* Cancelar                                                            */
/* ------------------------------------------------------------------ */

/** Cancela la reserva y libera sus piezas asignadas. */
export async function cancelBooking(id) {
  return tx(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [BOOKING_LOCK_KEY]);
    const { rows } = await client.query(
      `UPDATE bookings SET status = 'cancelled', cancelled_at = now()
       WHERE id = $1 AND status = 'confirmed'
       RETURNING id, code`,
      [id]
    );
    if (!rows[0]) throw new BookingError('NOT_FOUND', 'La reserva no existe o ya estaba cancelada.');
    await client.query('DELETE FROM room_assignments WHERE booking_id = $1', [id]);
    return rows[0];
  });
}

