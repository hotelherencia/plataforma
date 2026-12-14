import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { resetDb, rutFor, companionsFor, pdfText } from './helpers.js';

process.env.RATE_LIMIT_BOOKINGS = '1000';
process.env.ADMIN_PASSWORD = 'clave-de-prueba';
process.env.RECEPCION_PASSWORD = 'clave-recepcion-de-prueba';
process.env.SESSION_SECRET = 'secreto-de-prueba-para-tests';

const { createApp } = await import('../server/app.js');
const { closePool, query } = await import('../server/db.js');
const { todayInChile, addDays } = await import('../server/lib/dates.js');
const { currentShift, previousShift, shiftKey } = await import('../server/lib/logbook.js');

let server;
let base;
const llegada = addDays(todayInChile(), 40);
const salida = addDays(llegada, 2);

const post = (path, body, headers = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

const payload = (o = {}) => ({
  llegada, salida, huespedes: 2, habitaciones: { doble: 1 }, nombre: 'Luis Soto', acompanantes: companionsFor(o.huespedes ?? 2), rut: rutFor(50),
  correo: 'luis@correo.cl', telefono: '+56 9 8765 4321', acepta: true, website: '', ...o,
});

before(async () => {
  await resetDb();
  await new Promise((resolve) => {
    server = createApp().listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  await closePool();
});

test('GET /api/availability responde tipos y noches', async () => {
  const res = await fetch(`${base}/api/availability?llegada=${llegada}&salida=${salida}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.noches, 2);
  assert.deepEqual(body.tipos.map((t) => t.slug), ['single', 'doble', 'matrimonial', 'matrimonial-plus', 'triple']);
});

test('GET /api/availability con fechas inválidas → 422 con errores por campo', async () => {
  const res = await fetch(`${base}/api/availability?llegada=2000-01-01&salida=2000-01-02`);
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error, 'INVALID');
  assert.ok(body.errors.llegada);
});

test('POST /api/bookings crea la reserva (201) y luego aplica el límite (409)', async () => {
  let res = await post('/api/bookings', payload());
  assert.equal(res.status, 201);
  const ok = await res.json();
  assert.match(ok.codigo, /^HH-/);
  assert.deepEqual(ok.habitaciones, [{ slug: 'doble', nombre: 'Habitación Doble', cantidad: 1 }]);
  assert.deepEqual(ok.acompanantes, ['Acompañante 2']);

  res = await post('/api/bookings', payload({ habitaciones: { matrimonial: 2 }, huespedes: 3 }));
  assert.equal(res.status, 409);
  const limit = await res.json();
  assert.equal(limit.error, 'LIMIT_REACHED');
  assert.equal(limit.restantes, 1);
});

test('POST /api/bookings con JSON malformado → 400', async () => {
  const res = await post('/api/bookings', '{"llegada":');
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'BAD_REQUEST');
});

test('el sitio se sirve, pero no el código del servidor ni el .env', async () => {
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/js/rut.js`)).status, 200);
  for (const path of ['/.env', '/server/db.js', '/package.json', '/../.env', '/%2e%2e/.env']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
});

test('panel: login, sesión y protección de origen', async () => {
  let res = await fetch(`${base}/admin/reservas`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/login');

  const form = (password) =>
    fetch(`${base}/admin/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password }),
    });

  assert.equal((await form('incorrecta')).status, 401);

  res = await form('clave-de-prueba');
  assert.equal(res.status, 302);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  assert.match(res.headers.get('set-cookie'), /HttpOnly/);

  res = await fetch(`${base}/admin/reservas`, { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /HH-[A-Z2-9]{6}/);

  res = await fetch(`${base}/admin/reservas`, { headers: { cookie: 'hh_admin=999999999999999.firmafalsa' }, redirect: 'manual' });
  assert.equal(res.status, 302, 'una cookie con firma falsa no da acceso');

  res = await fetch(`${base}/admin/habitaciones`, {
    method: 'POST',
    headers: { cookie, origin: 'https://sitio-malicioso.example', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'total_single=0',
  });
  assert.equal(res.status, 403);
});

test('panel: roles Recepcionista y Administrador', async () => {
  const loginAs = async (password) => {
    const res = await fetch(`${base}/admin/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password }),
    });
    assert.equal(res.status, 302);
    return res.headers.get('set-cookie').split(';')[0];
  };
  const get = (cookie, path) => fetch(base + path, { headers: { cookie }, redirect: 'manual' });
  const tabs = (html) => [...html.match(/<nav class="tabs"[\s\S]*?<\/nav>/)[0].matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map((m) => m[1]);
  const role = (html) => html.match(/<span class="topbar__role">([^<]+)<\/span>/)?.[1];

  // Recepcionista: sus 4 pestañas, sin Habitaciones
  const recepcion = await loginAs('clave-recepcion-de-prueba');
  let html = await (await get(recepcion, '/admin/bienvenida')).text();
  assert.deepEqual(tabs(html), ['Bienvenida', 'Ocupación y Disponibilidad', 'Reservas', 'Novedades']);
  assert.equal(role(html), 'Recepcionista');
  for (const path of ['/admin/bienvenida', '/admin/mapa', '/admin/reservas', '/admin/novedades']) {
    assert.equal((await get(recepcion, path)).status, 200, path);
  }
  html = await (await get(recepcion, '/admin/reservas')).text();
  assert.doesNotMatch(html, /href="\/admin\/habitaciones"/, 'Reservas no enlaza a Habitaciones');
  assert.match(html, /pídeselo a un Administrador/);

  let res = await get(recepcion, '/admin/habitaciones');
  assert.equal(res.status, 403);
  html = await res.text();
  assert.match(html, /No tienes acceso a Habitaciones/);
  assert.equal(role(html), 'Recepcionista');
  assert.doesNotMatch(html, /Habitaciones<\/a>/, 'la página "Sin acceso" no ofrece la pestaña');

  // Sus formularios tampoco: la pieza no se crea
  res = await fetch(`${base}/admin/habitaciones/piezas`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: recepcion, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ numero: '901', tipo: 'doble' }),
  });
  assert.equal(res.status, 403);
  assert.equal((await query(`SELECT count(*)::int AS n FROM rooms WHERE number = '901'`)).rows[0].n, 0);

  // Administrador: las 5 pestañas y Habitaciones
  const admin = await loginAs('clave-de-prueba');
  html = await (await get(admin, '/admin/bienvenida')).text();
  assert.deepEqual(tabs(html), ['Bienvenida', 'Ocupación y Disponibilidad', 'Reservas', 'Novedades', 'Habitaciones']);
  assert.equal(role(html), 'Administrador');
  assert.equal((await get(admin, '/admin/habitaciones')).status, 200);
  assert.match(await (await get(admin, '/admin/reservas')).text(), /<a href="\/admin\/habitaciones">Habitaciones<\/a>/);

  // Cambiar el rol de la cookie invalida la firma; el formato antiguo (sin rol) tampoco vale
  const [, token] = recepcion.split('=');
  const [, exp, firma] = token.split('.');
  assert.equal((await get(`hh_admin=admin.${exp}.${firma}`, '/admin/habitaciones')).headers.get('location'), '/admin/login');
  assert.equal((await get(`hh_admin=${exp}.${firma}`, '/admin/bienvenida')).headers.get('location'), '/admin/login');
  assert.equal((await get(`hh_admin=otro.${exp}.${firma}`, '/admin/bienvenida')).headers.get('location'), '/admin/login');
});

test('panel: Bienvenida es la página de inicio, con la novedad del turno anterior y la tabla de ocupación', async () => {
  const login = await fetch(`${base}/admin/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: 'clave-de-prueba' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const get = (path) => fetch(base + path, { headers: { cookie }, redirect: 'manual' });
  const hoy = todayInChile();
  const en30 = addDays(hoy, 30);

  // Al entrar al panel se abre Bienvenida; la antigua /admin/ocupacion también lleva ahí
  let res = await get('/admin');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/bienvenida');
  res = await get('/admin/ocupacion');
  assert.equal(res.headers.get('location'), '/admin/bienvenida');
  res = await get(`/admin/ocupacion?desde=${en30}`);
  assert.equal(res.headers.get('location'), `/admin/bienvenida?desde=${en30}#ocupacion`);

  res = await get('/admin/bienvenida');
  assert.equal(res.status, 200);
  let html = await res.text();
  assert.match(html, /<title>Bienvenida · Panel Hotel Herencia<\/title>/);
  assert.match(html, /<h1>Bienvenida<\/h1>/);
  assert.deepEqual(
    [...html.match(/<nav class="tabs"[\s\S]*?<\/nav>/)[0].matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map((m) => m[1]),
    ['Bienvenida', 'Ocupación y Disponibilidad', 'Reservas', 'Novedades', 'Habitaciones']
  );
  assert.match(html, /<a href="\/admin\/bienvenida" aria-current="page">Bienvenida<\/a>/);
  assert.match(html, /Turno actual: <strong>(Mañana|Tarde|Noche) · /);

  // Novedad del turno anterior (la muestra el test de Novedades): con el libro vacío no hay aviso
  assert.match(html, /<h2 id="novedad-titulo">Novedad del turno anterior<\/h2>/);
  assert.match(html, /Todavía no hay novedades de turnos anteriores en el libro\./);
  assert.doesNotMatch(html, /terminó sin novedad general/);

  // Debajo, la tabla: 30 noches; desde la 6ª llevan is-extra (ocultas por CSS)
  assert.ok(html.indexOf('id="novedad-titulo"') < html.indexOf('id="ocupacion"'), 'la tabla va bajo la novedad');
  const rowClasses = (page) => [...page.matchAll(/<tr(?: class="([^"]*)")?>\s*<th scope="row">/g)].map((m) => m[1] ?? '');
  let rows = rowClasses(html);
  assert.equal(rows.length, 30);
  assert.equal(rows[0], 'is-today', 'la primera noche es hoy');
  assert.ok(rows.slice(0, 5).every((cls) => !cls.includes('is-extra')), 'las 5 primeras se ven');
  assert.ok(rows.slice(5).every((cls) => cls.includes('is-extra')), 'las otras 25 esperan "Mostrar más"');
  assert.match(html, /<section id="ocupacion" class="occupancy-section"[^>]*>\s*<div class="page-head">\s*<h2 id="ocupacion-titulo">Habitaciones libres por noche<\/h2>/);
  assert.match(html, /<details class="more">\s*<summary class="btn btn--ghost"><span class="more__show">Mostrar más<\/span><span class="more__hide">Mostrar menos<\/span><\/summary>/);
  assert.match(html, new RegExp(`href="/admin/bienvenida\\?desde=${addDays(hoy, -30)}#ocupacion">← 30 días antes</a>`));
  assert.match(html, /href="\/admin\/bienvenida#ocupacion">Hoy<\/a>/);
  assert.match(html, new RegExp(`href="/admin/bienvenida\\?desde=${en30}#ocupacion">30 días después →</a>`));

  html = await (await get(`/admin/bienvenida?desde=${en30}`)).text();
  rows = rowClasses(html);
  assert.equal(rows.length, 30);
  assert.equal(rows[0], '', 'la tabla empieza en desde, no hoy');

  // Ocupación y Disponibilidad ya no tiene la tabla: leyenda, mapa y reservas de la pieza
  html = await (await get('/admin/mapa?pieza=5')).text();
  assert.match(html, /<h1>Ocupación y Disponibilidad<\/h1>/);
  assert.match(html, /<a href="\/admin\/mapa" aria-current="page">Ocupación y Disponibilidad<\/a>/);
  assert.doesNotMatch(html, /id="ocupacion"|Habitaciones libres por noche/);
  assert.ok(html.indexOf('class="map-legend"') < html.indexOf('class="map-layout"'), 'la leyenda va sobre el mapa');
  assert.doesNotMatch(html, /Estado de las piezas la noche del/, 'sin el texto de introducción del mapa');
  assert.ok(html.indexOf('class="map-layout"') < html.indexOf('id="detalle"'), 'el detalle va bajo el mapa');
});

test('panel: Reservas une sitio, otros canales y asignación de piezas', async () => {
  const login = await fetch(`${base}/admin/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: 'clave-de-prueba' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const form = (path, fields) =>
    fetch(base + path, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  const page = async (qs = '') => (await fetch(`${base}/admin/reservas${qs}`, { headers: { cookie } })).text();
  const doblesLibres = async () =>
    (await (await fetch(`${base}/api/availability?llegada=${llegada}&salida=${salida}`)).json()).tipos.find((t) => t.slug === 'doble').disponibles;

  // Las antiguas páginas Llegadas y Bloqueos llevan a Reservas
  let res = await fetch(`${base}/admin/llegadas?desde=${llegada}&hasta=${salida}`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `/admin/reservas?desde=${llegada}&hasta=${salida}`);
  res = await fetch(`${base}/admin/bloqueos`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(res.headers.get('location'), '/admin/reservas');

  let html = await page();
  assert.match(html, /<summary class="btn btn--primary">\+ Registrar reserva<\/summary>/);
  assert.doesNotMatch(html, /Registrar reserva por otro canal/);
  assert.match(html, /<option value="airbnb">Airbnb<\/option>/);
  assert.match(html, /<option value="fisico">Físico<\/option>/);
  assert.match(html, /class="group-row"><th colspan="5">Próximas/);
  assert.match(html, /Sitio web/);
  assert.doesNotMatch(html, /href="\/admin\/(llegadas|bloqueos)"/, 'el menú ya no tiene Llegadas ni Bloqueos');
  assert.doesNotMatch(html, /fuera de servicio\)/i, 'el formulario no ofrece bloquear por fuera de servicio');
  assert.doesNotMatch(html, /Asignar automáticamente|asignaciones\/auto/, 'no se ofrece la asignación automática');
  res = await form('/admin/asignaciones/auto', { hasta_auto: llegada });
  assert.equal(res.status, 404, 'la ruta de asignación automática ya no existe');

  // Reserva por otro canal: sin canal → error dentro del formulario (desplegado)
  const antes = await doblesLibres();
  const datos = { tipo: 'doble', desde: llegada, hasta: salida, cantidad: '1', nota: 'HMX-777' };
  res = await form('/admin/reservas/otros-canales', datos);
  assert.equal(res.status, 422);
  html = await res.text();
  assert.match(html, /Elige el canal de venta\./);
  assert.match(html, /<details id="registrar" class="card collapsible" open>/);
  assert.equal(await doblesLibres(), antes);

  res = await form('/admin/reservas/otros-canales', { ...datos, canal: 'airbnb' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/reservas?ok=otro-canal-registrada');
  assert.equal(await doblesLibres(), antes - 1);

  html = await page('?origen=otros');
  assert.match(html, /<span class="badge badge--off">Airbnb<\/span>/);
  assert.match(html, /HMX-777/);
  assert.doesNotMatch(html, /HH-[A-Z2-9]{6}/, 'el filtro Origen deja fuera las del sitio');

  // Asignar una pieza desde la lista vuelve a la misma vista filtrada
  const assignForm = html.match(/<input type="hidden" name="kind" value="block"><input type="hidden" name="id" value="(\d+)">\s*<select name="room_id"[^>]*><option value="(\d+)"/);
  const blockId = assignForm[1];
  res = await form('/admin/asignaciones', { kind: 'block', id: blockId, room_id: assignForm[2], f_origen: 'otros', f_ver: 'activas' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/reservas?origen=otros&ok=asignada');
  assert.match(await page('?origen=otros'), /class="room-chip">\d+<form method="post" action="\/admin\/asignaciones\/\d+\/quitar">/);

  res = await form(`/admin/reservas/otros-canales/${blockId}/eliminar`, { f_origen: 'otros' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/reservas?origen=otros&ok=otro-canal-eliminada');
  assert.equal(await doblesLibres(), antes);
});

test('panel: libro de novedades, una novedad general por turno', async () => {
  const login = await fetch(`${base}/admin/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: 'clave-de-prueba' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const form = (path, fields) =>
    fetch(base + path, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  const page = async (cookies = cookie) => (await fetch(`${base}/admin/novedades`, { headers: { cookie: cookies } })).text();
  const previo = shiftKey(previousShift(currentShift()));
  const previoRe = previo.replace('|', '\\|'); // el valor lleva "|", que en una RegExp es alternativa

  // El turno anterior terminó sin novedad general: hay aviso y el formulario lo ofrece primero
  let html = await page();
  assert.match(html, /<a href="\/admin\/novedades" aria-current="page">Novedades<\/a>/);
  assert.match(html, /Novedad general del turno/);
  assert.match(html, /terminó sin novedad general\. Escríbela abajo/);
  assert.match(html, new RegExp(`<option value="${previoRe}" selected>`));
  assert.match(html, /name="autor" value=""/, 'sin cookie, el nombre parte vacío');
  assert.match(html, /Todavía no hay novedades generales en estos días\./);

  // Con un error, el formulario vuelve con lo escrito
  let res = await form('/admin/novedades', { autor: 'Ana', turno: previo, texto: '   ' });
  assert.equal(res.status, 422);
  html = await res.text();
  assert.match(html, /Escribe la novedad general del turno\./);
  assert.match(html, /name="autor" value="Ana"/);

  // Guardar: vuelve a la misma vista filtrada y recuerda el nombre
  res = await form('/admin/novedades', { autor: 'Ana Pérez', turno: previo, texto: 'Caja cuadrada <b>\nSin pendientes.', f_q: 'caja' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/novedades?q=caja&ok=novedad-guardada');
  assert.match(res.headers.get('set-cookie'), /^hh_autor=Ana%20P%C3%A9rez; Path=\/admin; HttpOnly; SameSite=Strict; Max-Age=\d+/);
  const autor = res.headers.get('set-cookie').split(';')[0];

  html = await page(`${cookie}; ${autor}`);
  assert.doesNotMatch(html, /terminó sin novedad general/, 'el aviso desaparece');
  assert.match(html, /name="autor" value="Ana Pérez"/);
  assert.doesNotMatch(html, new RegExp(`<option value="${previoRe}"`), 'ese turno ya no se ofrece');
  assert.match(html, /\(actual\)<\/option><\/select>/);
  assert.match(html, /Caja cuadrada &lt;b&gt;\nSin pendientes\./, 'el texto se escapa y conserva sus líneas');

  // Bienvenida muestra la novedad del turno anterior, con quién la escribió, la fecha y la hora
  const bienvenida = await (await fetch(`${base}/admin/bienvenida`, { headers: { cookie } })).text();
  const { shift: turnoPrevio } = previousShift(currentShift());
  assert.match(bienvenida, new RegExp(`<h3>${{ manana: 'Mañana', tarde: 'Tarde', noche: 'Noche' }[turnoPrevio]} · \\S+ \\d{2}/\\d{2}/\\d{4}</h3>`));
  assert.match(bienvenida, /Escrita por <strong>Ana Pérez<\/strong> el \S+ \d{2}\/\d{2}\/\d{4} a las \d{2}:\d{2}/);
  assert.match(bienvenida, /<div class="entry-text report-text">Caja cuadrada &lt;b&gt;\nSin pendientes\.<\/div>/);
  assert.doesNotMatch(bienvenida, /terminó sin novedad general/);

  // Una sola por turno, y no hay forma de editar ni borrar
  res = await form('/admin/novedades', { autor: 'Luis', turno: previo, texto: 'Otra.' });
  assert.equal(res.status, 422);
  assert.match(await res.text(), /ya tiene su novedad general\./);
  res = await form('/admin/novedades/1/resolver', { resuelta_por: 'Luis' });
  assert.equal(res.status, 404);
  res = await form('/admin/novedades/1/eliminar', {});
  assert.equal(res.status, 404);
});

test('POST /api/bookings pide los acompañantes y Reservas los muestra y los encuentra', async () => {
  const datos = { rut: rutFor(60), correo: 'familia@correo.cl', huespedes: 3, habitaciones: { triple: 1 } };
  let res = await post('/api/bookings', payload({ ...datos, acompanantes: ['Rosa Muñoz', 'A'] }));
  assert.equal(res.status, 422);
  assert.deepEqual((await res.json()).errors, { acompanante_3: 'Escribe el nombre completo del huésped 3.' });

  res = await post('/api/bookings', payload({ ...datos, acompanantes: ['Rosa Muñoz', 'Tomás <Muñoz>'] }));
  assert.equal(res.status, 201);
  const { codigo, acompanantes } = await res.json();
  assert.deepEqual(acompanantes, ['Rosa Muñoz', 'Tomás <Muñoz>']);

  const login = await fetch(`${base}/admin/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: 'clave-de-prueba' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const html = await (await fetch(`${base}/admin/reservas?q=${encodeURIComponent('tomás')}`, { headers: { cookie } })).text();
  assert.match(html, new RegExp(codigo));
  assert.match(html, /Acompañantes: Rosa Muñoz, Tomás &lt;Muñoz&gt;/, 'se muestran escapados');
});

test('panel: el mapa muestra las piezas de ambos pisos y, al hacer clic, sus reservas con sus acciones', async () => {
  // La base de prueba usa las piezas 101–117: se agregan las del plano (1 a 8 y 9 a 17)
  await query(`INSERT INTO rooms (number, room_type) VALUES
    ('1', 'single'), ('2', 'single'), ('3', 'doble'), ('4', 'doble'), ('5', 'doble'), ('6', 'doble'), ('7', 'matrimonial'), ('8', 'matrimonial'),
    ('9', 'matrimonial'), ('10', 'matrimonial'), ('11', 'doble'), ('12', 'doble'), ('13', 'matrimonial'), ('14', 'doble'),
    ('15', 'matrimonial'), ('16', 'matrimonial-plus'), ('17', 'triple')`);
  const hoy = todayInChile();
  let res = await post('/api/bookings', payload({ rut: rutFor(70), correo: 'mapa@correo.cl', llegada: hoy, salida: addDays(hoy, 2) }));
  assert.equal(res.status, 201);
  const { codigo } = await res.json();
  const bookingId = (await query('SELECT id FROM bookings WHERE code = $1', [codigo])).rows[0].id;
  const pieza5 = (await query(`SELECT id FROM rooms WHERE number = '5'`)).rows[0].id;
  // Otra reserva para una pieza del segundo piso
  res = await post('/api/bookings', payload({ rut: rutFor(71), correo: 'mapa2@correo.cl', nombre: 'Clara Ríos', llegada: hoy, salida: addDays(hoy, 1) }));
  assert.equal(res.status, 201);
  const codigo2 = (await res.json()).codigo;
  const bookingId2 = (await query('SELECT id FROM bookings WHERE code = $1', [codigo2])).rows[0].id;
  const pieza12 = (await query(`SELECT id FROM rooms WHERE number = '12'`)).rows[0].id;

  const login = await fetch(`${base}/admin/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: 'clave-de-prueba' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const form = (path, fields) =>
    fetch(base + path, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  const page = async (qs = '') => (await fetch(`${base}/admin/mapa${qs}`, { headers: { cookie } })).text();
  const volver = { volver: 'mapa', f_fecha: hoy, f_pieza: '5' };

  // Asignar desde el mapa vuelve al mapa
  res = await form('/admin/asignaciones', { kind: 'booking', id: bookingId, room_id: pieza5, ...volver });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/mapa?pieza=5&ok=asignada');

  // También desde una pieza del segundo piso
  res = await form('/admin/asignaciones', { kind: 'booking', id: bookingId2, room_id: pieza12, volver: 'mapa', f_fecha: hoy, f_pieza: '12' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/mapa?pieza=12&ok=asignada');

  let html = await page();
  assert.match(html, /<a href="\/admin\/mapa" aria-current="page">Ocupación y Disponibilidad<\/a>/);
  assert.deepEqual([...html.matchAll(/<h2>([^<]+)<\/h2>\s*<div class="floor__grid">/g)].map((m) => m[1]), ['Primer piso', 'Segundo piso']);
  assert.deepEqual(
    [...html.matchAll(/class="map-room__number">([^<]+)</g)].map((m) => m[1]),
    Array.from({ length: 17 }, (_, i) => `HAB-${String(i + 1).padStart(2, '0')}`)
  );
  // La 17 va sola a la izquierda: a su derecha queda un espacio vacío, no una pieza "No existe"
  assert.match(html, /aria-label="HAB-17: Disponible">[\s\S]*?<\/a><div class="map-slot" aria-hidden="true"><\/div>/);
  assert.doesNotMatch(html, /No existe/);
  assert.match(html, /<div class="floor__hall" style="grid-row: 1 \/ span 5"/);
  assert.match(html, /<a class="map-room is-confirmed" href="\/admin\/mapa\?pieza=5#detalle" aria-label="HAB-05: Confirmada">/);
  assert.match(html, /<a class="map-room is-free" href="\/admin\/mapa\?pieza=6#detalle"/);
  assert.match(html, /<a class="map-room is-confirmed" href="\/admin\/mapa\?pieza=12#detalle" aria-label="HAB-12: Confirmada">/);
  assert.match(html, /<a class="map-room is-free" href="\/admin\/mapa\?pieza=13#detalle"/);
  assert.match(html, /Haz clic en una pieza para registrar una reserva o ver las suyas\./);

  // Cada pieza muestra el nombre de su estado (la 13, fuera de servicio)
  const estados = (h) => Object.fromEntries(
    [...h.matchAll(/<a class="map-room [\s\S]*?<\/a>/g)]
      .map(([pieza]) => [pieza.match(/map-room__number">HAB-0*(\d+)</)[1], pieza.match(/map-room__state">([^<]+)</)[1]])
  );
  await query(`UPDATE rooms SET active = false WHERE number = '13'`);
  html = await page();
  assert.equal(Object.keys(estados(html)).length, 17);
  assert.deepEqual([5, 6, 12, 13].map((n) => estados(html)[n]), ['Confirmada', 'Disponible', 'Confirmada', 'No vendible']);
  assert.match(html, /aria-label="HAB-13: No vendible">/);
  const leyenda = html.match(/<ul class="map-legend"[\s\S]*?<\/ul>/)[0];
  assert.deepEqual(
    [...leyenda.matchAll(/<span class="map-swatch ([\w-]+)"><\/span><span><strong>([^<]+)</g)].map((m) => [m[1], m[2]]),
    [['is-confirmed', 'Confirmada'], ['is-staying', 'En estadía'], ['is-free', 'Disponible'], ['is-off', 'No vendible']]
  );

  // Registrar la llegada desde el mapa: Confirmada → En estadía, y anularla la devuelve. La otra reserva no cambia
  const llegada5 = { kind: 'booking', id: bookingId, ...volver };
  assert.match(await page('?pieza=5'), /action="\/admin\/reservas\/llegada"/);
  res = await form('/admin/reservas/llegada', llegada5);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/mapa?pieza=5&ok=llegada-registrada');
  html = await page('?pieza=5&ok=llegada-registrada');
  assert.deepEqual([estados(html)[5], estados(html)[12]], ['En estadía', 'Confirmada']);
  assert.match(html, /Llegada registrada\./);
  assert.match(html, /<span class="badge badge--stay">En estadía<\/span>/);
  assert.match(html, /class="group-row"><th colspan="5">Alojados/);
  assert.doesNotMatch(html, /action="\/admin\/reservas\/llegada"/, 'ya no ofrece registrarla');
  res = await form('/admin/reservas/llegada', llegada5);
  assert.equal(res.status, 422);
  assert.match(await res.text(), /ya estaba registrada/);
  res = await form('/admin/reservas/llegada/anular', llegada5);
  assert.equal(res.headers.get('location'), '/admin/mapa?pieza=5&ok=llegada-anulada');
  html = await page('?pieza=5');
  assert.equal(estados(html)[5], 'Confirmada');
  assert.match(html, /class="group-row"><th colspan="5">Llegan hoy/);

  // Quien debía llegar antes de hoy y no tiene llegada registrada queda en su propio grupo
  await query('UPDATE bookings SET check_in = check_in - 1 WHERE id = $1', [bookingId]);
  assert.match(await page('?pieza=5'), /class="group-row"><th colspan="5">Llegada sin registrar/);
  await query('UPDATE bookings SET check_in = check_in + 1 WHERE id = $1', [bookingId]);

  // Pieza del segundo piso: la misma tabla y las mismas acciones, volviendo al mapa
  html = await page('?pieza=12');
  assert.match(html, /HAB-12 · Doble/);
  assert.match(html, new RegExp(`<strong>${codigo2}</strong>`));
  assert.match(html, /Cancelar…/);
  assert.match(html, /<input type="hidden" name="f_pieza" value="12">/);
  assert.match(html, /<a class="map-room is-confirmed" href="\/admin\/mapa\?pieza=12#detalle" aria-current="true"/);

  // Al elegir la pieza: la misma tabla de Reservas, con sus acciones
  html = await page('?pieza=5');
  assert.match(html, /<h2>HAB-05 · Doble/);
  assert.match(html, new RegExp(`<strong>${codigo}</strong>`));
  assert.match(html, /<th>Estadía<\/th><th>Reserva<\/th><th>Huésped<\/th><th>Piezas<\/th><th>Estado<\/th>/);
  assert.match(html, /Cancelar…/);
  assert.match(html, /<input type="hidden" name="volver" value="mapa">/);
  const assignment = html.match(/action="\/admin\/asignaciones\/(\d+)\/quitar"/)[1];

  // Quitar la pieza desde el mapa vuelve al mapa; la reserva queda sin pieza
  res = await form(`/admin/asignaciones/${assignment}/quitar`, volver);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/mapa?pieza=5&ok=quitada');
  html = await page('?pieza=5');
  assert.match(html, /HAB-05 no tiene reservas vigentes\./);
  assert.match(html, /Hay 1 pieza sin asignar esa noche/);


  assert.match(await page('?pieza=99'), /HAB-99 no existe\./);
});

test('panel: Reservas muestra cada habitación en 14 noches y, al hacer clic, sus reservas con sus acciones', async () => {
  const hoy = todayInChile();
  const dm = (iso) => `${iso.slice(8)}/${iso.slice(5, 7)}`;
  await query('TRUNCATE room_assignments, booking_items, bookings, blocks RESTART IDENTITY CASCADE');
  await query('DELETE FROM rooms');
  await query(`INSERT INTO rooms (number, room_type, active) VALUES ('1', 'doble', true), ('2', 'doble', true), ('10', 'single', false)`);
  const crear = async (n, desde, hasta, nombre) => {
    const res = await post('/api/bookings', payload({ rut: rutFor(n), correo: `n${n}@correo.cl`, nombre, llegada: desde, salida: hasta }));
    assert.equal(res.status, 201);
    const { codigo } = await res.json();
    return { codigo, id: (await query('SELECT id FROM bookings WHERE code = $1', [codigo])).rows[0].id };
  };
  const ana = await crear(80, hoy, addDays(hoy, 2), 'Ana "la" Soto');
  const luis = await crear(81, addDays(hoy, 20), addDays(hoy, 22), 'Luis Mora');
  const pieza1 = (await query(`SELECT id FROM rooms WHERE number = '1'`)).rows[0].id;

  const login = await fetch(`${base}/admin/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: 'clave-recepcion-de-prueba' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const form = (path, fields) =>
    fetch(base + path, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  const page = async (qs = '') => (await fetch(`${base}/admin/reservas${qs}`, { headers: { cookie } })).text();
  const tabla = (html) => html.match(/<table class="table table--nights">[\s\S]*?<\/table>/)?.[0];
  /** Textos de las 14 celdas de una fila: 'Disponible', 'Confirmada+Sale'… */
  const fila = (html, nombre) => {
    const tr = tabla(html).split('<tr').find((t) => t.includes(`>${nombre}</a>`));
    return [...tr.matchAll(/<a class="night [\w-]+"[^>]*>([^<]+)(<span class="map-room__flag">Sale<\/span>)?<\/a>/g)].map((m) => m[1] + (m[2] ? '+Sale' : ''));
  };
  const detalle = (html) => html.match(/<section id="detalle"[\s\S]*?<\/section>/)[0];
  const sinPieza = (html) => html.match(/<section id="sin-pieza"[\s\S]*?<\/section>/)[0];

  // 14 fechas desde hoy, una fila por pieza (en orden) y la leyenda del mapa
  let html = await page();
  const fechas = [...tabla(html).matchAll(/<th scope="col"[^>]*>(\d\d\/\d\d)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(fechas, Array.from({ length: 14 }, (_, i) => dm(addDays(hoy, i))));
  assert.deepEqual([...tabla(html).matchAll(/>(HAB-\d+)<\/a><small>([^<]+)</g)].map((m) => [m[1], m[2]]), [
    ['HAB-01', 'Doble · 2&nbsp;pers.'], ['HAB-02', 'Doble · 2&nbsp;pers.'], ['HAB-10', 'Single · 1&nbsp;pers.'],
  ]);
  assert.match(html, /<ul class="map-legend"/);
  assert.deepEqual(fila(html, 'HAB-01'), Array(14).fill('Disponible'));
  assert.deepEqual(fila(html, 'HAB-10'), Array(14).fill('No vendible'));
  assert.match(tabla(html), /<tfoot>[\s\S]*Sin pieza asignada<\/a><\/th><td class="has-missing">1<\/td><td class="has-missing">1<\/td><td>–<\/td>/);
  assert.match(detalle(html), /Haz clic en una habitación para ver sus reservas\./);
  assert.match(sinPieza(html), /2 piezas por asignar/);
  assert.match(sinPieza(html), new RegExp(`${ana.codigo}[\\s\\S]*${luis.codigo}`), 'también las de más adelante');

  // Asignar la pieza y registrar la llegada vuelven a la misma pieza
  const volver = { kind: 'booking', id: ana.id, f_ver: 'activas', f_origen: 'todos', f_inicio: '', f_pieza: '1' };
  let res = await form('/admin/asignaciones', { ...volver, room_id: pieza1 });
  assert.equal(res.headers.get('location'), '/admin/reservas?pieza=1&ok=asignada');
  html = await page('?pieza=1');
  assert.deepEqual(fila(html, 'HAB-01'), ['Confirmada', 'Confirmada', 'Disponible+Sale', ...Array(11).fill('Disponible')]);
  assert.match(html, /title="HAB-01 · [^"]+ · Confirmada\nAna &quot;la&quot; Soto · HH-[^"]+"/, 'el huésped, escapado');
  assert.match(detalle(html), /<h2>HAB-01 · Doble<\/h2>/);
  assert.match(detalle(html), new RegExp(ana.codigo));
  assert.match(detalle(html), /Registrar llegada/);
  assert.match(detalle(html), /Cancelar…/);
  assert.doesNotMatch(sinPieza(html), new RegExp(ana.codigo));
  res = await form('/admin/reservas/llegada', volver);
  assert.equal(res.headers.get('location'), '/admin/reservas?pieza=1&ok=llegada-registrada');
  assert.deepEqual(fila(await page(), 'HAB-01').slice(0, 3), ['En estadía', 'En estadía', 'Disponible+Sale']);

  // Navegar 14 noches conserva la pieza, y las acciones conservan la navegación
  const en14 = addDays(hoy, 14);
  assert.ok(html.includes(`href="/admin/reservas?inicio=${en14}&amp;pieza=1#noches">14 noches después →</a>`));
  html = await page(`?inicio=${en14}&pieza=1`);
  assert.ok(tabla(html).includes(`>${dm(en14)}</th>`));
  assert.ok(html.includes(`<input type="hidden" name="f_inicio" value="${en14}">`));
  assert.ok(html.includes('href="/admin/reservas?pieza=1#noches">Hoy</a>'));
  res = await form('/admin/asignaciones', { ...volver, id: luis.id, room_id: pieza1, f_inicio: en14 });
  assert.equal(res.headers.get('location'), `/admin/reservas?inicio=${en14}&pieza=1&ok=asignada`);
  html = await page(`?inicio=${en14}`);
  assert.deepEqual(fila(html, 'HAB-01').slice(5, 9), ['Disponible', 'Confirmada', 'Confirmada', 'Disponible+Sale']);
  assert.match(sinPieza(html), /No hay piezas por asignar\./);

  // Al buscar o filtrar se ve la lista, no la tabla
  for (const qs of ['?q=mora', '?ver=todas', '?origen=sitio', `?desde=${hoy}&hasta=${hoy}`]) {
    html = await page(qs);
    assert.equal(tabla(html), undefined, qs);
    assert.match(html, /<table class="table table--reservations">/, qs);
  }
  assert.match(await page('?q=mora'), new RegExp(luis.codigo));
  assert.match(await page('?pieza=99'), /HAB-99 no existe\./);
});

test('panel: una noche libre de la tabla abre el formulario con la habitación y la fecha, y la registra asignada', async () => {
  const hoy = todayInChile();
  await query('TRUNCATE room_assignments, booking_items, bookings, blocks RESTART IDENTITY CASCADE');
  await query('DELETE FROM rooms');
  await query(`INSERT INTO rooms (number, room_type, active) VALUES ('1', 'doble', true), ('2', 'doble', true), ('10', 'single', false)`);
  // Sesión firmada aquí: el panel acepta 10 ingresos cada 15 minutos y los demás tests ya los usan
  const sesion = `recepcion.${Date.now() + 3_600_000}`;
  const cookie = `hh_admin=${sesion}.${createHmac('sha256', process.env.SESSION_SECRET).update(sesion).digest('base64url')}`;
  const post = (fields) =>
    fetch(`${base}/admin/reservas/otros-canales`, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  const page = async (path = '/admin/reservas') => (await fetch(base + path, { headers: { cookie } })).text();
  /** Enlaces y estados de las 14 noches de una pieza. */
  const noches = (html, nombre) => {
    const tr = html.match(/<table class="table table--nights">[\s\S]*?<\/table>/)[0].split('<tr').find((t) => t.includes(`>${nombre}</a>`));
    return [...tr.matchAll(/<a class="night [\w-]+" href="([^"]+)"[^>]*>([^<]+)/g)].map((m) => ({ href: m[1].replaceAll('&amp;', '&'), estado: m[2] }));
  };
  const formulario = (html) => html.match(/<details id="registrar"[\s\S]*?<\/form>/)[0];
  /** Lo que enviaría el navegador: campos ocultos, fechas y demás valores del formulario. */
  const valores = (f) => Object.fromEntries([...f.matchAll(/<input [^>]*name="([^"]+)"[^>]*?value="([^"]*)"/g)].map((m) => [m[1], m[2]]));

  // Libre desde hoy → formulario. No vendible → sus reservas
  let html = await page();
  const en3 = addDays(hoy, 3);
  assert.equal(noches(html, 'HAB-01')[0].href, `/admin/reservas?pieza=1&nueva=${hoy}#registrar`);
  assert.equal(noches(html, 'HAB-01')[3].href, `/admin/reservas?pieza=1&nueva=${en3}#registrar`);
  assert.equal(noches(html, 'HAB-10')[3].href, '/admin/reservas?pieza=10#detalle');
  assert.match(html, /Clic para registrar una reserva/);
  assert.match(formulario(html), /^<details id="registrar" class="card collapsible">/, 'sin elegir una noche, cerrado');
  assert.match(formulario(html), /<select name="tipo" required>/);
  assert.match(formulario(html), /name="cantidad"/);

  // Al seguir el enlace: abierto, con la habitación y las fechas (una noche)
  html = await page(noches(html, 'HAB-01')[3].href.split('#')[0]);
  let f = formulario(html);
  assert.match(f, /^<details id="registrar" class="card collapsible" open>/);
  assert.match(f, /<strong class="field__fixed">HAB-01 · Doble<\/strong>/);
  assert.doesNotMatch(f, /name="(tipo|cantidad)"/, 'la habitación reemplaza a Tipo y Cantidad');
  assert.match(f, /<a class="btn btn--ghost" href="\/admin\/reservas\?pieza=1#noches">Cancelar<\/a>/);
  const datos = valores(f);
  assert.deepEqual([datos.pieza, datos.desde, datos.hasta], ['1', en3, addDays(en3, 1)]);

  // Registrar 2 noches: queda asignada y se vuelve a la tabla con la habitación elegida
  let res = await post({ ...datos, canal: 'telefono', hasta: addDays(en3, 2), nota: 'Sra. Díaz' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/reservas?pieza=1&ok=otro-canal-registrada');
  html = await page('/admin/reservas?pieza=1&ok=otro-canal-registrada');
  assert.deepEqual(noches(html, 'HAB-01').slice(2, 6).map((n) => n.estado), ['Disponible', 'Confirmada', 'Confirmada', 'Disponible']);
  assert.equal(noches(html, 'HAB-01')[3].href, '/admin/reservas?pieza=1#detalle', 'una noche ocupada lleva a sus reservas');
  assert.match(html.match(/<section id="detalle"[\s\S]*?<\/section>/)[0], /Sra\. Díaz/);
  assert.match(html, /No hay piezas por asignar\./);

  // Si choca con esa reserva: no se registra, y el formulario vuelve abierto con lo escrito
  res = await post({ ...datos, canal: 'airbnb', desde: addDays(hoy, 2), hasta: en3, nota: 'HMX-1' });
  assert.equal(res.status, 302, 'hasta el día en que llega la otra no choca');
  res = await post({ ...datos, canal: 'airbnb', desde: addDays(hoy, 1), hasta: addDays(hoy, 4), nota: 'HMX-2' });
  assert.equal(res.status, 422);
  f = formulario(await res.text());
  assert.match(f, /La pieza 1 ya está ocupada en alguna de esas noches\./);
  assert.match(f, /^<details id="registrar" class="card collapsible" open>/);
  assert.match(f, /HAB-01 · Doble/);
  assert.match(f, /<option value="airbnb" selected>/);
  const otra = valores(f);
  assert.deepEqual([otra.pieza, otra.desde, otra.hasta, otra.nota], ['1', addDays(hoy, 1), addDays(hoy, 4), 'HMX-2']);
  assert.equal((await query('SELECT count(*)::int AS n FROM blocks')).rows[0].n, 2);

  // Navegando a otras fechas se conserva el inicio; las noches pasadas no abren el formulario
  const en14 = addDays(hoy, 14);
  assert.equal(noches(await page(`/admin/reservas?inicio=${en14}`), 'HAB-02')[0].href, `/admin/reservas?inicio=${en14}&pieza=2&nueva=${en14}#registrar`);
  const ayer = addDays(hoy, -1);
  const pasadas = noches(await page(`/admin/reservas?inicio=${ayer}`), 'HAB-02');
  assert.equal(pasadas[0].href, `/admin/reservas?inicio=${ayer}&pieza=2#detalle`);
  assert.equal(pasadas[1].href, `/admin/reservas?inicio=${ayer}&pieza=2&nueva=${hoy}#registrar`);
  for (const qs of [`pieza=2&nueva=${ayer}`, 'pieza=2&nueva=mañana', `nueva=${hoy}`, `pieza=99&nueva=${hoy}`]) {
    assert.match(formulario(await page(`/admin/reservas?${qs}`)), /^<details id="registrar" class="card collapsible">/, qs);
  }
});

test('panel: al hacer clic en una pieza del mapa, ambos roles pueden registrarle una reserva', async () => {
  const hoy = todayInChile();
  const en = (n) => addDays(hoy, n);
  // Sesión firmada aquí, como en el test anterior: no gasta ingresos del límite
  const sesion = (rol) => {
    const datos = `${rol}.${Date.now() + 3_600_000}`;
    return `hh_admin=${datos}.${createHmac('sha256', process.env.SESSION_SECRET).update(datos).digest('base64url')}`;
  };
  const pagina = async (cookie, qs) => (await fetch(`${base}/admin/mapa${qs}`, { headers: { cookie } })).text();
  const detalle = (html) => html.match(/<section id="detalle"[\s\S]*?<\/section>/)[0];
  const formulario = (html) => detalle(html).match(/<details id="registrar"[\s\S]*?<\/form>/)?.[0];
  const abierto = (f) => /^<details id="registrar" class="card collapsible" open>/.test(f);
  /** Lo que enviaría el navegador, sin el canal (hay que elegirlo). */
  const valores = (f) => Object.fromEntries([...f.matchAll(/<input [^>]*name="([^"]+)"[^>]*?value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const fechas = (f) => [valores(f).desde, valores(f).hasta];
  const enviar = (cookie, fields) =>
    fetch(`${base}/admin/reservas/otros-canales`, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  const bloqueos = async () => (await query('SELECT count(*)::int AS n FROM blocks')).rows[0].n;

  for (const rol of ['recepcion', 'admin']) {
    await query('TRUNCATE room_assignments, booking_items, bookings, blocks RESTART IDENTITY CASCADE');
    await query('DELETE FROM rooms');
    await query(`INSERT INTO rooms (number, room_type, active) VALUES ('1', 'doble', true), ('2', 'doble', true), ('3', 'single', false)`);
    const cookie = sesion(rol);

    // Sin pieza elegida no hay formulario; con una libre, abierto con la habitación, hoy y una noche
    assert.equal(formulario(await pagina(cookie, '')), undefined, rol);
    let f = formulario(await pagina(cookie, '?pieza=1'));
    assert.ok(abierto(f), rol);
    assert.match(f, /<strong class="field__fixed">HAB-01 · Doble<\/strong>/);
    assert.deepEqual(fechas(f), [hoy, en(1)]);
    assert.match(f, /<select name="canal" required>/);
    assert.match(f, /name="nota"/);
    assert.doesNotMatch(f, /name="(tipo|cantidad)"/, 'la habitación reemplaza a Tipo y Cantidad');
    assert.match(f, /<a class="btn btn--ghost" href="\/admin\/mapa">Cancelar<\/a>/);

    // Registrar cambiando la salida: vuelve al mapa con la pieza, ya asignada, y el formulario cerrado
    const datos = valores(f);
    let res = await enviar(cookie, { ...datos, canal: 'telefono', hasta: en(2), nota: 'Sra. Díaz' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/admin/mapa?pieza=1&ok=otro-canal-registrada');
    const { rows } = await query(
      `SELECT r.number, b.channel, b.room_type, b.quantity, b.note, b.start_date::text AS desde, b.end_date::text AS hasta
       FROM blocks b JOIN room_assignments ra ON ra.block_id = b.id JOIN rooms r ON r.id = ra.room_id`
    );
    assert.deepEqual(rows, [{ number: '1', channel: 'telefono', room_type: 'doble', quantity: 1, note: 'Sra. Díaz', desde: hoy, hasta: en(2) }]);
    let html = await pagina(cookie, '?pieza=1&ok=otro-canal-registrada');
    assert.match(html, /Reserva por otro canal registrada\./);
    assert.match(html, /aria-label="HAB-01: Confirmada"/);
    assert.match(detalle(html), /Sra\. Díaz/);

    // Ocupada: cerrado, y propone el día en que se desocupa
    f = formulario(html);
    assert.ok(!abierto(f));
    assert.deepEqual(fechas(f), [en(2), en(3)]);

    // Si choca: no se registra, y vuelve al mapa abierto, con el motivo y lo escrito
    res = await enviar(cookie, { ...datos, canal: 'airbnb', desde: en(1), hasta: en(4), nota: 'HMX "2"' });
    assert.equal(res.status, 422);
    html = await res.text();
    assert.match(html, /<a href="\/admin\/mapa" aria-current="page">/);
    f = formulario(html);
    assert.ok(abierto(f));
    assert.match(f, /La pieza 1 ya está ocupada en alguna de esas noches\./);
    assert.match(f, /<select name="canal" required autofocus>/);
    assert.match(f, /<option value="airbnb" selected>/);
    assert.deepEqual([...fechas(f), valores(f).nota], [en(1), en(4), 'HMX &quot;2&quot;']);
    assert.equal(await bloqueos(), 1);
  }

  const cookie = sesion('recepcion');
  // Otra noche del mapa: esa es la llegada, y al registrar se vuelve a esa noche
  let f = formulario(await pagina(cookie, `?fecha=${en(5)}&pieza=2`));
  assert.ok(abierto(f));
  assert.deepEqual(fechas(f), [en(5), en(6)]);
  assert.ok(f.includes(`href="/admin/mapa?fecha=${en(5)}">Cancelar</a>`));
  let res = await enviar(cookie, { ...valores(f), canal: 'booking' });
  assert.equal(res.headers.get('location'), `/admin/mapa?fecha=${en(5)}&pieza=2&ok=otro-canal-registrada`);

  // Una noche pasada: cerrado, y la llegada nunca es antes de hoy
  f = formulario(await pagina(cookie, `?fecha=${en(-3)}&pieza=2`));
  assert.ok(!abierto(f));
  assert.deepEqual(fechas(f), [hoy, en(1)]);

  // Fuera de servicio o inexistente: sin formulario, y si igual se envía, el error se ve en el aviso del mapa
  assert.equal(formulario(await pagina(cookie, '?pieza=3')), undefined);
  assert.equal(formulario(await pagina(cookie, '?pieza=99')), undefined);
  const antes = await bloqueos();
  res = await enviar(cookie, { canal: 'booking', pieza: '3', desde: hoy, hasta: en(1), volver: 'mapa', f_fecha: hoy, f_pieza: '3' });
  assert.equal(res.status, 422);
  assert.match(await res.text(), /role="alert">La pieza no existe o está fuera de servicio\.<\/p>/);
  assert.equal(await bloqueos(), antes);
});

test('panel: hoja de aseo, con la respuesta de cada huésped, en PDF y para ambos roles', async () => {
  const hoy = todayInChile();
  const en = (n) => addDays(hoy, n);
  await query('TRUNCATE room_assignments, booking_items, bookings, blocks RESTART IDENTITY CASCADE');
  await query('DELETE FROM rooms');
  await query(`INSERT INTO rooms (number, room_type) VALUES ('1', 'doble'), ('2', 'doble'), ('3', 'doble'), ('4', 'doble')`);
  const id = Object.fromEntries((await query('SELECT number, id FROM rooms')).rows.map((r) => [r.number, Number(r.id)]));
  // La 1 y la 2 siguen ocupadas, la 3 se desocupa hoy y la 4 está libre
  for (const [pieza, desde, hasta] of [['1', -1, 2], ['2', -2, 1], ['3', -1, 0]]) {
    const { rows: [b] } = await query(
      `INSERT INTO blocks (channel, room_type, start_date, end_date, quantity, note, arrived_at) VALUES ('telefono', 'doble', $1, $2, 1, $3, now()) RETURNING id`,
      [en(desde), en(hasta), `Sra. <Díaz> ${pieza}`]
    );
    await query('INSERT INTO room_assignments (room_id, block_id) VALUES ($1, $2)', [id[pieza], b.id]);
  }
  const sesion = (rol) => {
    const datos = `${rol}.${Date.now() + 3_600_000}`;
    return `hh_admin=${datos}.${createHmac('sha256', process.env.SESSION_SECRET).update(datos).digest('base64url')}`;
  };
  const enviar = (fields, cookie = sesion('recepcion')) =>
    fetch(`${base}/admin/mapa/aseo/pdf`, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  const get = (path, cookie = sesion('recepcion')) => fetch(base + path, { headers: { cookie }, redirect: 'manual' });
  const preguntas = (html) => [...new Set([...html.matchAll(/type="radio" name="aseo_(\d+)"/g)].map((m) => Number(m[1])))];

  for (const rol of ['recepcion', 'admin']) {
    const cookie = sesion(rol);
    assert.match(await (await get('/admin/mapa', cookie)).text(), /href="\/admin\/mapa\/aseo">Hoja de aseo<\/a>/);
    const html = await (await get('/admin/mapa/aseo', cookie)).text();
    assert.match(html, /<a href="\/admin\/mapa" aria-current="page">/);
    assert.deepEqual(preguntas(html), [id[1], id[2]], 'solo pregunta en las que siguen ocupadas');
    assert.doesNotMatch(html, / checked/, 'sin respuesta marcada de antemano');
    assert.match(html, /Sra\. &lt;Díaz&gt; 3/, 'en pantalla sí se ve el huésped, escapado');
    assert.doesNotMatch(html, /HAB-04/);

    const res = await enviar({ fecha: hoy, [`aseo_${id[1]}`]: 'si', [`aseo_${id[2]}`]: 'no' }, cookie);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    assert.equal(res.headers.get('content-disposition'), `attachment; filename=aseo-${hoy}.pdf`);
    const { text } = pdfText(Buffer.from(await res.arrayBuffer()));
    assert.match(text, /HAB-03\nDoble\nhasta 2\nSÍ\n[\s\S]*HAB-01\nDoble\nhasta 2\nSÍ\nHAB-02\nDoble\nhasta 2\nNO$/);
    assert.doesNotMatch(text, /Díaz|HAB-04/);
  }

  // Falta una respuesta: no hay PDF, y la página vuelve con lo respondido y la pieza que falta
  let res = await enviar({ fecha: hoy, [`aseo_${id[2]}`]: 'no' });
  assert.equal(res.status, 422);
  let html = await res.text();
  assert.match(html, /role="alert">Falta anotar si quieren aseo en HAB-01\.<\/p>/);
  assert.ok(html.includes(`name="aseo_${id[2]}" value="no" required checked>`));
  assert.equal(html.match(/ checked/g).length, 1);

  // Otro día: conserva la fecha del mapa. Mañana se desocupa la 2 y solo se pregunta por la 1
  assert.ok((await (await get(`/admin/mapa?fecha=${en(1)}`)).text()).includes(`href="/admin/mapa/aseo?fecha=${en(1)}">Hoja de aseo</a>`));
  html = await (await get(`/admin/mapa/aseo?fecha=${en(1)}`)).text();
  assert.deepEqual(preguntas(html), [id[1]]);
  assert.ok(html.includes(`<input type="hidden" name="fecha" value="${en(1)}">`));

  // Un día sin piezas para hacer no tiene formulario ni PDF
  assert.doesNotMatch(await (await get(`/admin/mapa/aseo?fecha=${en(20)}`)).text(), /Descargar PDF/);
  res = await enviar({ fecha: en(20) });
  assert.equal(res.status, 422);
  assert.match(await res.text(), /No hay piezas para hacer ese día\./);

  // Sin sesión
  for (const r of [await get('/admin/mapa/aseo', ''), await enviar({ fecha: hoy }, '')]) {
    assert.equal(r.headers.get('location'), '/admin/login');
  }
});
