// Libro de novedades de recepción (tabla shift_reports): una novedad general por
// turno, escrita al terminarlo con todo lo ocurrido en un solo texto.
// Como un libro: no se edita ni se borra.
import { query } from '../db.js';
import { BookingError } from './bookings.js';
import { HOTEL_TIMEZONE, addDays, chileClock, diffDays, formatDate, isISODate } from './dates.js';

export const SHIFTS = Object.freeze({
  manana: Object.freeze({ name: 'Mañana', from: '07:00', to: '15:00' }),
  tarde: Object.freeze({ name: 'Tarde', from: '15:00', to: '23:00' }),
  noche: Object.freeze({ name: 'Noche', from: '23:00', to: '07:00' }),
});
const SHIFT_ORDER = ['manana', 'tarde', 'noche'];

const MAX_NAME = 60;
const MAX_BODY = 10000;
const DEFAULT_DAYS = 7;
const MAX_DAYS = 100;

const invalid = (message) => new BookingError('INVALID', message);

/**
 * Turno en curso: 07–15 Mañana, 15–23 Tarde, 23–07 Noche. La Noche es del día en
 * que empieza: a las 02:00 del 11/12 el turno es la Noche del 10/12.
 */
export function currentShift(now = new Date()) {
  const { date, hour } = chileClock(now);
  if (hour < 7) return { date: addDays(date, -1), shift: 'noche' };
  if (hour < 15) return { date, shift: 'manana' };
  if (hour < 23) return { date, shift: 'tarde' };
  return { date, shift: 'noche' };
}

/** El turno anterior a uno dado. */
export function previousShift({ date, shift }) {
  if (shift === 'manana') return { date: addDays(date, -1), shift: 'noche' };
  if (shift === 'tarde') return { date, shift: 'manana' };
  return { date, shift: 'tarde' };
}

/** Valor del selector de turno en el formulario: 'AAAA-MM-DD|turno'. */
export const shiftKey = ({ date, shift }) => `${date}|${shift}`;

// Número correlativo de cada turno, para comparar y recorrer turnos.
const EPOCH = '2000-01-01';
const ordinal = ({ date, shift }) => diffDays(EPOCH, date) * 3 + SHIFT_ORDER.indexOf(shift);
const fromOrdinal = (n) => ({ date: addDays(EPOCH, Math.floor(n / 3)), shift: SHIFT_ORDER[n % 3] });

/** Quita caracteres de control y deja un solo espacio entre palabras. */
function cleanName(value) {
  const name = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) throw invalid('Escribe el nombre de quien escribe la novedad general.');
  if (name.length > MAX_NAME) throw invalid(`El nombre puede tener hasta ${MAX_NAME} caracteres.`);
  return name;
}

/** Texto con saltos de línea normalizados; sin otros caracteres de control. */
const cleanText = (value) =>
  String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim();

/**
 * Guarda la novedad general de un turno. data: { autor, turno ('AAAA-MM-DD|turno'), texto }.
 * El turno solo puede ser el actual o el anterior (así el turno siguiente puede
 * escribir la que faltó). Hay una sola por turno. La hora la pone la base.
 */
export async function createReport(data, { now = new Date() } = {}) {
  const author = cleanName(data.autor);

  const current = currentShift(now);
  const shift = [current, previousShift(current)].find((s) => shiftKey(s) === String(data.turno ?? ''));
  if (!shift) throw invalid('Elige el turno actual o el anterior.');

  const body = cleanText(data.texto);
  if (!body) throw invalid('Escribe la novedad general del turno.');
  if (body.length > MAX_BODY) throw invalid(`La novedad general puede tener hasta ${MAX_BODY.toLocaleString('es-CL')} caracteres.`);

  const { rows } = await query(
    `INSERT INTO shift_reports (shift_date, shift, author, body) VALUES ($1, $2, $3, $4)
     ON CONFLICT (shift_date, shift) DO NOTHING RETURNING id`,
    [shift.date, shift.shift, author, body]
  );
  if (!rows.length) throw invalid(`La ${SHIFTS[shift.shift].name} del ${formatDate(shift.date)} ya tiene su novedad general.`);
  return { id: Number(rows[0].id), author };
}

/** Turno actual y anterior, y si cada uno ya tiene su novedad general. */
export async function shiftStatus({ now = new Date() } = {}) {
  const current = currentShift(now);
  const previous = previousShift(current);
  const { rows } = await query(
    `SELECT shift_date, shift FROM shift_reports
     WHERE (shift_date = $1 AND shift = $2) OR (shift_date = $3 AND shift = $4)`,
    [current.date, current.shift, previous.date, previous.shift]
  );
  const done = new Set(rows.map((r) => shiftKey({ date: r.shift_date, shift: r.shift })));
  return { current, previous, currentDone: done.has(shiftKey(current)), previousDone: done.has(shiftKey(previous)) };
}

const local = (format) => `to_char(r.created_at AT TIME ZONE '${HOTEL_TIMEZONE}', '${format}')`;
const SHIFT_RANK = `CASE r.shift WHEN 'manana' THEN 1 WHEN 'tarde' THEN 2 ELSE 3 END`;
const SHIFT_SORT = `r.shift_date DESC, ${SHIFT_RANK} DESC`;

/**
 * Para la pestaña Bienvenida: la novedad general más reciente de un turno anterior
 * al actual (la del turno actual, si ya se escribió, no cuenta).
 *   isPrevious: es justo la del turno anterior. Si es false y hay report, el turno
 *   anterior terminó sin novedad general y report es la última disponible.
 *   report null: ningún turno anterior tiene novedad (libro vacío o recién empezado).
 */
export async function welcomeReport({ now = new Date() } = {}) {
  const current = currentShift(now);
  const previous = previousShift(current);
  const { rows } = await query(
    `SELECT r.shift_date, r.shift, r.author, r.body,
       ${local('YYYY-MM-DD')} AS created_date, ${local('HH24:MI')} AS created_time
     FROM shift_reports r
     WHERE r.shift_date < $1 OR (r.shift_date = $1 AND ${SHIFT_RANK} < $2)
     ORDER BY ${SHIFT_SORT} LIMIT 1`,
    [current.date, SHIFT_ORDER.indexOf(current.shift) + 1]
  );
  const r = rows[0];
  const report = r
    ? { date: r.shift_date, shift: r.shift, author: r.author, body: r.body, createdDate: r.created_date, createdTime: r.created_time }
    : null;
  return { current, previous, report, isPrevious: Boolean(report) && shiftKey(report) === shiftKey(previous) };
}

/**
 * Turnos entre dos fechas (por defecto, los últimos 7 días), el más reciente primero.
 * Sin búsqueda trae todos los turnos hasta el actual, tengan o no novedad general,
 * desde la primera novedad del libro (los anteriores son de antes de que existiera):
 *   { date, shift, report | null, current, missing }  missing: terminado y sin novedad general
 * Con búsqueda (q, en el texto o el nombre), solo los turnos cuya novedad coincide.
 */
export async function listShifts({ q = '', desde = '', hasta = '', now = new Date() } = {}) {
  const current = currentShift(now);
  let to = isISODate(hasta) ? hasta : current.date;
  let from = isISODate(desde) ? desde : addDays(to, -(DEFAULT_DAYS - 1));
  if (from > to) to = from;
  let limited = false;
  if (diffDays(from, to) >= MAX_DAYS) {
    from = addDays(to, -(MAX_DAYS - 1));
    limited = true;
  }

  const params = [from, to];
  let where = 'r.shift_date BETWEEN $1 AND $2';
  const term = String(q).trim().toLowerCase();
  if (term) {
    const like = `$${params.push(`%${term}%`)}`;
    where += ` AND (lower(r.body) LIKE ${like} OR lower(r.author) LIKE ${like})`;
  }
  const { rows } = await query(
    `SELECT r.id, r.shift_date, r.shift, r.author, r.body,
       ${local('YYYY-MM-DD')} AS created_date, ${local('HH24:MI')} AS created_time
     FROM shift_reports r WHERE ${where} ORDER BY ${SHIFT_SORT}`,
    params
  );
  const reportOf = (r) => ({ id: Number(r.id), author: r.author, body: r.body, createdDate: r.created_date, createdTime: r.created_time });
  const currentN = ordinal(current);

  let shifts;
  if (term) {
    shifts = rows.map((r) => ({
      date: r.shift_date, shift: r.shift, report: reportOf(r), missing: false, current: ordinal({ date: r.shift_date, shift: r.shift }) === currentN,
    }));
  } else {
    const reports = new Map(rows.map((r) => [shiftKey({ date: r.shift_date, shift: r.shift }), reportOf(r)]));
    const { rows: first } = await query(`SELECT r.shift_date, r.shift FROM shift_reports r ORDER BY ${SHIFT_SORT.replaceAll('DESC', 'ASC')} LIMIT 1`);
    shifts = [];
    if (first.length) {
      const top = Math.min(ordinal({ date: to, shift: 'noche' }), currentN);
      const bottom = Math.max(ordinal({ date: from, shift: 'manana' }), ordinal({ date: first[0].shift_date, shift: first[0].shift }));
      for (let n = top; n >= bottom; n--) {
        const s = fromOrdinal(n);
        const report = reports.get(shiftKey(s)) ?? null;
        shifts.push({ ...s, report, current: n === currentN, missing: !report && n < currentN });
      }
    }
  }
  return { shifts, from, to, limited, missingCount: shifts.filter((s) => s.missing).length };
}
