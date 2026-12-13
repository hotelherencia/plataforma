// ==========================================================================
// Piezas físicas y su asignación a reservas del sitio y por otros canales
// (tabla blocks) en el panel de recepción.
// El sitio sigue vendiendo por tipo: el número de pieza lo asigna recepción.
// ==========================================================================
import { query, tx } from '../db.js';
import { normalizeRut } from '../../public/js/rut.js';
import { BookingError, getOccupancy } from './bookings.js';
import { todayInChile, isISODate, diffDays, addDays, formatDate } from './dates.js';
import { CHANNELS } from './channels.js';

const LOCK_KEY = 74_201_751; // el mismo candado de todas las reservas
const lock = (client) => client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);

const invalid = (message) => new BookingError('INVALID', message);
const byNumber = (a, b) => String(a.number).localeCompare(String(b.number), 'es', { numeric: true });
const KINDS = new Set(['booking', 'block']);

// Estadías que ocupan una pieza: reservas confirmadas y por otros canales, con sus fechas.
const ROOM_STAYS = `
  room_stays AS (
    SELECT ra.room_id, b.check_in AS s, b.check_out AS e
    FROM room_assignments ra JOIN bookings b ON b.id = ra.booking_id
    WHERE b.status = 'confirmed'
    UNION ALL
    SELECT ra.room_id, bl.start_date, bl.end_date
    FROM room_assignments ra JOIN blocks bl ON bl.id = ra.block_id
  )`;

/* ------------------------------------------------------------------ */
/* Piezas                                                              */
/* ------------------------------------------------------------------ */

export async function listRooms() {
  const { rows } = await query(
    `SELECT r.id, r.number, r.room_type, r.active, rt.name AS type_name, rt.max_guests,
       (SELECT count(*) FROM room_assignments ra WHERE ra.room_id = r.id)::int AS uses
     FROM rooms r JOIN room_types rt ON rt.slug = r.room_type`
  );
  return rows.sort(byNumber);
}

function cleanNumber(value) {
  const number = String(value ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{1,10}$/.test(number)) {
    throw invalid('El número de pieza debe tener de 1 a 10 caracteres: letras, números o guion.');
  }
  return number;
}

async function ensureType(client, slug) {
  const { rows } = await client.query('SELECT slug FROM room_types WHERE slug = $1', [slug]);
  if (!rows[0]) throw invalid('Ese tipo de habitación no existe.');
}

const duplicate = (err, number) => {
  if (err.code === '23505') return invalid(`Ya existe la pieza ${number}.`);
  return err;
};

export async function createRoom({ number, roomType }) {
  const n = cleanNumber(number);
  return tx(async (client) => {
    await lock(client);
    await ensureType(client, roomType);
    try {
      const { rows } = await client.query(
        'INSERT INTO rooms (number, room_type) VALUES ($1, $2) RETURNING id, number, room_type, active',
        [n, roomType]
      );
      return rows[0];
    } catch (err) {
      throw duplicate(err, n);
    }
  });
}

/**
 * Antes de sacar una pieza del inventario de su tipo (desactivarla, cambiarla de
 * tipo o borrarla): no debe tener estadías futuras asignadas y el tipo no puede
 * quedar sobrevendido en ninguna noche.
 */
async function assertCanLeaveInventory(client, room, today) {
  const { rows: future } = await client.query(
    `SELECT COALESCE(b.code, NULLIF(bl.note, ''), 'una reserva por otro canal') AS label
     FROM room_assignments ra
     LEFT JOIN bookings b ON b.id = ra.booking_id AND b.status = 'confirmed'
     LEFT JOIN blocks bl ON bl.id = ra.block_id
     WHERE ra.room_id = $1 AND COALESCE(b.check_out, bl.end_date) > $2::date`,
    [room.id, today]
  );
  if (future.length) {
    throw invalid(`La pieza ${room.number} está asignada a ${future.map((f) => f.label).join(', ')}. Reasígnala primero desde Reservas.`);
  }
  if (!room.active) return;
  const nights = (await getOccupancy(today, addDays(today, 400), client)).filter((r) => r.slug === room.room_type);
  const worst = nights.reduce((max, r) => (r.booked + r.blocked > max.used ? { used: r.booked + r.blocked, night: r.night } : max), { used: 0 });
  const remaining = (nights[0]?.total_rooms ?? 0) - 1;
  if (worst.used > remaining) {
    throw invalid(
      `No se puede: el ${formatDate(worst.night)} hay ${worst.used} ${nights[0].name.toLowerCase()} ocupadas y quedarían ${remaining} piezas.`
    );
  }
}

export async function updateRoom(id, { number, roomType, active }, { today = todayInChile() } = {}) {
  const n = cleanNumber(number);
  const isActive = active === true || active === 'true' || active === 'on';
  return tx(async (client) => {
    await lock(client);
    const { rows } = await client.query('SELECT id, number, room_type, active FROM rooms WHERE id = $1', [id]);
    const room = rows[0];
    if (!room) throw new BookingError('NOT_FOUND', 'La pieza no existe.');
    await ensureType(client, roomType);
    if ((room.active && !isActive) || roomType !== room.room_type) {
      await assertCanLeaveInventory(client, room, today);
    }
    try {
      await client.query('UPDATE rooms SET number = $2, room_type = $3, active = $4 WHERE id = $1', [id, n, roomType, isActive]);
    } catch (err) {
      throw duplicate(err, n);
    }
  });
}

export async function deleteRoom(id, { today = todayInChile() } = {}) {
  return tx(async (client) => {
    await lock(client);
    const { rows } = await client.query(
      `SELECT r.id, r.number, r.room_type, r.active,
         (SELECT count(*) FROM room_assignments ra WHERE ra.room_id = r.id)::int AS uses
       FROM rooms r WHERE r.id = $1`,
      [id]
    );
    const room = rows[0];
    if (!room) throw new BookingError('NOT_FOUND', 'La pieza no existe.');
    if (room.uses > 0) {
      throw invalid(`La pieza ${room.number} tiene historial de asignaciones. Márcala "Fuera de servicio" en vez de eliminarla.`);
    }
    await assertCanLeaveInventory(client, room, today);
    await client.query('DELETE FROM rooms WHERE id = $1', [id]);
  });
}

/* ------------------------------------------------------------------ */
/* Estadías y piezas libres                                            */
/* ------------------------------------------------------------------ */

// Reservas del sitio (todas, también canceladas) y reservas por otros canales,
// una fila por tipo de habitación. Quien la usa filtra por s.status.
const STAYS_SQL = `
  SELECT s.kind, s.id, s.label, s.channel, s.status, s.guest, s.guests, s.companions, s.rut, s.email, s.phone, s.guest_notes,
         s.check_in, s.check_out, s.created_at, s.arrived_at, s.room_type, rt.name AS type_name, rt.sort, s.quantity,
    COALESCE((
      SELECT json_agg(json_build_object('assignmentId', ra.id, 'roomId', r.id, 'number', r.number) ORDER BY r.number)
      FROM room_assignments ra JOIN rooms r ON r.id = ra.room_id
      WHERE r.room_type = s.room_type
        AND (CASE WHEN s.kind = 'booking' THEN ra.booking_id ELSE ra.block_id END) = s.id
    ), '[]') AS assigned
  FROM (
    SELECT 'booking'::text AS kind, b.id, b.code AS label, NULL::text AS channel, b.status,
           b.full_name AS guest, b.guests, b.companions, b.rut, b.email, b.phone, b.notes AS guest_notes,
           b.check_in, b.check_out, b.created_at, b.arrived_at, bi.room_type, bi.quantity
    FROM bookings b JOIN booking_items bi ON bi.booking_id = b.id
    UNION ALL
    SELECT 'block', bl.id, NULLIF(bl.note, ''), bl.channel, 'confirmed',
           NULL, NULL, NULL::text[], NULL, NULL, NULL, NULL,
           bl.start_date, bl.end_date, bl.created_at, bl.arrived_at, bl.room_type, bl.quantity
    FROM blocks bl
  ) s
  JOIN room_types rt ON rt.slug = s.room_type`;

/** Agrupa las filas (una por tipo) en estadías con sus unidades. */
function groupStays(rows) {
  const stays = new Map();
  for (const r of rows) {
    const key = `${r.kind}:${r.id}`;
    if (!stays.has(key)) {
      stays.set(key, {
        // Reserva por otro canal: se identifica por su nota o, sin nota, por el canal
        kind: r.kind, id: Number(r.id), label: r.label ?? CHANNELS[r.channel], channel: r.channel, note: r.kind === 'block' ? r.label : null,
        status: r.status, guest: r.guest, guests: r.guests, companions: r.companions ?? [], rut: r.rut, email: r.email, phone: r.phone, guestNotes: r.guest_notes,
        checkIn: r.check_in, checkOut: r.check_out, nights: diffDays(r.check_in, r.check_out),
        createdAt: r.created_at, arrivedAt: r.arrived_at, units: [],
      });
    }
    const assigned = r.assigned.slice().sort(byNumber);
    stays.get(key).units.push({
      roomType: r.room_type, typeName: r.type_name, quantity: r.quantity, assigned,
      missing: Math.max(0, r.quantity - assigned.length),
    });
  }
  return [...stays.values()];
}

/** Estadías vigentes con llegada entre desde y hasta (incluye las que ya están en curso si desde = hoy). */
async function loadStays(client, { desde, hasta, today }) {
  const { rows } = await client.query(
    `${STAYS_SQL}
     WHERE s.status = 'confirmed'
       AND s.check_in <= $2::date AND s.check_out > $3::date AND (s.check_in >= $1::date OR $1::date <= $3::date)
     ORDER BY s.check_in, (s.check_out - s.check_in) DESC, s.created_at, rt.sort`,
    [desde, hasta, today]
  );
  return groupStays(rows);
}

async function loadStay(client, kind, id) {
  if (!KINDS.has(kind)) throw invalid('Estadía no válida.');
  const { rows } = await client.query(`${STAYS_SQL} WHERE s.status = 'confirmed' AND s.kind = $1 AND s.id = $2`, [kind, id]);
  return groupStays(rows)[0] ?? null;
}

/**
 * Piezas activas del tipo libres en TODAS las noches [checkIn, checkOut).
 * before/after: la pieza tiene una estadía que termina el día de llegada o
 * empieza el día de salida (sirve para elegir sin dejar huecos).
 */
export async function freeRooms(client, { roomType, checkIn, checkOut }) {
  const { rows } = await client.query(
    `WITH ${ROOM_STAYS}
     SELECT r.id, r.number,
       EXISTS (SELECT 1 FROM room_stays x WHERE x.room_id = r.id AND x.e = $2::date) AS before,
       EXISTS (SELECT 1 FROM room_stays x WHERE x.room_id = r.id AND x.s = $3::date) AS after
     FROM rooms r
     WHERE r.room_type = $1 AND r.active
       AND NOT EXISTS (SELECT 1 FROM room_stays x WHERE x.room_id = r.id AND x.s < $3::date AND x.e > $2::date)`,
    [roomType, checkIn, checkOut]
  );
  return rows.map((r) => ({ ...r, id: Number(r.id) })).sort(byNumber);
}

// Nombre visible del canal, para buscar "Booking.com" o "teléfono" (valores fijos de CHANNELS).
const CHANNEL_NAME_SQL = `CASE s.channel ${Object.entries(CHANNELS).map(([k, v]) => `WHEN '${k}' THEN '${v}'`).join(' ')} END`;

/**
 * Lista de la página Reservas: reservas del sitio y por otros canales juntas.
 *   ver:    'activas' (confirmadas, salida posterior a hoy) | 'todas' (también pasadas y canceladas)
 *   desde/hasta: llegadas del rango (opcional); si desde ≤ hoy incluye a los alojados
 *   origen: 'todos' | 'sitio' | 'otros'
 *   q:      código o nota, nombre, correo, canal o RUT (con o sin puntos)
 *   room:   número de pieza: solo las estadías que la tienen asignada (completas, con todas sus piezas)
 * Cada unidad sin pieza de una estadía activa trae las piezas libres (free).
 */
export async function listStays({ q = '', desde = '', hasta = '', ver = 'activas', origen = 'todos', room = '', today = todayInChile() } = {}) {
  const params = [];
  const where = [];
  let todayRef = null; // "hoy" se agrega como parámetro solo si algún filtro lo usa
  const T = () => (todayRef ??= `$${params.push(today)}::date`);
  if (ver !== 'todas') where.push(`s.status = 'confirmed' AND s.check_out > ${T()}`);
  if (isISODate(desde) && isISODate(hasta)) {
    const d = `$${params.push(desde)}::date`;
    const h = `$${params.push(hasta)}::date`;
    where.push(`s.check_in <= ${h} AND (s.check_in >= ${d} OR (${d} <= ${T()} AND s.check_out > ${T()}))`);
  }
  if (origen === 'sitio') where.push(`s.kind = 'booking'`);
  if (origen === 'otros') where.push(`s.kind = 'block'`);
  if (room) {
    where.push(`EXISTS (
      SELECT 1 FROM room_assignments ra JOIN rooms r ON r.id = ra.room_id
      WHERE r.number = $${params.push(String(room))}
        AND (CASE WHEN s.kind = 'booking' THEN ra.booking_id ELSE ra.block_id END) = s.id)`);
  }
  const term = String(q).trim();
  if (term) {
    const like = `$${params.push(`%${term.toLowerCase()}%`)}`;
    const rut = normalizeRut(term);
    const rutCond = rut.length >= 3 ? ` OR s.rut LIKE '%' || $${params.push(rut)} || '%'` : '';
    where.push(`(lower(s.label) LIKE ${like} OR lower(s.guest) LIKE ${like} OR lower(array_to_string(s.companions, ' ')) LIKE ${like} OR s.email LIKE ${like} OR s.channel LIKE ${like} OR lower(${CHANNEL_NAME_SQL}) LIKE ${like}${rutCond})`);
  }

  return tx(async (client) => {
    const { rows } = await client.query(
      `${STAYS_SQL}
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY s.check_in, (s.check_out - s.check_in) DESC, s.created_at, s.kind, s.id, rt.sort
       LIMIT 1000`,
      params
    );
    const stays = groupStays(rows);
    for (const stay of stays) {
      stay.active = stay.status === 'confirmed' && stay.checkOut > today;
      for (const unit of stay.units) {
        unit.free = stay.active && unit.missing
          ? await freeRooms(client, { roomType: unit.roomType, checkIn: stay.checkIn, checkOut: stay.checkOut })
          : [];
      }
    }
    return stays;
  });
}

/**
 * Estado de cada pieza, noche por noche, desde una fecha y por `days` noches.
 * Cada pieza trae nights, una por fecha: { date, stay, departing }
 *   stay:      la estadía que la ocupa esa noche (o null); con arrivedAt si el huésped ya llegó
 *   departing: la estadía que sale de ella ese día (o null)
 * missing: por noche, las piezas sin asignar de las estadías de esa noche (no aparecen en ninguna pieza).
 */
export async function roomCalendar({ desde = todayInChile(), days = 1 } = {}) {
  const dates = Array.from({ length: days }, (_, i) => addDays(desde, i));
  const [rooms, { rows }] = await Promise.all([
    listRooms(),
    query(
      `${STAYS_SQL} WHERE s.status = 'confirmed' AND s.check_in < $2::date AND s.check_out >= $1::date`,
      [desde, addDays(desde, days)]
    ),
  ]);
  const nights = new Map(rooms.map((r) => [Number(r.id), dates.map((date) => ({ date, stay: null, departing: null }))]));
  const missing = dates.map(() => 0);
  for (const stay of groupStays(rows)) {
    dates.forEach((date, i) => {
      const coversNight = stay.checkIn <= date && stay.checkOut > date;
      if (!coversNight && stay.checkOut !== date) return;
      for (const unit of stay.units) {
        if (coversNight) missing[i] += unit.missing;
        for (const a of unit.assigned) nights.get(a.roomId)[i][coversNight ? 'stay' : 'departing'] = stay;
      }
    });
  }
  return { dates, missing, rooms: rooms.map((r) => ({ ...r, id: Number(r.id), nights: nights.get(Number(r.id)) })) };
}

/** Estado de cada pieza una sola noche, para el mapa de "Ocupación y Disponibilidad": stay y departing van en la pieza. */
export async function roomMap({ date = todayInChile() } = {}) {
  const { rooms, missing } = await roomCalendar({ desde: date });
  return {
    rooms: rooms.map(({ nights: [{ stay, departing }], ...room }) => ({ ...room, stay, departing })),
    missing: missing[0],
  };
}

/* ------------------------------------------------------------------ */
/* Asignar y quitar                                                    */
/* ------------------------------------------------------------------ */

/**
 * Asigna una pieza a una estadía dentro de una transacción ya abierta y con el candado
 * tomado (la usa también createBlock al registrar una reserva con su pieza).
 */
export async function assignRoomIn(client, { kind, id, roomId }, { today }) {
  const stay = await loadStay(client, kind, Number(id));
  if (!stay) throw invalid('La reserva no existe o está cancelada.');
  if (stay.checkOut <= today) throw invalid('Esa estadía ya terminó.');

  const { rows } = await client.query('SELECT id, number, room_type, active FROM rooms WHERE id = $1', [roomId]);
  const room = rows[0];
  if (!room || !room.active) throw invalid('La pieza no existe o está fuera de servicio.');

  const unit = stay.units.find((u) => u.roomType === room.room_type);
  if (!unit) throw invalid(`La pieza ${room.number} no es del tipo reservado.`);
  if (unit.missing === 0) throw invalid(`${stay.label} ya tiene asignadas todas sus piezas de ese tipo.`);

  const free = await freeRooms(client, { roomType: room.room_type, checkIn: stay.checkIn, checkOut: stay.checkOut });
  if (!free.some((r) => r.id === Number(room.id))) {
    throw invalid(`La pieza ${room.number} ya está ocupada en alguna de esas noches.`);
  }
  await client.query(
    `INSERT INTO room_assignments (room_id, booking_id, block_id) VALUES ($1, $2, $3)`,
    [room.id, kind === 'booking' ? stay.id : null, kind === 'block' ? stay.id : null]
  );
  return { label: stay.label, number: room.number };
}

export async function assignRoom(assignment, { today = todayInChile() } = {}) {
  return tx(async (client) => {
    await lock(client);
    return assignRoomIn(client, assignment, { today });
  });
}

export async function unassignRoom(assignmentId) {
  const { rowCount } = await query('DELETE FROM room_assignments WHERE id = $1', [assignmentId]);
  if (!rowCount) throw new BookingError('NOT_FOUND', 'Esa asignación ya no existe.');
}

/* ------------------------------------------------------------------ */
/* Llegada del huésped                                                 */
/* ------------------------------------------------------------------ */

const STAY_TABLE = { booking: 'bookings', block: 'blocks' };

/** Registra que el huésped llegó: la reserva completa (todas sus piezas) queda "En estadía". */
export async function registerArrival({ kind, id }, { today = todayInChile() } = {}) {
  return tx(async (client) => {
    await lock(client);
    const stay = await loadStay(client, kind, Number(id));
    if (!stay) throw invalid('La reserva no existe o está cancelada.');
    if (stay.checkOut <= today) throw invalid('Esa estadía ya terminó.');
    if (stay.arrivedAt) throw invalid(`La llegada de ${stay.label} ya estaba registrada.`);
    if (stay.checkIn > today) throw invalid(`${stay.label} llega el ${formatDate(stay.checkIn)}: su llegada se registra desde ese día.`);
    if (stay.units.some((u) => u.missing)) throw invalid(`Asigna todas las piezas de ${stay.label} antes de registrar su llegada.`);
    await client.query(`UPDATE ${STAY_TABLE[kind]} SET arrived_at = now() WHERE id = $1`, [stay.id]);
  });
}

/** Anula una llegada registrada por error: la reserva vuelve a "Confirmada". */
export async function undoArrival({ kind, id }, { today = todayInChile() } = {}) {
  return tx(async (client) => {
    await lock(client);
    const stay = await loadStay(client, kind, Number(id));
    if (!stay) throw invalid('La reserva no existe o está cancelada.');
    if (stay.checkOut <= today) throw invalid('Esa estadía ya terminó.');
    if (!stay.arrivedAt) throw invalid(`${stay.label} no tiene una llegada registrada.`);
    await client.query(`UPDATE ${STAY_TABLE[kind]} SET arrived_at = NULL WHERE id = $1`, [stay.id]);
  });
}

/* ------------------------------------------------------------------ */
/* Asignación automática                                               */
/* ------------------------------------------------------------------ */

const asNumber = (n) => {
  const v = parseInt(String(n), 10);
  return Number.isNaN(v) ? null : v;
};

/** Elige la pieza que mejor calza: pegada a otra estadía, contigua a las de la misma reserva y de número más bajo. */
function pickRoom(candidates, siblings) {
  const sib = siblings.map(asNumber).filter((v) => v !== null);
  const distance = (room) => {
    const v = asNumber(room.number);
    if (v === null || !sib.length) return Infinity;
    return Math.min(...sib.map((s) => Math.abs(s - v)));
  };
  return candidates
    .map((room) => ({ room, fit: Number(room.before) + Number(room.after), dist: distance(room) }))
    .sort((a, b) => b.fit - a.fit || a.dist - b.dist || byNumber(a.room, b.room))[0]?.room ?? null;
}

/**
 * SIN USO EN EL PANEL: el botón "Asignar automáticamente" se quitó a pedido de
 * recepción (la asignación es manual). Se conserva, con sus tests, por si se
 * vuelve a ofrecer.
 *
 * Asigna piezas a las estadías sin pieza con llegada hasta `hasta` (y salida
 * posterior a hoy), en orden de llegada. No modifica asignaciones existentes.
 */
export async function autoAssign({ hasta, today = todayInChile() }) {
  if (!isISODate(hasta) || hasta < today) throw invalid('Elige una fecha desde hoy en adelante.');
  if (diffDays(today, hasta) > 365) throw invalid('Elige una fecha dentro del próximo año.');

  return tx(async (client) => {
    await lock(client);
    const stays = await loadStays(client, { desde: today, hasta, today });
    let asignadas = 0;
    const sinPieza = [];

    for (const stay of stays) {
      let incomplete = false;
      for (const unit of stay.units) {
        const siblings = stay.units.flatMap((u) => u.assigned.map((a) => a.number));
        for (let i = 0; i < unit.missing; i++) {
          const candidates = await freeRooms(client, { roomType: unit.roomType, checkIn: stay.checkIn, checkOut: stay.checkOut });
          const room = pickRoom(candidates, siblings);
          if (!room) {
            incomplete = true;
            break;
          }
          await client.query(
            'INSERT INTO room_assignments (room_id, booking_id, block_id) VALUES ($1, $2, $3)',
            [room.id, stay.kind === 'booking' ? stay.id : null, stay.kind === 'block' ? stay.id : null]
          );
          siblings.push(room.number);
          unit.assigned.push({ number: room.number });
          asignadas++;
        }
      }
      if (incomplete) sinPieza.push(stay.label);
    }
    return { asignadas, sinPieza };
  });
}
