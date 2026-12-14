// Vistas HTML del panel de recepción. Todo dato variable pasa por esc().
import { statSync } from 'node:fs';
import { formatRut } from '../../public/js/rut.js';
import { formatDate, addDays } from '../lib/dates.js';
import { CHANNELS } from '../lib/channels.js';
import { CLEANING_GROUPS, asksGuest } from '../lib/housekeeping.js';
import { SHIFTS, shiftKey } from '../lib/logbook.js';
import { ROLES, canAccess } from '../lib/roles.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const WEEKDAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const weekday = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
};

const NAV = [
  ['bienvenida', 'Bienvenida'],
  ['mapa', 'Ocupación y Disponibilidad'],
  ['reservas', 'Reservas'],
  ['novedades', 'Novedades'],
  ['habitaciones', 'Habitaciones'],
];

export const OK_MESSAGES = {
  cancelada: 'Reserva cancelada. La habitación y el cupo del huésped quedaron libres.',
  'otro-canal-registrada': 'Reserva por otro canal registrada. La disponibilidad del sitio ya la descuenta.',
  'otro-canal-eliminada': 'Reserva por otro canal eliminada. La habitación vuelve a estar disponible en el sitio.',
  'capacidad-guardada': 'Capacidad actualizada.',
  'pieza-creada': 'Pieza agregada. Ya cuenta en la disponibilidad del sitio.',
  'pieza-guardada': 'Pieza actualizada.',
  'pieza-eliminada': 'Pieza eliminada.',
  asignada: 'Pieza asignada.',
  quitada: 'Asignación quitada. La pieza quedó libre.',
  'llegada-registrada': 'Llegada registrada. La reserva quedó En estadía.',
  'llegada-anulada': 'Llegada anulada. La reserva volvió a Confirmada.',
  'novedad-guardada': 'Novedad general guardada en el libro.',
};

function alerts({ ok, error }) {
  let html = '';
  if (ok && OK_MESSAGES[ok]) html += `<p class="alert alert--ok" role="status">${esc(OK_MESSAGES[ok])}</p>`;
  if (error) html += `<p class="alert alert--error" role="alert">${esc(error)}</p>`;
  return html;
}

// Los archivos estáticos se guardan una hora en caché: la versión en la URL del
// CSS (su fecha de modificación) hace que el navegador lo pida de nuevo al cambiar.
const ADMIN_CSS = new URL('../../public/css/admin.css', import.meta.url);
function cssVersion() {
  try {
    return Math.round(statSync(ADMIN_CSS).mtimeMs).toString(36);
  } catch {
    return '0';
  }
}

export function layout({ title, active, body, auth = true, role }) {
  return `<!DOCTYPE html>
<html lang="es-CL">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>${esc(title)} · Panel Hotel Herencia</title>
  <link rel="icon" href="/img/logo-herencia-hoja.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@600&family=Manrope:wght@400;500;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/css/admin.css?v=${cssVersion()}">
</head>
<body>
  <header class="topbar">
    <a class="brand" href="/admin"><img src="/img/logo-herencia-hoja.svg" alt="" width="30" height="27"><span>Hotel Herencia</span><small>Recepción</small></a>
    ${auth ? `<nav class="tabs" aria-label="Panel">
      ${NAV.filter(([slug]) => canAccess(role, slug))
        .map(([slug, label]) => `<a href="/admin/${slug}"${slug === active ? ' aria-current="page"' : ''}>${label}</a>`).join('')}
    </nav>
    <div class="topbar__session">
      ${ROLES[role] ? `<span class="topbar__role">${esc(ROLES[role].label)}</span>` : ''}
      <form method="post" action="/admin/logout"><button class="btn btn--ghost" type="submit">Salir</button></form>
    </div>` : ''}
  </header>
  <main class="page">
    ${body}
  </main>
</body>
</html>`;
}

/* ------------------------------------------------------------------ */

export function loginPage({ error } = {}) {
  return layout({
    title: 'Ingresar',
    auth: false,
    body: `<section class="card card--narrow">
      <h1>Panel de recepción</h1>
      ${alerts({ error })}
      <form method="post" action="/admin/login" class="stack">
        <input type="text" name="username" value="recepcion" autocomplete="username" hidden>
        <label class="field"><span>Contraseña</span><input type="password" name="password" autocomplete="current-password" required autofocus></label>
        <button class="btn btn--primary" type="submit">Ingresar</button>
      </form>
    </section>`,
  });
}

/** Una sección que el rol de la sesión no puede abrir. */
export function forbiddenPage({ role, section }) {
  return layout({
    title: 'Sin acceso',
    role,
    body: `<section class="card card--narrow">
      <h1>Sin acceso</h1>
      <p>No tienes acceso a ${esc(section)}. Esta sección es solo para el Administrador.</p>
      <p><a href="/admin/bienvenida">Ir a Bienvenida</a></p>
    </section>`,
  });
}

export function disabledPage() {
  return layout({
    title: 'Panel deshabilitado',
    auth: false,
    body: `<section class="card card--narrow"><h1>Panel deshabilitado</h1>
      <p>Configura <code>ADMIN_PASSWORD</code> y <code>SESSION_SECRET</code> en el archivo <code>.env</code> y reinicia el servidor.</p></section>`,
  });
}

/* ------------------------------------------------------------------ */

/** Noches visibles en la tabla de ocupación antes de "Mostrar más". */
const PREVIEW_NIGHTS = 5;

/**
 * Tabla de habitaciones libres por noche (pestaña Bienvenida).
 * url({ desde }, hash) arma los enlaces del pager.
 */
function occupancyTable({ desde, days, types, rows, today, url }) {
  const byNight = new Map();
  for (const r of rows) {
    if (!byNight.has(r.night)) byNight.set(r.night, {});
    byNight.get(r.night)[r.slug] = r;
  }
  const level = (r) => (r.available <= 0 ? 'is-full' : r.available === 1 ? 'is-low' : '');
  // Desde la 6ª noche las filas llevan is-extra: el CSS las oculta mientras "Mostrar más" está cerrado
  const rowClass = (night, i) => {
    const cls = [night === today && 'is-today', i >= PREVIEW_NIGHTS && 'is-extra'].filter(Boolean).join(' ');
    return cls ? ` class="${cls}"` : '';
  };
  return `<section id="ocupacion" class="occupancy-section" aria-labelledby="ocupacion-titulo">
    <div class="page-head">
      <h2 id="ocupacion-titulo">Habitaciones libres por noche</h2>
      <div class="pager">
        <a class="btn btn--ghost" href="${esc(url({ desde: addDays(desde, -days) }, '#ocupacion'))}">← ${days} días antes</a>
        <a class="btn btn--ghost" href="${esc(url({ desde: today }, '#ocupacion'))}">Hoy</a>
        <a class="btn btn--ghost" href="${esc(url({ desde: addDays(desde, days) }, '#ocupacion'))}">${days} días después →</a>
      </div>
    </div>
    <p class="muted">Libres / total por tipo. Una noche cuenta desde el check-in hasta el día siguiente.</p>
    <div class="occupancy">
      <div class="table-wrap">
        <table class="table table--occupancy">
          <thead><tr><th>Noche</th>${types.map((t) => `<th>${esc(t.name)}</th>`).join('')}</tr></thead>
          <tbody>
            ${[...byNight.entries()].map(([night, cells], i) => `<tr${rowClass(night, i)}>
              <th scope="row">${weekday(night)} ${formatDate(night)}</th>
              ${types.map((t) => {
                const r = cells[t.slug];
                return `<td class="${level(r)}" title="${r.booked} del sitio · ${r.blocked} por otros canales"><strong>${r.available}</strong> / ${r.total_rooms}</td>`;
              }).join('')}
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      ${byNight.size > PREVIEW_NIGHTS ? `<details class="more">
        <summary class="btn btn--ghost"><span class="more__show">Mostrar más</span><span class="more__hide">Mostrar menos</span></summary>
      </details>` : ''}
    </div>
  </section>`;
}

/* ------------------------------------------------------------------ */

const FILTER_KEYS = ['q', 'desde', 'hasta', 'ver', 'origen', 'inicio', 'pieza'];

/** Filtros de la vista como campos ocultos (prefijo f_), para volver a la misma vista tras un POST. */
const filterInputs = (filters) =>
  FILTER_KEYS.map((k) => `<input type="hidden" name="f_${k}" value="${esc(filters[k])}">`).join('');

/** Grupo de una estadía en la lista de Reservas. Alojado es quien tiene su llegada registrada. */
function stayGroup(stay, today) {
  if (stay.checkOut <= today) return 'terminadas';
  if (stay.arrivedAt) return 'alojados';
  if (stay.checkIn < today) return 'sin-llegada';
  if (stay.checkIn === today) return 'hoy';
  if (stay.checkIn === addDays(today, 1)) return 'manana';
  return 'proximas';
}

const GROUPS = [
  ['sin-llegada', 'Llegada sin registrar'],
  ['alojados', 'Alojados'],
  ['hoy', 'Llegan hoy'],
  ['manana', 'Llegan mañana'],
  ['proximas', 'Próximas'],
  ['terminadas', 'Terminadas'],
];

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Piezas de una unidad (tipo): etiquetas, con "×" y selector para asignar si la estadía está activa.
// hidden: campos ocultos que dicen adónde volver después de cada acción.
function unitHtml(stay, unit, hidden) {
  const chips = unit.assigned.map((a) => `<span class="room-chip">${esc(a.number)}${stay.active
    ? `<form method="post" action="/admin/asignaciones/${a.assignmentId}/quitar">${hidden}<button type="submit" aria-label="Quitar la pieza ${esc(a.number)}" title="Quitar">×</button></form>`
    : ''}</span>`).join('');
  // Cada selector propone una pieza distinta (la 1.ª libre, la 2.ª libre…)
  const missing = stay.active
    ? Array.from({ length: unit.missing }, (_, i) => unit.free.length
      ? `<form method="post" action="/admin/asignaciones" class="assign-form">${hidden}
          <input type="hidden" name="kind" value="${stay.kind}"><input type="hidden" name="id" value="${stay.id}">
          <select name="room_id" aria-label="Pieza para ${esc(stay.label)}">${unit.free.map((r, j) => `<option value="${r.id}"${j === Math.min(i, unit.free.length - 1) ? ' selected' : ''}>${esc(r.number)}</option>`).join('')}</select>
          <button class="btn btn--ghost btn--sm" type="submit">Asignar</button>
        </form>`
      : '<span class="badge badge--warn">Sin pieza libre</span>').join('')
    : '';
  return `<div class="unit"><span class="unit__type">${unit.quantity} × ${esc(unit.typeName.replace('Habitación ', ''))}</span>${chips}${missing}</div>`;
}

const confirmAction = (label, action, question, button, hidden) => `<details class="confirm">
    <summary class="btn btn--ghost btn--sm">${label}</summary>
    <form method="post" action="${action}">${hidden}
      <p>${question}</p>
      <button class="btn btn--danger btn--sm" type="submit">${button}</button>
    </form>
  </details>`;

/** Registrar la llegada (desde el día de llegada y con todas sus piezas asignadas) o anularla. */
function arrivalAction(stay, hidden, today) {
  const fields = `${hidden}<input type="hidden" name="kind" value="${stay.kind}"><input type="hidden" name="id" value="${stay.id}">`;
  if (stay.arrivedAt) {
    return confirmAction('Anular llegada…', '/admin/reservas/llegada/anular', `¿Anular la llegada de ${esc(stay.label)}? La reserva vuelve a Confirmada.`, 'Sí, anular llegada', fields);
  }
  if (stay.checkIn > today || stay.units.some((u) => u.missing)) return '';
  return `<form method="post" action="/admin/reservas/llegada" class="arrival-form">${fields}<button class="btn btn--primary btn--sm" type="submit">Registrar llegada</button></form>`;
}

/** Una fila de la tabla de Reservas (Estadía, Reserva, Huésped, Piezas, Estado). */
function stayRow(stay, hidden, today) {
  const isBooking = stay.kind === 'booking';
  const cancelled = stay.status === 'cancelled';
  const reserva = isBooking
    ? `<strong>${esc(stay.label)}</strong><br><small class="muted">Sitio web</small>`
    : `<span class="badge badge--off">${esc(CHANNELS[stay.channel] ?? 'Otro canal')}</span>${stay.note ? `<br><small>${esc(stay.note)}</small>` : ''}`;
  const huesped = isBooking
    ? `${esc(stay.guest)}<br><small class="muted">RUT ${esc(formatRut(stay.rut))} · ${plural(stay.guests, 'huésped', 'huéspedes')}</small>${
       stay.companions.length ? `<br><small>Acompañantes: ${esc(stay.companions.join(', '))}</small>` : ''}
       <br><small><a href="mailto:${esc(stay.email)}">${esc(stay.email)}</a> · ${esc(stay.phone)}</small>${stay.guestNotes ? `
       <br><small class="note">“${esc(stay.guestNotes)}”</small>` : ''}`
    : '—';
  let estado;
  if (cancelled) estado = '<span class="badge badge--off">Cancelada</span>';
  else if (stay.active && stay.arrivedAt) estado = '<span class="badge badge--stay">En estadía</span>';
  else if (isBooking) estado = '<span class="badge badge--ok">Confirmada</span>';
  else estado = '<span class="badge badge--off">Otro canal</span>';
  if (stay.active) {
    estado += arrivalAction(stay, hidden, today);
    estado += isBooking
      ? confirmAction('Cancelar…', `/admin/reservas/${stay.id}/cancelar`, `¿Cancelar ${esc(stay.label)}? Libera la habitación y el cupo del huésped. No se puede deshacer.`, 'Sí, cancelar reserva', hidden)
      : confirmAction('Eliminar…', `/admin/reservas/otros-canales/${stay.id}/eliminar`, '¿Eliminar esta reserva? La habitación vuelve a estar disponible en el sitio.', 'Sí, eliminar', hidden);
  }
  const classes = [cancelled && 'is-cancelled', stay.active && stay.units.some((u) => u.missing) && 'is-pending'].filter(Boolean);
  return `<tr${classes.length ? ` class="${classes.join(' ')}"` : ''}>
          <td>${weekday(stay.checkIn)} ${formatDate(stay.checkIn)} → ${formatDate(stay.checkOut)}<br><small class="muted">${plural(stay.nights, 'noche', 'noches')}</small></td>
          <td>${reserva}</td>
          <td>${huesped}</td>
          <td>${stay.units.map((u) => unitHtml(stay, u, hidden)).join('')}</td>
          <td><div class="status-cell">${estado}</div></td>
        </tr>`;
}

/** Tabla de Reservas agrupada (Llegada sin registrar, Alojados, Llegan hoy, Llegan mañana, Próximas, Terminadas). */
function stayTable({ stays, today, hidden, empty }) {
  const tomorrow = addDays(today, 1);
  const byGroup = new Map(GROUPS.map(([key]) => [key, []]));
  for (const stay of stays) byGroup.get(stayGroup(stay, today)).push(stay);
  const rows = GROUPS.filter(([key]) => byGroup.get(key).length).map(([key, label]) => {
    const list = byGroup.get(key);
    const day = { hoy: today, manana: tomorrow }[key];
    return `<tr class="group-row"><th colspan="5">${label}${day ? ` · ${weekday(day)} ${formatDate(day)}` : ''} <span>${plural(list.length, 'reserva', 'reservas')}</span></th></tr>
          ${list.map((stay) => stayRow(stay, hidden, today)).join('')}`;
  }).join('');
  return `<div class="table-wrap">
      <table class="table table--reservations">
        <thead><tr><th>Estadía</th><th>Reserva</th><th>Huésped</th><th>Piezas</th><th>Estado</th></tr></thead>
        <tbody>
          ${rows || `<tr><td colspan="5" class="empty">${empty}</td></tr>`}
        </tbody>
      </table>
    </div>`;
}

/** Nombre de una pieza en el mapa, la tabla por noches y la hoja de aseo: 5 → HAB-05. */
export const roomLabel = (number) => `HAB-${String(number).padStart(2, '0')}`;
export const shortType = (name) => String(name ?? '').replace('Habitación ', '');
/** Huésped o, en una reserva por otro canal, el canal y su nota. */
const occupant = (stay) => (stay.kind === 'booking' ? stay.guest : stay.label);

/** Estados de una pieza (mapa y tabla por noches): nombre, clase CSS y explicación para la leyenda. En este orden van en la leyenda. */
const ROOM_STATES = {
  confirmed: { label: 'Confirmada', cls: 'is-confirmed', help: 'reserva confirmada que ocupa el cupo' },
  staying: { label: 'En estadía', cls: 'is-staying', help: 'huésped alojado, con su llegada registrada' },
  free: { label: 'Disponible', cls: 'is-free', help: 'se puede vender' },
  off: { label: 'No vendible', cls: 'is-off', help: 'mantenimiento o fuera de servicio' },
};

/** Estado de una pieza una noche: active es de la pieza; stay, la estadía de esa noche. */
function roomState(room) {
  if (!room.active) return ROOM_STATES.off;
  if (!room.stay) return ROOM_STATES.free;
  return room.stay.arrivedAt ? ROOM_STATES.staying : ROOM_STATES.confirmed;
}

const legend = () => `<ul class="map-legend" aria-label="Leyenda">
      ${Object.values(ROOM_STATES).map((state) => `<li><span class="map-swatch ${state.cls}"></span><span><strong>${state.label}</strong>: ${state.help}</span></li>`).join('\n      ')}
      <li><span class="map-room__flag">Sale</span>Alguien sale ese día</li>
    </ul>`;

/**
 * Reservas de la pieza elegida, con sus acciones (bajo el mapa y bajo la tabla por noches).
 * pieza: el número pedido en la URL; room: la pieza, o null si no existe; title: HTML del título;
 * form: HTML del formulario para registrar una reserva (solo en el mapa).
 */
function roomDetail({ pieza, room, title, hint, stays, today, hidden, form = '' }) {
  if (!pieza) return `<p class="muted">${hint}</p>`;
  if (!room) return `<p class="alert alert--error">${esc(roomLabel(pieza))} no existe.</p>`;
  return `<h2>${title}</h2>${form}
      <p class="muted">Reserva actual y próximas asignadas a esta pieza.</p>
      ${stayTable({ stays, today, hidden, empty: `${esc(roomLabel(room.number))} no tiene reservas vigentes.` })}`;
}

/**
 * Formulario para registrar una reserva por otro canal, en Reservas y en el detalle de una pieza del mapa.
 * room: la pieza elegida, que reemplaza a Tipo y Cantidad (null: se registra por tipo, con types).
 * form: valores de los campos; open: desplegado; cancelUrl: adónde lleva Cancelar (solo con room).
 * Con error, el foco va al primer campo: en el mapa el formulario está bajo el plano y así queda a la vista.
 */
function channelForm({ room = null, types = [], form, hidden, open, error, cancelUrl, today, role }) {
  return `
    <details id="registrar" class="card collapsible"${open ? ' open' : ''}>
      <summary class="btn btn--primary">+ Registrar reserva</summary>
      <p class="muted">Habitaciones vendidas por Booking.com, Airbnb, teléfono, en forma física u otros canales, para que el sitio no las ofrezca. ${canAccess(role, 'habitaciones')
        ? 'Para sacar una pieza de servicio, márcala "Fuera de servicio" en <a href="/admin/habitaciones">Habitaciones</a>.'
        : 'Para sacar una pieza de servicio, pídeselo a un Administrador: se marca "Fuera de servicio" en Habitaciones.'}</p>
      ${alerts({ error })}
      <form method="post" action="/admin/reservas/otros-canales" class="grid-form">${hidden}
        <label class="field"><span>Canal</span>
          <select name="canal" required${error ? ' autofocus' : ''}>
            <option value=""${form.canal ? '' : ' selected'} disabled>Elige un canal</option>
            ${Object.entries(CHANNELS).map(([slug, name]) => `<option value="${esc(slug)}"${form.canal === slug ? ' selected' : ''}>${esc(name)}</option>`).join('')}
          </select>
        </label>
        ${room
          ? `<div class="field"><span>Habitación</span><input type="hidden" name="pieza" value="${esc(room.number)}"><strong class="field__fixed">${esc(roomLabel(room.number))} · ${esc(shortType(room.type_name))}</strong></div>`
          : `<label class="field"><span>Tipo</span>
          <select name="tipo" required>${types.map((t) => `<option value="${esc(t.slug)}"${form.tipo === t.slug ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
        </label>`}
        <label class="field"><span>Desde (llegada)</span><input type="date" name="desde" min="${today}" value="${esc(form.desde)}" required></label>
        <label class="field"><span>Hasta (salida)</span><input type="date" name="hasta" min="${today}" value="${esc(form.hasta)}" required></label>
        ${room ? '' : `<label class="field"><span>Cantidad</span><input type="number" name="cantidad" min="1" value="${esc(form.cantidad || 1)}" required></label>`}
        <label class="field field--wide"><span>Nota (opcional)</span><input type="text" name="nota" maxlength="200" value="${esc(form.nota)}" placeholder="Ej.: N.º de reserva 4521, nombre del huésped"></label>
        <div class="form-foot"><button class="btn btn--primary" type="submit">Registrar</button>${room ? `<a class="btn btn--ghost" href="${esc(cancelUrl)}">Cancelar</a>` : ''}</div>
      </form>
    </details>`;
}

/* ------------------------------------------------------------------ */
/* Reservas: habitaciones por noche, y la lista al buscar               */

const dayMonth = (iso) => formatDate(iso).slice(0, 5);

/** Quién ocupa la pieza, para el texto que aparece al pasar el mouse. */
const staySummary = (stay) => [
  ...(stay.kind === 'booking' ? [stay.guest, stay.label] : [CHANNELS[stay.channel] ?? 'Otro canal', stay.note]),
  `${dayMonth(stay.checkIn)} → ${dayMonth(stay.checkOut)}`,
].filter(Boolean).join(' · ');

/**
 * Tabla de Reservas: una fila por pieza y una columna por noche, con los estados del mapa.
 * La última fila cuenta las piezas reservadas sin número asignado, que no aparecen en ninguna fila.
 * Una noche libre desde hoy lleva al formulario de registrar con esa pieza y fecha; las demás
 * celdas y el nombre de la pieza, a sus reservas. url({ inicio, pieza, nueva }, hash) arma los enlaces.
 */
function nightsTable({ calendar, selected, today, url }) {
  const { dates, rooms, missing } = calendar;
  const todayCls = (date) => (date === today ? ' class="is-today"' : '');
  // Las celdas no suman paradas de tabulación: con teclado se entra por el nombre de la pieza
  const cell = (room, { date, stay, departing }) => {
    const state = roomState({ active: room.active, stay });
    const sellable = state === ROOM_STATES.free && date >= today;
    const title = [
      `${roomLabel(room.number)} · ${weekday(date)} ${dayMonth(date)} · ${state.label}`,
      stay && staySummary(stay),
      departing && `Sale: ${occupant(departing)}`,
      sellable && 'Clic para registrar una reserva',
    ].filter(Boolean).join('\n');
    const href = sellable ? url({ pieza: room.number, nueva: date }, '#registrar') : url({ pieza: room.number }, '#detalle');
    return `<td><a class="night ${state.cls}" href="${esc(href)}" tabindex="-1" title="${esc(title)}">${state.label}${departing ? '<span class="map-room__flag">Sale</span>' : ''}</a></td>`;
  };
  return `<div class="table-wrap">
      <table class="table table--nights">
        <thead><tr><th scope="col">Habitación</th>${dates.map((date) => `<th scope="col"${todayCls(date)} title="${weekday(date)} ${formatDate(date)}">${dayMonth(date)}</th>`).join('')}</tr></thead>
        <tbody>
          ${rooms.map((room) => `<tr${room === selected ? ' class="is-selected"' : ''}>
            <th scope="row"><a href="${esc(url({ pieza: room.number }, '#detalle'))}"${room === selected ? ' aria-current="true"' : ''}>${esc(roomLabel(room.number))}</a><small>${esc(shortType(room.type_name))} · ${room.max_guests}&nbsp;pers.</small></th>
            ${room.nights.map((night) => cell(room, night)).join('')}
          </tr>`).join('\n          ')}
        </tbody>
        <tfoot><tr><th scope="row"><a href="#sin-pieza">Sin pieza asignada</a></th>${missing.map((n) => `<td${n ? ' class="has-missing"' : ''}>${n || '–'}</td>`).join('')}</tr></tfoot>
      </table>
    </div>`;
}

/**
 * Sin búsqueda (calendar): la tabla por noches, el detalle de la pieza elegida y las reservas
 * sin pieza. Con búsqueda (calendar = null): la lista con los resultados.
 */
export function reservationsPage({ stays, types, calendar, filters, today, role, ok, error, channelError, form = {} }) {
  const hidden = filterInputs(filters);
  const tomorrow = addDays(today, 1);
  const unassigned = stays.filter((s) => s.active && s.units.some((u) => u.missing));
  const pending = unassigned.reduce((sum, s) => sum + s.units.reduce((u, x) => u + x.missing, 0), 0);

  const listView = () => `
    <p class="muted">${plural(stays.length, 'reserva', 'reservas')} · ${pending ? `<strong class="warn">${plural(pending, 'pieza', 'piezas')} por asignar</strong>` : 'todas con pieza asignada'}. <a href="/admin/reservas">Volver a la tabla por noches</a></p>
    ${stayTable({ stays, today, hidden, empty: 'No hay reservas con esos filtros.' })}`;
  /** Dirección de la tabla por noches: su primera noche, la pieza elegida y, para registrar, la fecha (nueva). */
  const url = (changes = {}, hash = '') => {
    const { inicio, pieza, nueva } = { inicio: filters.inicio || today, pieza: filters.pieza, ...changes };
    const params = new URLSearchParams();
    if (inicio !== today) params.set('inicio', inicio);
    if (pieza) params.set('pieza', pieza);
    if (nueva) params.set('nueva', nueva);
    const qs = params.toString();
    return `/admin/reservas${qs ? `?${qs}` : ''}${hash}`;
  };

  const nightsView = () => {
    const { dates, rooms } = calendar;
    const days = dates.length;
    const selected = rooms.find((r) => r.number === filters.pieza) ?? null;
    const ofSelected = selected ? stays.filter((s) => s.units.some((u) => u.assigned.some((a) => a.roomId === selected.id))) : [];
    return `
    <section id="noches" class="nights-section" aria-labelledby="noches-titulo">
      <div class="page-head">
        <h2 id="noches-titulo">${days} noches: del ${formatDate(dates[0])} al ${formatDate(dates[days - 1])}</h2>
        <div class="pager">
          <a class="btn btn--ghost" href="${esc(url({ inicio: addDays(dates[0], -days) }, '#noches'))}">← ${days} noches antes</a>
          <a class="btn btn--ghost" href="${esc(url({ inicio: today }, '#noches'))}">Hoy</a>
          <a class="btn btn--ghost" href="${esc(url({ inicio: addDays(dates[0], days) }, '#noches'))}">${days} noches después →</a>
        </div>
      </div>
      ${legend()}
      ${nightsTable({ calendar, selected, today, url })}
    </section>
    <section id="detalle" class="map-detail">
      ${roomDetail({
        pieza: filters.pieza, room: selected, stays: ofSelected, today, hidden,
        title: selected && `${esc(roomLabel(selected.number))} · ${esc(shortType(selected.type_name))}`,
        hint: 'Haz clic en una habitación para ver sus reservas.',
      })}
    </section>
    <section id="sin-pieza" class="map-detail">
      <h2>Reservas sin pieza asignada</h2>
      <p class="muted">${pending ? `<strong class="warn">${plural(pending, 'pieza', 'piezas')} por asignar</strong>. El selector solo ofrece piezas libres en todas las noches de la reserva.` : 'No hay piezas por asignar.'}</p>
      ${unassigned.length ? stayTable({ stays: unassigned, today, hidden, empty: '' }) : ''}
    </section>`;
  };

  // Desde una noche libre de la tabla la pieza viene elegida
  const formRoom = (form.pieza && calendar?.rooms.find((r) => r.number === form.pieza)) || null;

  const body = `
    <div class="page-head"><h1>Reservas</h1></div>
    <p class="muted">Estado de cada habitación por noche, con las reservas del sitio web y de otros canales. Haz clic en una noche <strong>Disponible</strong> para registrar una reserva, o en una habitación para ver las suyas, registrar una llegada o cancelar.</p>
    ${channelForm({
      room: formRoom, types, form, hidden, today, role,
      open: Boolean(channelError || formRoom), error: channelError, cancelUrl: url({}, '#noches'),
    })}
    ${alerts({ ok, error })}
    <form class="filters" method="get" action="/admin/reservas">
      <label class="field field--search"><span>Buscar</span><input type="search" name="q" value="${esc(filters.q)}" placeholder="Código, nombre, RUT, correo o nota"></label>
      <label class="field"><span>Llegada desde</span><input type="date" name="desde" value="${esc(filters.desde)}"></label>
      <label class="field"><span>Llegada hasta</span><input type="date" name="hasta" value="${esc(filters.hasta)}"></label>
      <label class="field"><span>Origen</span><select name="origen">
        <option value="todos"${filters.origen === 'todos' ? ' selected' : ''}>Todos</option>
        <option value="sitio"${filters.origen === 'sitio' ? ' selected' : ''}>Sitio web</option>
        <option value="otros"${filters.origen === 'otros' ? ' selected' : ''}>Otros canales</option>
      </select></label>
      <label class="field"><span>Mostrar</span><select name="ver">
        <option value="activas"${filters.ver !== 'todas' ? ' selected' : ''}>Activas y próximas</option>
        <option value="todas"${filters.ver === 'todas' ? ' selected' : ''}>Todas (incluye pasadas y canceladas)</option>
      </select></label>
      <button class="btn btn--primary" type="submit">Buscar</button>
      <a class="btn btn--ghost" href="/admin/reservas?desde=${today}&amp;hasta=${tomorrow}">Hoy y mañana</a>
      <a class="btn btn--ghost" href="/admin/reservas">Limpiar</a>
    </form>
    ${calendar ? nightsView() : listView()}`;
  return layout({ title: 'Reservas', active: 'reservas', body, role });
}

/* ------------------------------------------------------------------ */
/* Mapa de piezas                                                      */

export function mapPage({ floors, rooms, missing, filters, stays, today, role, ok, error, channelError, form }) {
  const date = filters.fecha;
  const byNumber = new Map(rooms.map((r) => [r.number, r]));
  const selected = filters.pieza ? byNumber.get(filters.pieza) ?? null : null;
  /** Dirección de la pestaña con la noche del mapa (la de hoy se omite) y la pieza elegida. */
  const url = (changes = {}, hash = '') => {
    const { fecha, pieza } = { fecha: date, pieza: filters.pieza, ...changes };
    const params = new URLSearchParams();
    if (fecha !== today) params.set('fecha', fecha);
    if (pieza) params.set('pieza', pieza);
    const qs = params.toString();
    return `/admin/mapa${qs ? `?${qs}` : ''}${hash}`;
  };
  const link = (number) => url({ pieza: number }, '#detalle');

  const tile = (number) => {
    const room = byNumber.get(number);
    if (!room) {
      return `<div class="map-room is-missing"><span class="map-room__number">${esc(roomLabel(number))}</span><span class="map-room__state">No existe</span></div>`;
    }
    const state = roomState(room);
    const who = room.stay
      ? `<span class="map-room__guest">${esc(occupant(room.stay))}</span><span class="map-room__until">hasta ${esc(formatDate(room.stay.checkOut).slice(0, 5))}</span>`
      : '';
    const leaving = room.departing ? `<span class="map-room__flag" title="Sale: ${esc(occupant(room.departing))}">Sale</span>` : '';
    return `<a class="map-room ${state.cls}" href="${esc(link(number))}"${selected?.number === number ? ' aria-current="true"' : ''} aria-label="${esc(roomLabel(number))}: ${esc(state.label)}">
          <span class="map-room__number">${esc(roomLabel(number))}</span>${leaving}
          <span class="map-room__type">${esc(shortType(room.type_name))}</span>
          <span class="map-room__state">${state.label}</span>${who}
        </a>`;
  };

  // Un lado de la fila sin pieza (null en el plano) queda como espacio vacío
  const slot = (number) => (number == null ? '<div class="map-slot" aria-hidden="true"></div>' : tile(number));

  const plan = floors.map((floor) => `<section class="floor" aria-label="${esc(floor.name)}">
      <h2>${esc(floor.name)}</h2>
      <div class="floor__grid">
        ${floor.rows.map(([left, right]) => `${slot(left)}${slot(right)}`).join('')}
        <div class="floor__hall" style="grid-row: 1 / span ${floor.rows.length}" aria-hidden="true"><span>Pasillo</span></div>
      </div>
    </section>`).join('');

  const state = selected && roomState(selected);
  const hidden = selected && `<input type="hidden" name="volver" value="mapa"><input type="hidden" name="f_fecha" value="${esc(date)}"><input type="hidden" name="f_pieza" value="${esc(selected.number)}">`;

  // Una pieza fuera de servicio no se puede vender: no lleva formulario, y su error va en el aviso general
  const canRegister = Boolean(selected?.active);
  /**
   * Registrar una reserva en la pieza elegida: llegada la noche del mapa o, si está ocupada, el día en
   * que se desocupa (nunca antes de hoy), por una noche. Abierto si está libre, salvo tras otra acción (ok).
   */
  const registerForm = () => {
    const from = selected.stay?.checkOut ?? date;
    const desde = from < today ? today : from;
    return channelForm({
      room: selected, form: form ?? { desde, hasta: addDays(desde, 1) }, hidden, today, role,
      open: Boolean(channelError || (state === ROOM_STATES.free && date >= today && !ok)),
      error: channelError, cancelUrl: url({ pieza: '' }),
    });
  };

  const detail = roomDetail({
    pieza: filters.pieza, room: selected, stays, today,
    title: selected && `${esc(roomLabel(selected.number))} · ${esc(shortType(selected.type_name))} <span class="badge map-badge ${state.cls}">${state.label}</span>`,
    hint: 'Haz clic en una pieza para registrar una reserva o ver las suyas.',
    hidden,
    form: canRegister ? registerForm() : '',
  });

  const body = `
    <div class="page-head"><h1>Ocupación y Disponibilidad</h1><a class="btn btn--ghost" href="/admin/mapa/aseo${date !== today ? `?fecha=${esc(date)}` : ''}">Hoja de aseo</a></div>
    <form class="filters" method="get" action="/admin/mapa">
      <label class="field"><span>Noche del</span><input type="date" name="fecha" value="${esc(date)}"></label>
      ${filters.pieza ? `<input type="hidden" name="pieza" value="${esc(filters.pieza)}">` : ''}
      <button class="btn btn--primary" type="submit">Ver</button>
      <a class="btn btn--ghost" href="${esc(url({ fecha: today }))}">Hoy</a>
    </form>
    ${alerts({ ok, error: canRegister ? error : error ?? channelError })}
    ${missing ? `<p class="alert alert--warn" role="status">Hay ${plural(missing, 'pieza', 'piezas')} sin asignar esa noche: no aparece${missing === 1 ? '' : 'n'} en el mapa. <a href="/admin/reservas#sin-pieza">Asígnalas en Reservas</a>.</p>` : ''}
    ${legend()}
    <div class="map-layout">
      ${plan}
    </div>
    <section id="detalle" class="map-detail">
      ${detail}
    </section>`;
  return layout({ title: 'Ocupación y Disponibilidad', active: 'mapa', body, role });
}

/* ------------------------------------------------------------------ */
/* Hoja de aseo                                                        */

/**
 * Las piezas para hacer en el día y, en las que siguen ocupadas, la pregunta de si el huésped quiere
 * aseo. Al enviarla se descarga el PDF (housekeeping-pdf.js). answers: respuestas ya dadas, por id de
 * pieza; pending: las que faltaban al enviar.
 */
export function housekeepingPage({ date, rooms, unassigned, answers = {}, pending = [], today, role }) {
  const mapUrl = `/admin/mapa${date !== today ? `?fecha=${date}` : ''}`;
  const answer = (room) => {
    if (!asksGuest(room)) return CLEANING_GROUPS[room.group].cleaning === 'revisar' ? 'Revisar' : 'Sí';
    const option = (value, label) => `<label><input type="radio" name="aseo_${room.id}" value="${value}" required${answers[room.id] === value ? ' checked' : ''}>${label}</label>`;
    return `<div class="yes-no" role="radiogroup" aria-label="¿Quiere aseo en ${esc(roomLabel(room.number))}?">${option('si', 'Sí')}${option('no', 'No')}</div>`;
  };
  const row = (room) => `<tr${pending.includes(room) ? ' class="is-pending"' : ''}>
            <td><strong>${esc(roomLabel(room.number))}</strong><br><small class="muted">${esc(shortType(room.type_name))}</small></td>
            <td>${[...new Set([room.lastNight, room.tonight])].filter(Boolean).map((stay) => `${esc(occupant(stay))} <small class="muted">${dayMonth(stay.checkIn)} → ${dayMonth(stay.checkOut)}</small>`).join('<br>')}${
              room.lateArrival ? '<br><span class="badge badge--warn">Llegada sin registrar</span>' : ''}</td>
            <td>${room.people.map(esc).join('<br>')}</td>
            <td>${answer(room)}</td>
          </tr>`;
  const rows = Object.entries(CLEANING_GROUPS).map(([key, { label, help }]) => {
    const list = rooms.filter((room) => room.group === key);
    return list.length ? `<tr class="group-row"><th colspan="4">${label} <span>${plural(list.length, 'pieza', 'piezas')} · ${asksGuest({ group: key }) ? '¿el huésped quiere aseo?' : help}</span></th></tr>
          ${list.map(row).join('')}` : '';
  }).join('');

  const form = `<form method="post" action="/admin/mapa/aseo/pdf">
      <input type="hidden" name="fecha" value="${esc(date)}">
      <div class="table-wrap">
        <table class="table table--cleaning">
          <thead><tr><th>Pieza</th><th>Huésped</th><th>Personas</th><th>Aseo</th></tr></thead>
          <tbody>
          ${rows}
          </tbody>
        </table>
      </div>
      <div class="form-foot">
        <button class="btn btn--primary" type="submit">Descargar PDF</button>
        <small class="muted">La hoja no lleva nombres. Las respuestas no se guardan: al salir de esta página hay que responder de nuevo.</small>
      </div>
    </form>`;

  const body = `
    <div class="page-head"><h1>Hoja de aseo</h1><a class="btn btn--ghost" href="${esc(mapUrl)}">← Volver al mapa</a></div>
    <p class="muted">Piezas para hacer el <strong>${weekday(date)} ${formatDate(date)}</strong>: donde alguien durmió la noche anterior o llega alguien ese día. En las que siguen ocupadas, anota si el huésped quiere aseo y descarga la hoja para entregarla a la mucama.</p>
    <form class="filters" method="get" action="/admin/mapa/aseo">
      <label class="field"><span>Día</span><input type="date" name="fecha" value="${esc(date)}"></label>
      <button class="btn btn--primary" type="submit">Ver</button>
      <a class="btn btn--ghost" href="/admin/mapa/aseo">Hoy</a>
    </form>
    ${alerts({ error: pending.length ? `Falta anotar si quieren aseo en ${pending.map((room) => roomLabel(room.number)).join(', ')}.` : '' })}
    ${unassigned ? '<p class="alert alert--warn" role="status">Hay reservas de la noche anterior o de esa noche sin pieza asignada: no salen en la hoja. <a href="/admin/reservas#sin-pieza">Asígnalas en Reservas</a>.</p>' : ''}
    ${rooms.length ? form : '<p class="card">No hay piezas para hacer ese día.</p>'}`;
  return layout({ title: 'Hoja de aseo', active: 'mapa', body, role });
}

/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Libro de novedades                                                  */

const LOG_FILTER_KEYS = ['q', 'desde', 'hasta'];

const shortDate = (iso) => `${weekday(iso)} ${formatDate(iso)}`;
const shiftName = ({ date, shift }) => `${SHIFTS[shift].name} · ${shortDate(date)}`;
const shiftOf = ({ date, shift }) => `${SHIFTS[shift].name} del ${shortDate(date)}`;
const shiftHours = (shift) => `${SHIFTS[shift].from}–${SHIFTS[shift].to}`;

/* ------------------------------------------------------------------ */
/* Bienvenida al turno                                                 */

/**
 * Novedad general del turno anterior (o, si faltó, aviso y la última disponible)
 * y la tabla de habitaciones libres por noche.
 */
export function welcomePage({ current, previous, report, isPrevious, desde, days, types, occupancy, today, role }) {
  const reportBlock = (r) => `<h3>${esc(shiftName(r))}</h3>
      <p class="report-meta muted">Escrita por <strong>${esc(r.author)}</strong> el ${esc(shortDate(r.createdDate))} a las ${esc(r.createdTime)}</p>
      <div class="entry-text report-text">${esc(r.body)}</div>`;

  let content;
  if (report && isPrevious) {
    content = reportBlock(report);
  } else if (report) {
    content = `<p class="alert alert--warn" role="status">La ${esc(shiftOf(previous))} terminó sin novedad general. <a href="/admin/novedades">Escríbela en Novedades</a>.</p>
      <p class="muted">Última novedad disponible:</p>
      ${reportBlock(report)}`;
  } else {
    content = '<p class="muted">Todavía no hay novedades de turnos anteriores en el libro.</p>';
  }

  const url = ({ desde: from } = {}, hash = '') => `/admin/bienvenida${from && from !== today ? `?desde=${from}` : ''}${hash}`;

  const body = `
    <div class="page-head"><h1>Bienvenida</h1></div>
    <p class="muted">Turno actual: <strong>${esc(shiftName(current))}</strong> (${shiftHours(current.shift)}).</p>
    <section class="card welcome-report" aria-labelledby="novedad-titulo">
      <h2 id="novedad-titulo">Novedad del turno anterior</h2>
      ${content}
      <p class="welcome-report__more"><a href="/admin/novedades">Ver el libro de novedades</a></p>
    </section>
    ${occupancyTable({ desde, days, types, rows: occupancy, today, url })}`;
  return layout({ title: 'Bienvenida', active: 'bienvenida', body, role });
}

export function logbookPage({
  shifts, from, to, limited, missingCount, current, previous, currentDone, previousDone, filters, author, role, ok, error, formError, form = {},
}) {
  const hidden = LOG_FILTER_KEYS.map((k) => `<input type="hidden" name="f_${k}" value="${esc(filters[k])}">`).join('');

  // El formulario ofrece solo los turnos (el anterior o el actual) que aún no tienen su novedad general.
  // Si falta la del anterior, va primero y elegida.
  const open = [!previousDone && [previous, 'terminado'], !currentDone && [current, 'actual']].filter(Boolean);
  const turno = form.turno ?? (open[0] ? shiftKey(open[0][0]) : '');
  const formCard = open.length
    ? `<form method="post" action="/admin/novedades" class="grid-form grid-form--2">${hidden}
        <label class="field"><span>Turno</span><select name="turno">${open
          .map(([s, tag]) => `<option value="${esc(shiftKey(s))}"${shiftKey(s) === turno ? ' selected' : ''}>${esc(shiftName(s))} (${tag})</option>`)
          .join('')}</select></label>
        <label class="field"><span>Recepcionista</span><input type="text" name="autor" value="${esc(form.autor ?? author)}" maxlength="60" required autocomplete="name" placeholder="Tu nombre"></label>
        <label class="field field--full"><span>Novedad general</span><textarea name="texto" rows="10" maxlength="10000" required placeholder="Todo lo ocurrido en el turno: huéspedes, llegadas y salidas, caja, mantención, pendientes para el turno siguiente… Si no hubo novedades, escribe «Sin novedades».">${esc(form.texto)}</textarea></label>
        <div class="form-foot field--full">
          <button class="btn btn--primary" type="submit">Guardar novedad general</button>
          <small class="muted">Escríbela al terminar el turno. Hay una sola por turno y, una vez guardada, no se puede editar ni borrar.</small>
        </div>
      </form>`
    : '<p class="muted">La novedad general de este turno ya está escrita.</p>';

  const reportCell = (s) => {
    if (s.report) return `<div class="entry-text">${esc(s.report.body)}</div>`;
    if (s.missing) return '<span class="badge badge--warn">Falta novedad general</span>';
    return '<span class="badge badge--off">En curso</span>';
  };
  const byCell = (s) => (s.report
    ? `${esc(s.report.author)}<br><small class="muted">${esc(`${s.report.createdDate !== s.date ? `${shortDate(s.report.createdDate)} ` : ''}${s.report.createdTime}`)}</small>`
    : '—');
  const rows = shifts.map((s) => `<tr${s.missing ? ' class="is-pending"' : ''}>
            <td>${esc(shiftName(s))}<br><small class="muted">${shiftHours(s.shift)}${s.current ? ' · turno actual' : ''}</small></td>
            <td>${reportCell(s)}</td>
            <td>${byCell(s)}</td>
          </tr>`).join('');
  const empty = filters.q ? 'No hay novedades con esos filtros.' : 'Todavía no hay novedades generales en estos días.';

  const body = `
    <div class="page-head"><h1>Libro de novedades</h1></div>
    <p class="muted">Turno actual: <strong>${esc(shiftName(current))}</strong> (${shiftHours(current.shift)}). Cada turno termina con su <strong>novedad general</strong>: todo lo ocurrido, en un solo texto. Turnos: Mañana 07:00–15:00, Tarde 15:00–23:00 y Noche 23:00–07:00 (la Noche es del día en que empieza).</p>
    ${alerts({ ok, error })}
    ${previousDone ? '' : `<p class="alert alert--warn" role="status">La ${esc(shiftOf(previous))} terminó sin novedad general. Escríbela abajo: la puede anotar quien esté de turno.</p>`}

    <section class="card">
      <h2>Novedad general del turno</h2>
      ${formError ? `<p class="alert alert--error" role="alert">${esc(formError)}</p>` : ''}
      ${formCard}
    </section>

    <h2>Turnos</h2>
    <form method="get" action="/admin/novedades" class="filters">
      <label class="field field--search"><span>Buscar</span><input type="search" name="q" value="${esc(filters.q)}" placeholder="Texto o nombre" maxlength="100"></label>
      <label class="field"><span>Desde</span><input type="date" name="desde" value="${esc(filters.desde)}"></label>
      <label class="field"><span>Hasta</span><input type="date" name="hasta" value="${esc(filters.hasta)}"></label>
      <button class="btn btn--primary" type="submit">Buscar</button>
      <a class="btn btn--ghost" href="/admin/novedades">Limpiar</a>
    </form>
    <p class="muted">Turnos del ${esc(shortDate(from))} al ${esc(shortDate(to))}${
      filters.q || !shifts.length ? '' : missingCount
        ? ` · <strong class="warn">${plural(missingCount, 'turno terminado', 'turnos terminados')} sin novedad general</strong>`
        : ' · ningún turno terminado sin novedad general'}.${
      limited ? ' Se muestran como máximo 100 días: acota las fechas para ver otros.' : ''}</p>
    <div class="table-wrap">
      <table class="table table--logbook">
        <thead><tr><th>Turno</th><th>Novedad general</th><th>Escrita por</th></tr></thead>
        <tbody>
          ${rows || `<tr><td colspan="3" class="empty">${empty}</td></tr>`}
        </tbody>
      </table>
    </div>`;
  return layout({ title: 'Novedades', active: 'novedades', body, role });
}

export function roomTypesPage({ types, rooms, role, ok, error }) {
  const typeOptions = (selected) =>
    types.map((t) => `<option value="${esc(t.slug)}"${t.slug === selected ? ' selected' : ''}>${esc(t.name)}</option>`).join('');
  const body = `
    <div class="page-head"><h1>Habitaciones</h1></div>
    <p class="muted">El sitio vende por tipo: la disponibilidad de cada tipo es la cantidad de piezas activas. Los números de pieza solo los ve recepción.</p>
    ${alerts({ ok, error })}

    <h2>Piezas</h2>
    <div class="table-wrap">
      <table class="table table--rooms">
        <thead><tr><th>Número</th><th>Tipo</th><th>Estado</th><th>Uso</th><th></th></tr></thead>
        <tbody>
          ${rooms.map((r) => `<tr${r.active ? '' : ' class="is-off"'}>
            <td><input type="text" name="numero" form="room-${r.id}" value="${esc(r.number)}" maxlength="10" required aria-label="Número de la pieza ${esc(r.number)}"></td>
            <td><select name="tipo" form="room-${r.id}" aria-label="Tipo de la pieza ${esc(r.number)}">${typeOptions(r.room_type)}</select></td>
            <td><select name="estado" form="room-${r.id}" aria-label="Estado de la pieza ${esc(r.number)}">
              <option value="activa"${r.active ? ' selected' : ''}>Activa</option>
              <option value="fuera"${r.active ? '' : ' selected'}>Fuera de servicio</option>
            </select></td>
            <td><small class="muted">${r.uses ? `${r.uses} asignación${r.uses === 1 ? '' : 'es'}` : 'Sin uso'}</small></td>
            <td><div class="actions">
              <form id="room-${r.id}" method="post" action="/admin/habitaciones/piezas/${r.id}"><button class="btn btn--primary btn--sm" type="submit">Guardar</button></form>
              ${r.uses ? '' : `<form method="post" action="/admin/habitaciones/piezas/${r.id}/eliminar"><button class="btn btn--ghost btn--sm" type="submit">Eliminar</button></form>`}
            </div></td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>

    <section class="card">
      <h2>Agregar pieza</h2>
      <form method="post" action="/admin/habitaciones/piezas" class="inline-form">
        <label class="field"><span>Número</span><input type="text" name="numero" maxlength="10" required placeholder="Ej.: 201"></label>
        <label class="field"><span>Tipo</span><select name="tipo">${typeOptions(types[0]?.slug)}</select></label>
        <button class="btn btn--primary" type="submit">Agregar</button>
      </form>
    </section>

    <h2>Tipos</h2>
    <form method="post" action="/admin/habitaciones/tipos" class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Tipo</th><th>Piezas activas</th><th>Personas por habitación</th></tr></thead>
          <tbody>
            ${types.map((t) => `<tr>
              <td>${esc(t.name)}</td>
              <td>${t.total_rooms}</td>
              <td><input type="number" name="guests_${esc(t.slug)}" min="1" max="10" value="${t.max_guests}" required aria-label="Personas por ${esc(t.name)}"></td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <p class="muted">Total: ${types.reduce((sum, t) => sum + t.total_rooms, 0)} piezas activas.</p>
      <button class="btn btn--primary" type="submit">Guardar capacidad</button>
    </form>`;
  return layout({ title: 'Habitaciones', active: 'habitaciones', body, role });
}
