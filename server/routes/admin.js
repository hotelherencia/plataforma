// Panel de recepción: /admin
import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { BookingError, cancelBooking, getOccupancy } from '../lib/bookings.js';
import { createBlock, deleteBlock, listRoomTypes, updateRoomType } from '../lib/admin-data.js';
import { addDays, isISODate, todayInChile } from '../lib/dates.js';
import { assignRoom, createRoom, deleteRoom, listRooms, listStays, registerArrival, roomCalendar, roomMap, unassignRoom, undoArrival, updateRoom } from '../lib/rooms.js';
import { FLOORS } from '../lib/floorplan.js';
import { housekeepingList, readCleaningAnswers } from '../lib/housekeeping.js';
import { createReport, listShifts, shiftStatus, welcomeReport } from '../lib/logbook.js';
import { ROLES, canAccess } from '../lib/roles.js';
import * as views from '../views/admin.js';
import { housekeepingPdf } from '../views/housekeeping-pdf.js';

const router = Router();
router.use(express.urlencoded({ extended: false, limit: '10kb' }));

const COOKIE = 'hh_admin';
const SESSION_HOURS = 12;

const enabled = () => Boolean(process.env.ADMIN_PASSWORD && process.env.SESSION_SECRET);

router.use((req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  if (!enabled()) return res.status(503).send(views.disabledPage());
  next();
});

/* ---------------- Sesión ---------------- */

const sign = (value) => createHmac('sha256', process.env.SESSION_SECRET).update(value).digest('base64url');

// La cookie de sesión es "rol.vencimiento.firma": la firma cubre el rol, así que
// cambiar el rol de la cookie la invalida.
function makeToken(role) {
  const exp = String(Date.now() + SESSION_HOURS * 3600 * 1000);
  return `${role}.${exp}.${sign(`${role}.${exp}`)}`;
}

/** Rol de una sesión válida y vigente, o null. */
function sessionRole(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [role, exp, sig] = parts;
  if (!Object.hasOwn(ROLES, role)) return null;
  const expected = Buffer.from(sign(`${role}.${exp}`));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return Number(exp) > Date.now() ? role : null;
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k !== name) continue;
    try {
      return decodeURIComponent(v.join('='));
    } catch {
      return null; // cookie mal codificada
    }
  }
  return null;
}

function setSessionCookie(res, value, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.set('Set-Cookie', `${COOKIE}=${value}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
}

const digest = (value) => createHash('sha256').update(String(value ?? '')).digest();

/**
 * Rol que corresponde a la contraseña, o null. Compara siempre contra las dos claves.
 * Si ambas claves fueran iguales, esa clave entra como Administrador.
 */
function roleForPassword(input) {
  const given = digest(input);
  const isAdmin = timingSafeEqual(given, digest(process.env.ADMIN_PASSWORD));
  const reception = process.env.RECEPCION_PASSWORD;
  const isReception = timingSafeEqual(given, digest(reception)) && Boolean(reception);
  if (isAdmin) return 'admin';
  return isReception ? 'recepcion' : null;
}

// Los formularios POST deben venir del mismo sitio (además de SameSite=Strict).
router.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  const origin = req.headers.origin;
  if (origin) {
    let host = null;
    try {
      host = new URL(origin).host;
    } catch {
      /* Origin malformado o "null" */
    }
    if (host !== req.headers.host) return res.status(403).send('Origen no permitido.');
  }
  next();
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res) => res.status(429).send(views.loginPage({ error: 'Demasiados intentos. Espera 15 minutos.' })),
});

router.get('/login', (req, res) => {
  if (sessionRole(readCookie(req, COOKIE))) return res.redirect('/admin');
  res.send(views.loginPage());
});

router.post('/login', loginLimiter, (req, res) => {
  const role = roleForPassword(req.body.password);
  if (!role) {
    return res.status(401).send(views.loginPage({ error: 'Contraseña incorrecta.' }));
  }
  setSessionCookie(res, makeToken(role), SESSION_HOURS * 3600);
  res.redirect('/admin');
});

router.post('/logout', (req, res) => {
  setSessionCookie(res, '', 0);
  res.redirect('/admin/login');
});

// Todo lo que sigue requiere sesión
router.use((req, res, next) => {
  const role = sessionRole(readCookie(req, COOKIE));
  if (!role) return res.redirect('/admin/login');
  res.locals.role = role;
  next();
});

// Habitaciones (GET y todos sus formularios) es solo para el Administrador.
router.use('/habitaciones', (req, res, next) => {
  if (canAccess(res.locals.role, 'habitaciones')) return next();
  res.status(403).send(views.forbiddenPage({ role: res.locals.role, section: 'Habitaciones' }));
});

const errorMessage = (err) => {
  if (err instanceof BookingError) return err.message;
  console.error('[admin]', err);
  return 'Ocurrió un error inesperado. Inténtalo de nuevo.';
};

/* ---------------- Páginas ---------------- */

router.get('/', (req, res) => res.redirect('/admin/bienvenida'));

/* ---------------- Bienvenida: novedad del turno anterior y habitaciones libres por noche ---------------- */

/** Noches de la tabla de ocupación. */
const OCCUPANCY_DAYS = 30;

router.get('/bienvenida', async (req, res, next) => {
  try {
    const today = todayInChile();
    const desde = isISODate(req.query.desde) ? req.query.desde : today;
    const [welcome, types, occupancy] = await Promise.all([
      welcomeReport(),
      listRoomTypes(),
      getOccupancy(desde, addDays(desde, OCCUPANCY_DAYS)),
    ]);
    res.send(views.welcomePage({ ...welcome, desde, days: OCCUPANCY_DAYS, types, occupancy, today, role: res.locals.role }));
  } catch (err) {
    next(err);
  }
});

// La tabla de Ocupación ahora está en Bienvenida
router.get('/ocupacion', (req, res) => {
  const desde = isISODate(req.query.desde) && req.query.desde !== todayInChile() ? req.query.desde : '';
  res.redirect(desde ? `/admin/bienvenida?desde=${desde}#ocupacion` : '/admin/bienvenida');
});

/* ---------------- Reservas: habitaciones por noche, y la lista al buscar ---------------- */

/** Noches de la tabla de Reservas. */
const CALENDAR_DAYS = 14;

// inicio y pieza son de la tabla por noches: su primera noche (vacío = hoy) y la pieza elegida.
const DEFAULT_FILTERS = Object.freeze({ q: '', desde: '', hasta: '', ver: 'activas', origen: 'todos', inicio: '', pieza: '' });

/** ¿Se está buscando o filtrando? Entonces Reservas muestra la lista en vez de la tabla por noches. */
const isSearching = (filters) => ['q', 'desde', 'ver', 'origen'].some((k) => filters[k] !== DEFAULT_FILTERS[k]);

/**
 * Filtros de la página Reservas. En la URL van sin prefijo (?q=&desde=…); en los
 * formularios POST van con prefijo f_ para no chocar con las fechas del formulario
 * de otros canales.
 */
function readFilters(src = {}, prefix = '') {
  const get = (k) => String(src[prefix + k] ?? '');
  const desde = isISODate(get('desde')) ? get('desde') : '';
  let hasta = isISODate(get('hasta')) ? get('hasta') : '';
  if (desde && (!hasta || hasta < desde)) hasta = desde;
  return {
    q: get('q').trim().slice(0, 100),
    desde: hasta ? desde : '',
    hasta: desde ? hasta : '',
    ver: get('ver') === 'todas' ? 'todas' : 'activas',
    origen: ['sitio', 'otros'].includes(get('origen')) ? get('origen') : 'todos',
    inicio: isISODate(get('inicio')) && get('inicio') !== todayInChile() ? get('inicio') : '',
    pieza: get('pieza').trim().toUpperCase().slice(0, 10),
  };
}

/** Dirección de una página del panel con los filtros que no son los de por defecto (y el aviso ok). */
function pageUrl(path, filters, defaults, ok) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v && v !== defaults[k]) params.set(k, v);
  if (ok) params.set('ok', ok);
  const qs = params.toString();
  return `${path}${qs ? `?${qs}` : ''}`;
}

const reservasUrl = (filters, ok) => pageUrl('/admin/reservas', filters, DEFAULT_FILTERS, ok);

async function renderReservations(res, filters, extra = {}, status = 200) {
  const today = todayInChile();
  const { q, desde, hasta, ver, origen } = filters;
  const [stays, types, calendar] = await Promise.all([
    listStays({ q, desde, hasta, ver, origen, today }),
    listRoomTypes(),
    isSearching(filters) ? null : roomCalendar({ desde: filters.inicio || today, days: CALENDAR_DAYS }),
  ]);
  res.status(status).send(views.reservationsPage({ stays, types, calendar, filters, today, role: res.locals.role, ...extra }));
}

/* ---------------- Ocupación y Disponibilidad: mapa de piezas y sus reservas ---------------- */

/** Filtros de la pestaña: noche del mapa (hoy si falta) y pieza elegida. En los POST van con prefijo f_. */
function readMapFilters(src = {}, prefix = '') {
  const fecha = String(src[`${prefix}fecha`] ?? '');
  return {
    fecha: isISODate(fecha) ? fecha : todayInChile(),
    pieza: String(src[`${prefix}pieza`] ?? '').trim().toUpperCase().slice(0, 10),
  };
}

function mapaUrl({ fecha, pieza }, ok) {
  const params = new URLSearchParams();
  if (fecha !== todayInChile()) params.set('fecha', fecha);
  if (pieza) params.set('pieza', pieza);
  if (ok) params.set('ok', ok);
  const qs = params.toString();
  return `/admin/mapa${qs ? `?${qs}` : ''}`;
}

async function renderMap(res, filters, extra = {}, status = 200) {
  const today = todayInChile();
  const [{ rooms, missing }, stays] = await Promise.all([
    roomMap({ date: filters.fecha }),
    filters.pieza ? listStays({ ver: 'activas', room: filters.pieza, today }) : [],
  ]);
  res.status(status).send(views.mapPage({ floors: FLOORS, rooms, missing, filters, stays, today, role: res.locals.role, ...extra }));
}

router.get('/mapa', async (req, res, next) => {
  try {
    await renderMap(res, readMapFilters(req.query), { ok: req.query.ok });
  } catch (err) {
    next(err);
  }
});

/* ---------------- Hoja de aseo: piezas para hacer en el día, en PDF para la mucama ---------------- */

const sendHousekeeping = (res, data, status = 200) =>
  res.status(status).send(views.housekeepingPage({ ...data, today: todayInChile(), role: res.locals.role }));

router.get('/mapa/aseo', async (req, res, next) => {
  try {
    const { fecha: date } = readMapFilters(req.query);
    sendHousekeeping(res, { date, ...await housekeepingList({ date }) });
  } catch (err) {
    next(err);
  }
});

// La lista se calcula de nuevo al descargar: si cambió y falta alguna respuesta, no se
// imprime una hoja incompleta, sino que se vuelve al formulario con lo ya respondido.
router.post('/mapa/aseo/pdf', async (req, res, next) => {
  try {
    const { fecha: date } = readMapFilters(req.body);
    const list = await housekeepingList({ date });
    const { answers, pending } = readCleaningAnswers(list.rooms, req.body);
    if (!list.rooms.length || pending.length) return sendHousekeeping(res, { date, ...list, answers, pending }, 422);
    const pdf = await housekeepingPdf({ date, rooms: list.rooms, answers });
    res.attachment(`aseo-${date}.pdf`).send(pdf);
  } catch (err) {
    next(err);
  }
});

/**
 * Ejecuta una acción de una reserva y vuelve a la misma vista con un aviso: a
 * Reservas (con sus filtros) o, si el formulario trae volver=mapa, al Mapa.
 */
const reservationsAction = (fn, ok, errorKey = 'error') => async (req, res, next) => {
  const toMap = req.body.volver === 'mapa';
  const filters = toMap ? readMapFilters(req.body, 'f_') : readFilters(req.body, 'f_');
  try {
    await fn(req);
    res.redirect(toMap ? mapaUrl(filters, ok) : reservasUrl(filters, ok));
  } catch (err) {
    try {
      // Con error en el formulario de otros canales, se vuelve a mostrar con lo ingresado
      const form = errorKey === 'channelError' ? req.body : undefined;
      await (toMap ? renderMap : renderReservations)(res, filters, { [errorKey]: errorMessage(err), form }, 422);
    } catch (e) {
      next(e);
    }
  }
};

router.get('/reservas', async (req, res, next) => {
  try {
    const filters = readFilters(req.query);
    // ?pieza=5&nueva=2026-12-15 (una noche libre de la tabla): el formulario se abre con esos datos
    const { nueva } = req.query;
    const form = filters.pieza && isISODate(nueva) && nueva >= todayInChile()
      ? { pieza: filters.pieza, desde: nueva, hasta: addDays(nueva, 1) }
      : undefined;
    await renderReservations(res, filters, { ok: req.query.ok, form });
  } catch (err) {
    next(err);
  }
});

router.post('/reservas/:id/cancelar', reservationsAction((req) => cancelBooking(Number(req.params.id)), 'cancelada'));

// Reservas por otros canales (Booking.com, Airbnb, teléfono, físico…): tabla blocks.
router.post('/reservas/otros-canales', reservationsAction(
  (req) => createBlock({
    canal: req.body.canal, roomType: req.body.tipo, desde: req.body.desde, hasta: req.body.hasta,
    cantidad: req.body.cantidad, nota: req.body.nota, pieza: req.body.pieza,
  }),
  'otro-canal-registrada',
  'channelError'
));

router.post('/reservas/otros-canales/:id/eliminar', reservationsAction((req) => deleteBlock(Number(req.params.id)), 'otro-canal-eliminada'));

router.post('/asignaciones', reservationsAction(
  (req) => assignRoom({ kind: req.body.kind, id: Number(req.body.id), roomId: Number(req.body.room_id) }),
  'asignada'
));

router.post('/asignaciones/:id/quitar', reservationsAction((req) => unassignRoom(Number(req.params.id)), 'quitada'));

// Llegada del huésped: la reserva pasa de "Confirmada" a "En estadía" (y al revés si fue un error).
router.post('/reservas/llegada', reservationsAction(
  (req) => registerArrival({ kind: req.body.kind, id: Number(req.body.id) }),
  'llegada-registrada'
));
router.post('/reservas/llegada/anular', reservationsAction(
  (req) => undoArrival({ kind: req.body.kind, id: Number(req.body.id) }),
  'llegada-anulada'
));

// Las antiguas páginas Llegadas y Bloqueos ahora son parte de Reservas.
router.get('/llegadas', (req, res) => {
  const { desde, hasta } = readFilters({ desde: req.query.desde, hasta: req.query.hasta });
  res.redirect(reservasUrl({ ...DEFAULT_FILTERS, desde, hasta }));
});
router.get('/bloqueos', (req, res) => res.redirect('/admin/reservas'));

/* ---------------- Libro de novedades: una novedad general por turno ---------------- */

// Nombre de quien anota, recordado en este computador para no reescribirlo.
const AUTHOR_COOKIE = 'hh_autor';
const AUTHOR_DAYS = 180;

function setAuthorCookie(res, name) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.append(
    'Set-Cookie',
    `${AUTHOR_COOKIE}=${encodeURIComponent(name)}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${AUTHOR_DAYS * 86400}${secure}`
  );
}

const LOG_DEFAULTS = Object.freeze({ q: '', desde: '', hasta: '' });

/** Filtros de Novedades: en la URL sin prefijo; en los formularios POST con prefijo f_. */
function readLogFilters(src = {}, prefix = '') {
  const get = (k) => String(src[prefix + k] ?? '');
  const desde = isISODate(get('desde')) ? get('desde') : '';
  let hasta = isISODate(get('hasta')) ? get('hasta') : '';
  if (desde && hasta && hasta < desde) hasta = desde;
  return {
    q: get('q').trim().slice(0, 100),
    desde,
    hasta,
  };
}

const novedadesUrl = (filters, ok) => pageUrl('/admin/novedades', filters, LOG_DEFAULTS, ok);

async function renderLogbook(req, res, filters, extra = {}, status = 200) {
  const now = new Date();
  const [list, shiftsNow] = await Promise.all([listShifts({ ...filters, now }), shiftStatus({ now })]);
  res.status(status).send(views.logbookPage({
    ...list,
    ...shiftsNow,
    filters,
    author: readCookie(req, AUTHOR_COOKIE) ?? '',
    role: res.locals.role,
    ...extra,
  }));
}

router.get('/novedades', async (req, res, next) => {
  try {
    await renderLogbook(req, res, readLogFilters(req.query), { ok: req.query.ok });
  } catch (err) {
    next(err);
  }
});

// Guarda la novedad general de un turno, recuerda el nombre y vuelve a la misma
// vista filtrada. Con error, el formulario vuelve con lo escrito.
router.post('/novedades', async (req, res, next) => {
  const filters = readLogFilters(req.body, 'f_');
  try {
    const { author } = await createReport({ autor: req.body.autor, turno: req.body.turno, texto: req.body.texto });
    setAuthorCookie(res, author);
    res.redirect(novedadesUrl(filters, 'novedad-guardada'));
  } catch (err) {
    try {
      await renderLogbook(req, res, filters, { formError: errorMessage(err), form: req.body }, 422);
    } catch (e) {
      next(e);
    }
  }
});

/* ---------------- Habitaciones: tipos y piezas ---------------- */

async function renderRooms(res, extra = {}, status = 200) {
  const [types, rooms] = await Promise.all([listRoomTypes(), listRooms()]);
  res.status(status).send(views.roomTypesPage({ types, rooms, role: res.locals.role, ...extra }));
}

/** Ejecuta una acción del inventario y vuelve a Habitaciones con un aviso. */
const roomsAction = (fn, ok) => async (req, res, next) => {
  try {
    await fn(req);
    res.redirect(`/admin/habitaciones?ok=${ok}`);
  } catch (err) {
    try {
      await renderRooms(res, { error: errorMessage(err) }, 422);
    } catch (e) {
      next(e);
    }
  }
};

router.get('/habitaciones', async (req, res, next) => {
  try {
    await renderRooms(res, { ok: req.query.ok });
  } catch (err) {
    next(err);
  }
});

router.post('/habitaciones/tipos', roomsAction(async (req) => {
  for (const t of await listRoomTypes()) {
    await updateRoomType(t.slug, { maxGuests: req.body[`guests_${t.slug}`] });
  }
}, 'capacidad-guardada'));

router.post('/habitaciones/piezas', roomsAction(
  (req) => createRoom({ number: req.body.numero, roomType: req.body.tipo }),
  'pieza-creada'
));

router.post('/habitaciones/piezas/:id', roomsAction(
  (req) => updateRoom(Number(req.params.id), { number: req.body.numero, roomType: req.body.tipo, active: req.body.estado === 'activa' }),
  'pieza-guardada'
));

router.post('/habitaciones/piezas/:id/eliminar', roomsAction(
  (req) => deleteRoom(Number(req.params.id)),
  'pieza-eliminada'
));

export default router;
