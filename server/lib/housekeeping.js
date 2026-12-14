// ==========================================================================
// Hoja de aseo: las piezas para hacer en un día, para entregar a la mucama.
// Sale de quién durmió anoche y quién duerme esta noche en cada pieza. No guarda nada.
// ==========================================================================
import { addDays, todayInChile } from './dates.js';
import { roomCalendar } from './rooms.js';

/**
 * Grupos de la hoja, en el orden en que conviene hacerlos. cleaning: qué hace la mucama;
 * 'preguntar' depende de la respuesta del huésped (sí o no), que anota recepción.
 */
export const CLEANING_GROUPS = Object.freeze({
  cambio: { label: 'Salen y llega otro huésped', help: 'hacer primero', cleaning: 'si' },
  salida: { label: 'Salen', help: 'se desocupan', cleaning: 'si' },
  sigue: { label: 'Siguen ocupadas', help: 'el huésped se queda', cleaning: 'preguntar' },
  llegada: { label: 'Llegan a pieza vacía', help: 'revisar antes de la llegada', cleaning: 'revisar' },
});

function groupOf(lastNight, tonight) {
  if (!lastNight) return tonight ? 'llegada' : null;
  if (lastNight === tonight) return 'sigue';
  return tonight ? 'cambio' : 'salida';
}

/**
 * Cuántas personas hay en la pieza, hasta donde se sabe: la reserva del sitio dice el total (no
 * cuántas en cada pieza) y las de otros canales no lo registran, así que va la capacidad.
 */
function peopleIn(stay, room) {
  if (stay.kind !== 'booking') return room.max_guests === 1 ? '1' : `hasta ${room.max_guests}`;
  const pieces = stay.units.reduce((sum, u) => sum + u.quantity, 0);
  return pieces > 1 ? `${stay.guests} en ${pieces} piezas` : String(stay.guests);
}

/**
 * Piezas para hacer el día `date`: donde durmió alguien anoche o llega alguien hoy.
 *   rooms:      en el orden de CLEANING_GROUPS y, dentro de cada grupo, por número. Cada una con su
 *               grupo, sus estadías (lastNight, tonight), people (líneas de texto) y lateArrival
 *               (debía llegar antes de hoy y recepción no registró su llegada)
 *   unassigned: hay reservas de anoche o de esta noche sin pieza asignada, que no salen en la hoja
 */
export async function housekeepingList({ date, today = todayInChile() }) {
  const calendar = await roomCalendar({ desde: addDays(date, -1), days: 2 });
  const byGroup = Object.fromEntries(Object.keys(CLEANING_GROUPS).map((key) => [key, []]));
  for (const { nights: [{ stay: lastNight }, { stay: tonight }], ...room } of calendar.rooms) {
    const group = groupOf(lastNight, tonight);
    if (!group) continue;
    byGroup[group].push({
      ...room, group, lastNight, tonight,
      people: group === 'cambio'
        ? [`Salen ${peopleIn(lastNight, room)}`, `Llegan ${peopleIn(tonight, room)}`]
        : [peopleIn(lastNight ?? tonight, room)],
      lateArrival: Boolean(lastNight && !lastNight.arrivedAt && lastNight.checkIn < today),
    });
  }
  return { rooms: Object.values(byGroup).flat(), unassigned: calendar.missing.some(Boolean) };
}

/** ¿Hay que preguntarle al huésped de esta pieza si quiere aseo? */
export const asksGuest = (room) => CLEANING_GROUPS[room.group].cleaning === 'preguntar';

/**
 * Respuestas del formulario (aseo_<id de la pieza> = si | no).
 * answers: las válidas, por id de pieza; pending: las piezas que faltan por responder.
 */
export function readCleaningAnswers(rooms, body = {}) {
  const answers = {};
  const pending = [];
  for (const room of rooms.filter(asksGuest)) {
    const value = body[`aseo_${room.id}`];
    if (value === 'si' || value === 'no') answers[room.id] = value;
    else pending.push(room);
  }
  return { answers, pending };
}

/** Qué hace la mucama en la pieza: 'si', 'no' o 'revisar' (undefined si falta la respuesta). */
export const cleaningOf = (room, answers) => (asksGuest(room) ? answers[room.id] : CLEANING_GROUPS[room.group].cleaning);
