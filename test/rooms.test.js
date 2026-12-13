import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { TODAY, resetDb, setTotal, roomId, rutFor, request, insertBooking } from './helpers.js';

const { createBooking, cancelBooking, getAvailability, BookingError } = await import('../server/lib/bookings.js');
const { createBlock, deleteBlock } = await import('../server/lib/admin-data.js');
const rooms = await import('../server/lib/rooms.js');
const { closePool, query } = await import('../server/db.js');
const { applySchema } = await import('../server/setup-db.js');

const opts = { today: TODAY };
let n = 0;
/** Reserva con un RUT y correo nuevos (para no chocar con el límite de 2). */
const book = (overrides = {}) => {
  n++;
  return createBooking(request({ rut: rutFor(500 + n), correo: `h${n}@correo.cl`, ...overrides }), opts);
};
const assign = (stay, number, kind = 'booking') => roomId(number).then((id) => rooms.assignRoom({ kind, id: stay.id, roomId: id }, opts));
const roomsOf = async (bookingId) =>
  (await query('SELECT r.number FROM room_assignments ra JOIN rooms r ON r.id = ra.room_id WHERE ra.booking_id = $1 ORDER BY r.number', [bookingId])).rows.map((r) => r.number);
const doblesLibres = async (llegada = '2030-02-01', salida = '2030-02-03') =>
  (await getAvailability(llegada, salida, opts)).tipos.find((t) => t.slug === 'doble').disponibles;

async function rejectsWith(promise, code, pattern) {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof BookingError, `se esperaba BookingError y llegó ${err}`);
    assert.equal(err.code, code, err.message);
    if (pattern) assert.match(err.message, pattern);
    return err;
  }
  assert.fail(`se esperaba ${code}`);
}

beforeEach(resetDb);
after(closePool);

/* ---------------- Piezas e inventario ---------------- */

test('el listado provisional tiene 17 piezas y define la disponibilidad', async () => {
  const list = await rooms.listRooms();
  assert.equal(list.length, 17);
  assert.deepEqual(list.slice(0, 3).map((r) => r.number), ['101', '102', '103']);
  const tipos = (await getAvailability('2030-02-01', '2030-02-03', opts)).tipos;
  assert.deepEqual(tipos.map((t) => [t.slug, t.disponibles]), [['single', 5], ['doble', 6], ['matrimonial', 3], ['matrimonial-plus', 0], ['triple', 3]]);
});

test('en una base existente, Matrimonial + 1 cama se agrega sin piezas y antes de la Triple', async () => {
  // Estado anterior: sin el tipo nuevo y con la Triple en el orden 4
  await query(`DELETE FROM room_types WHERE slug = 'matrimonial-plus'`);
  await query(`UPDATE room_types SET sort = 4 WHERE slug = 'triple'`);
  await query(`UPDATE room_types SET max_guests = 4 WHERE slug = 'triple'`); // ajustada en el panel
  await applySchema();
  assert.equal((await rooms.listRooms()).length, 17);
  const tipos = (await getAvailability('2030-02-01', '2030-02-03', opts)).tipos;
  assert.deepEqual(tipos.map((t) => [t.slug, t.disponibles, t.capacidad]), [
    ['single', 5, 1], ['doble', 6, 2], ['matrimonial', 3, 2], ['matrimonial-plus', 0, 3], ['triple', 3, 4],
  ]);
  // Recepción le asigna piezas cambiando su tipo en el panel
  await rooms.updateRoom(await roomId('114'), { number: '114', roomType: 'matrimonial-plus', active: true }, opts);
  const despues = (await getAvailability('2030-02-01', '2030-02-03', opts)).tipos;
  assert.equal(despues.find((t) => t.slug === 'matrimonial').disponibles, 2);
  assert.equal(despues.find((t) => t.slug === 'matrimonial-plus').disponibles, 1);
});

test('poner una pieza fuera de servicio baja la disponibilidad; reactivarla la sube', async () => {
  const id = await roomId('106');
  await rooms.updateRoom(id, { number: '106', roomType: 'doble', active: false }, opts);
  assert.equal(await doblesLibres(), 5);
  await rooms.updateRoom(id, { number: '106', roomType: 'doble', active: true }, opts);
  assert.equal(await doblesLibres(), 6);
});

test('no se puede sacar una pieza si el tipo quedaría sobrevendido', async () => {
  await setTotal('doble', 2);
  await book({ habitaciones: { doble: 2 }, huespedes: 4 });
  await rejectsWith(rooms.updateRoom(await roomId('106'), { number: '106', roomType: 'doble', active: false }, opts), 'INVALID', /No se puede/);
  await rejectsWith(rooms.updateRoom(await roomId('106'), { number: '106', roomType: 'single', active: true }, opts), 'INVALID', /No se puede/);
});

test('no se puede desactivar ni cambiar de tipo una pieza con asignaciones futuras', async () => {
  const b = await book();
  await assign(b, '106');
  await rejectsWith(rooms.updateRoom(await roomId('106'), { number: '106', roomType: 'doble', active: false }, opts), 'INVALID', /asignada a HH-/);
  await rejectsWith(rooms.updateRoom(await roomId('106'), { number: '106', roomType: 'matrimonial', active: true }, opts), 'INVALID', /asignada/);
  // Renombrar sí se puede
  await rooms.updateRoom(await roomId('106'), { number: '206', roomType: 'doble', active: true }, opts);
  assert.deepEqual(await roomsOf(b.id), ['206']);
});

test('crear, validar y eliminar piezas', async () => {
  await rejectsWith(rooms.createRoom({ number: '101', roomType: 'single' }), 'INVALID', /Ya existe/);
  await rejectsWith(rooms.createRoom({ number: 'pieza muy larga', roomType: 'single' }), 'INVALID');
  await rejectsWith(rooms.createRoom({ number: '201', roomType: 'suite' }), 'INVALID');
  const created = await rooms.createRoom({ number: ' 201a ', roomType: 'matrimonial' });
  assert.equal(created.number, '201A');
  assert.equal((await getAvailability('2030-02-01', '2030-02-02', opts)).tipos.find((t) => t.slug === 'matrimonial').disponibles, 4);
  await rooms.deleteRoom(Number(created.id), opts);
  assert.equal((await rooms.listRooms()).length, 17);

  const b = await book();
  await assign(b, '107');
  await rejectsWith(rooms.deleteRoom(await roomId('107'), opts), 'INVALID', /historial/);
});

/* ---------------- Asignación manual ---------------- */

test('asignar valida tipo, cruce de fechas y cantidad; salir y llegar el mismo día no choca', async () => {
  const a = await book({ llegada: '2030-02-01', salida: '2030-02-03' });
  await rejectsWith(assign(a, '101'), 'INVALID', /no es del tipo/); // 101 es Single
  await assign(a, '106');
  await rejectsWith(assign(a, '107'), 'INVALID', /ya tiene asignadas/);

  const b = await book({ llegada: '2030-02-02', salida: '2030-02-04' });
  await rejectsWith(assign(b, '106'), 'INVALID', /ocupada/);

  const c = await book({ llegada: '2030-02-03', salida: '2030-02-05' }); // llega el día que A sale
  await assign(c, '106');
  assert.deepEqual(await roomsOf(c.id), ['106']);
});

test('no se asignan estadías terminadas ni reservas canceladas; cancelar libera la pieza', async () => {
  const pastId = await insertBooking({ checkIn: '2030-01-05', checkOut: '2030-01-10', rut: rutFor(900), email: 'p@x.cl' });
  await rejectsWith(rooms.assignRoom({ kind: 'booking', id: pastId, roomId: await roomId('106') }, opts), 'INVALID', /terminó/);

  const a = await book({ llegada: '2030-02-01', salida: '2030-02-03' });
  await assign(a, '106');
  const b = await book({ llegada: '2030-02-02', salida: '2030-02-04' });
  await rejectsWith(assign(b, '106'), 'INVALID', /ocupada/);
  await cancelBooking(a.id);
  assert.deepEqual(await roomsOf(a.id), []);
  await rejectsWith(assign(a, '107'), 'INVALID', /cancelada/);
  await assign(b, '106');
});

test('las reservas por otros canales reciben pieza y al borrarlas la liberan', async () => {
  await createBlock({ canal: 'booking', roomType: 'doble', desde: '2030-02-01', hasta: '2030-02-03', cantidad: 1, nota: 'Booking.com #4521' }, opts);
  const blockId = Number((await query('SELECT id FROM blocks')).rows[0].id);
  await rooms.assignRoom({ kind: 'block', id: blockId, roomId: await roomId('106') }, opts);
  const b = await book({ llegada: '2030-02-02', salida: '2030-02-03' });
  await rejectsWith(assign(b, '106'), 'INVALID', /ocupada/);
  await deleteBlock(blockId);
  await assign(b, '106');
});

test('registrar una reserva con su pieza: toma el tipo de la pieza y la deja asignada', async () => {
  const datos = { canal: 'telefono', desde: '2030-02-01', hasta: '2030-02-03', nota: 'Sra. Díaz' };
  await createBlock({ ...datos, pieza: '106', roomType: 'single', cantidad: 5 }, opts); // 106 es Doble: manda la pieza
  const [stay] = await rooms.listStays({ room: '106', today: TODAY });
  assert.deepEqual([stay.kind, stay.label, stay.checkIn, stay.checkOut], ['block', 'Sra. Díaz', '2030-02-01', '2030-02-03']);
  assert.deepEqual(stay.units.map((u) => [u.roomType, u.quantity, u.missing, u.assigned.map((a) => a.number)]), [['doble', 1, 0, ['106']]]);
  assert.equal(await doblesLibres(), 5);
});

test('registrar con pieza: si no se puede asignar, no se registra nada', async () => {
  const datos = { canal: 'fisico', desde: '2030-02-01', hasta: '2030-02-04' };
  const total = async () => (await query('SELECT (SELECT count(*) FROM blocks)::int AS b, (SELECT count(*) FROM room_assignments)::int AS a')).rows[0];
  const b = await book({ llegada: '2030-02-03', salida: '2030-02-05' });
  await assign(b, '106');
  await query(`UPDATE rooms SET active = false WHERE number = '111'`);
  await rejectsWith(createBlock({ ...datos, pieza: '106' }, opts), 'INVALID', /106 ya está ocupada/); // la última noche
  await rejectsWith(createBlock({ ...datos, pieza: '111' }, opts), 'INVALID', /fuera de servicio/);
  await rejectsWith(createBlock({ ...datos, pieza: '999' }, opts), 'INVALID', /no existe/);
  // La 107 está libre, pero las dobles que quedan están comprometidas por reservas sin pieza
  await setTotal('doble', 2);
  await book({ llegada: '2030-02-01', salida: '2030-02-02', habitaciones: { doble: 2 }, huespedes: 4 });
  await rejectsWith(createBlock({ ...datos, pieza: '107' }, opts), 'INVALID', /quedan 0 libres.*sin pieza asignada/);
  assert.deepEqual(await total(), { b: 0, a: 1 });

  await createBlock({ ...datos, hasta: '2030-02-07', desde: '2030-02-05', pieza: '106' }, opts); // llega el día que sale la otra
  assert.deepEqual(await total(), { b: 1, a: 2 });
});

test('dos registros simultáneos de la misma pieza: solo uno prospera', async () => {
  const datos = { canal: 'fisico', desde: '2030-02-01', hasta: '2030-02-02', pieza: '106' };
  const results = await Promise.allSettled([createBlock(datos, opts), createBlock(datos, opts)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal((await query('SELECT count(*)::int AS n FROM blocks')).rows[0].n, 1);
});

test('en Reservas, una reserva por otro canal se identifica por su canal y su nota', async () => {
  await createBlock({ canal: 'airbnb', roomType: 'doble', desde: '2030-02-01', hasta: '2030-02-03', cantidad: 1 }, opts);
  await createBlock({ canal: 'booking', roomType: 'single', desde: '2030-02-01', hasta: '2030-02-02', cantidad: 1, nota: 'Reserva 4521' }, opts);
  const stays = await rooms.listStays({ desde: '2030-02-01', hasta: '2030-02-01', today: TODAY });
  assert.deepEqual(
    stays.map((s) => [s.kind, s.channel, s.note, s.label]).sort(),
    [['block', 'airbnb', null, 'Airbnb'], ['block', 'booking', 'Reserva 4521', 'Reserva 4521']]
  );
});

test('migración: los bloqueos anteriores toman el canal de su nota', async () => {
  await query('ALTER TABLE blocks DROP COLUMN channel');
  await query(`INSERT INTO blocks (room_type, start_date, end_date, quantity, note) VALUES
    ('doble', '2030-02-01', '2030-02-02', 1, 'Booking #1'),
    ('doble', '2030-02-01', '2030-02-02', 1, 'airbnb HMX'),
    ('doble', '2030-02-01', '2030-02-02', 1, 'Por teléfono'),
    ('doble', '2030-02-01', '2030-02-02', 1, 'Mantención'),
    ('doble', '2030-02-01', '2030-02-02', 1, NULL)`);
  await applySchema();
  const { rows } = await query('SELECT channel FROM blocks ORDER BY id');
  assert.deepEqual(rows.map((r) => r.channel), ['booking', 'airbnb', 'telefono', 'otro', 'otro']);
  await assert.rejects(query(`UPDATE blocks SET channel = 'mantencion'`), /blocks_channel_check/);
});

test('dos asignaciones simultáneas de la misma pieza: solo una prospera', async () => {
  const a = await book({ llegada: '2030-02-01', salida: '2030-02-03' });
  const b = await book({ llegada: '2030-02-02', salida: '2030-02-04' });
  const results = await Promise.allSettled([assign(a, '106'), assign(b, '106')]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter((r) => r.status === 'rejected' && r.reason.code === 'INVALID').length, 1);
});

/* ---------------- Asignación automática ---------------- */

test('el caso de los huecos: en orden de llegada caben los tres', async () => {
  await setTotal('doble', 2); // 106 y 107
  const ana = await book({ llegada: '2030-02-01', salida: '2030-02-02', huespedes: 1 }); // noche 1
  const luis = await book({ llegada: '2030-02-03', salida: '2030-02-04', huespedes: 1 }); // noche 3
  const pedro = await book({ llegada: '2030-02-01', salida: '2030-02-04', huespedes: 1 }); // noches 1 a 3
  const res = await rooms.autoAssign({ hasta: '2030-02-05', today: TODAY });
  assert.deepEqual(res, { asignadas: 3, sinPieza: [] });
  const [ra, rl, rp] = [await roomsOf(ana.id), await roomsOf(luis.id), await roomsOf(pedro.id)];
  assert.deepEqual(ra, rl, 'Ana y Luis comparten pieza');
  assert.notDeepEqual(ra, rp);
});

test('respeta lo asignado a mano e informa lo que no cabe', async () => {
  await setTotal('doble', 2);
  const ana = await book({ llegada: '2030-02-01', salida: '2030-02-02', huespedes: 1 });
  const luis = await book({ llegada: '2030-02-03', salida: '2030-02-04', huespedes: 1 });
  const pedro = await book({ llegada: '2030-02-01', salida: '2030-02-04', huespedes: 1 });
  await assign(ana, '106');
  await assign(luis, '107'); // asignación manual que deja un hueco
  const res = await rooms.autoAssign({ hasta: '2030-02-05', today: TODAY });
  assert.equal(res.asignadas, 0);
  assert.deepEqual(res.sinPieza, [pedro.code]);
  assert.deepEqual(await roomsOf(ana.id), ['106']);
  assert.deepEqual(await roomsOf(luis.id), ['107']);
});

test('elige la pieza pegada a otra estadía y piezas contiguas en una misma reserva', async () => {
  const x = await book({ llegada: '2030-02-01', salida: '2030-02-03' });
  await assign(x, '109');
  const y = await book({ llegada: '2030-02-03', salida: '2030-02-05' }); // llega cuando X sale de la 109
  const grupo = await book({ llegada: '2030-02-10', salida: '2030-02-12', habitaciones: { doble: 2 }, huespedes: 4 });
  await assign(grupo, '110');
  await rooms.autoAssign({ hasta: '2030-02-20', today: TODAY });
  assert.deepEqual(await roomsOf(y.id), ['109'], 'usa la pieza que se desocupa ese día');
  assert.deepEqual(await roomsOf(grupo.id), ['109', '110'], 'la segunda pieza es contigua a la 110');
});

test('solo asigna llegadas hasta la fecha elegida (e incluye estadías en curso)', async () => {
  const enCurso = await insertBooking({ checkIn: '2030-01-09', checkOut: '2030-01-12', rut: rutFor(901), email: 'c@x.cl' });
  const hoy = await book({ llegada: TODAY, salida: '2030-01-11' });
  const manana = await book({ llegada: '2030-01-11', salida: '2030-01-12' });
  const despues = await book({ llegada: '2030-01-20', salida: '2030-01-21' });
  const res = await rooms.autoAssign({ hasta: '2030-01-11', today: TODAY });
  assert.equal(res.asignadas, 3);
  assert.equal((await roomsOf(enCurso)).length, 1);
  assert.equal((await roomsOf(hoy.id)).length, 1);
  assert.equal((await roomsOf(manana.id)).length, 1);
  assert.equal((await roomsOf(despues.id)).length, 0);
  await rejectsWith(rooms.autoAssign({ hasta: '2030-01-09', today: TODAY }), 'INVALID');
});

test('la lista de Reservas ofrece solo piezas libres todas las noches', async () => {
  const a = await book({ llegada: '2030-01-11', salida: '2030-01-13' });
  await assign(a, '106');
  await book({ llegada: '2030-01-12', salida: '2030-01-13' });
  const stays = await rooms.listStays({ desde: TODAY, hasta: '2030-01-12', today: TODAY });
  const second = stays.find((s) => s.checkIn === '2030-01-12');
  const unit = second.units[0];
  assert.equal(unit.missing, 1);
  assert.ok(!unit.free.some((r) => r.number === '106'));
  assert.equal(unit.free[0].number, '107');
});

test('la lista de Reservas une sitio y otros canales, con filtros de origen, búsqueda, fechas y "todas"', async () => {
  const web = await book({ llegada: '2030-02-01', salida: '2030-02-03', rut: rutFor(700), correo: 'web@correo.cl' });
  await createBlock({ canal: 'airbnb', roomType: 'doble', desde: '2030-02-05', hasta: '2030-02-06', cantidad: 1, nota: 'HMX-1' }, opts);
  const anulada = await book({ llegada: '2030-02-10', salida: '2030-02-11' });
  await cancelBooking(anulada.id);
  const alojado = await insertBooking({ checkIn: '2030-01-08', checkOut: '2030-01-12', rut: rutFor(701), email: 'aloj@x.cl' });

  const labels = async (filters) => (await rooms.listStays({ today: TODAY, ...filters })).map((s) => s.label);
  const code = (b) => b.code;

  // Por defecto: activas y próximas, ordenadas por llegada, sin la cancelada
  const all = await rooms.listStays({ today: TODAY });
  assert.deepEqual(all.map((s) => [s.kind, s.active]), [['booking', true], ['booking', true], ['block', true]]);
  assert.equal(Number(all[0].id), Number(alojado));
  assert.equal(all[1].label, code(web));
  assert.equal(all[1].email, 'web@correo.cl');
  assert.equal(all[1].units[0].free.length > 0, true);

  assert.deepEqual(await labels({ origen: 'otros' }), ['HMX-1']);
  assert.deepEqual((await labels({ origen: 'sitio' })).length, 2);
  assert.deepEqual(await labels({ q: 'airbnb' }), ['HMX-1']);
  assert.deepEqual(await labels({ q: 'hmx' }), ['HMX-1']);
  assert.deepEqual(await labels({ q: '10.000.700' }), [code(web)]); // RUT con puntos (rutFor(700) = 10000700-…)
  assert.deepEqual(await labels({ q: 'WEB@' }), [code(web)]);

  // Rango: llegadas del rango; si "desde" es hoy o antes, también los alojados
  assert.deepEqual(await labels({ desde: '2030-02-01', hasta: '2030-02-04' }), [code(web)]);
  assert.equal((await labels({ desde: TODAY, hasta: '2030-02-01' })).length, 2);

  // "Todas" incluye la cancelada, sin acciones ni piezas libres
  const todas = await rooms.listStays({ ver: 'todas', today: TODAY });
  const cancelada = todas.find((s) => s.label === code(anulada));
  assert.equal(cancelada.status, 'cancelled');
  assert.equal(cancelada.active, false);
  assert.deepEqual(cancelada.units[0].free, []);
});

/* ---------------- Mapa ---------------- */

test('el mapa muestra cada pieza la noche elegida: ocupada, llega, sale, libre o fuera de servicio', async () => {
  const larga = await book({ llegada: '2030-02-01', salida: '2030-02-04' }); // en curso la noche del 02
  const llega = await book({ llegada: '2030-02-02', salida: '2030-02-03' });
  const sale = await book({ llegada: '2030-02-01', salida: '2030-02-02' });
  await book({ llegada: '2030-02-02', salida: '2030-02-05' }); // sin pieza: no aparece en el mapa
  await assign(larga, '106');
  await assign(llega, '107');
  await assign(sale, '108');
  await query(`UPDATE rooms SET active = false WHERE number = '111'`);

  const { rooms: list, missing } = await rooms.roomMap({ date: '2030-02-02' });
  const pick = (n) => list.find((r) => r.number === n);
  assert.equal(pick('106').stay.id, Number(larga.id));
  assert.equal(pick('106').stay.checkIn, '2030-02-01');
  assert.equal(pick('107').stay.id, Number(llega.id));
  assert.equal(pick('107').stay.checkIn, '2030-02-02', 'llega esa noche');
  assert.equal(pick('108').stay, null);
  assert.equal(pick('108').departing.id, Number(sale.id), 'sale ese día');
  assert.equal(pick('109').stay, null);
  assert.equal(pick('109').departing, null);
  assert.equal(pick('111').active, false);
  assert.equal(missing, 1, 'una pieza sin asignar esa noche');
});

test('la tabla por noches: estado de cada pieza en el rango, igual que el mapa de cada noche', async () => {
  const cruza = await book({ llegada: '2030-01-30', salida: '2030-02-03' }); // empieza antes del rango
  const sale = await book({ llegada: '2030-02-01', salida: '2030-02-03' });
  const llega = await book({ llegada: '2030-02-03', salida: '2030-02-20' }); // llega el día que otra sale; sigue después del rango
  const anulada = await book({ llegada: '2030-02-05', salida: '2030-02-06' });
  await book({ llegada: '2030-02-13', salida: '2030-02-16', habitaciones: { doble: 2 }, huespedes: 4 }); // sin pieza
  const fuera = await book({ llegada: '2030-02-15', salida: '2030-02-17' }); // empieza después del rango
  await assign(cruza, '106');
  await assign(sale, '107');
  await assign(llega, '107');
  await assign(anulada, '108');
  await assign(fuera, '109');
  await cancelBooking(anulada.id);
  await rooms.registerArrival({ kind: 'booking', id: cruza.id }, { today: '2030-02-01' });

  const cal = await rooms.roomCalendar({ desde: '2030-02-01', days: 14 });
  assert.equal(cal.dates.length, 14);
  assert.deepEqual([cal.dates[0], cal.dates[13]], ['2030-02-01', '2030-02-14']);
  assert.equal(cal.rooms.length, 17);
  const noches = (n) => cal.rooms.find((r) => r.number === n).nights;
  const ocupa = (n) => noches(n).map((x) => x.stay?.id ?? null);
  const [idCruza, idSale, idLlega] = [cruza, sale, llega].map((b) => Number(b.id));
  assert.deepEqual(ocupa('106'), [idCruza, idCruza, ...Array(12).fill(null)]);
  assert.ok(noches('106')[0].stay.arrivedAt, 'con su llegada registrada');
  assert.equal(noches('106')[2].departing.id, idCruza, 'sale el 03');
  assert.deepEqual(ocupa('107'), [idSale, idSale, ...Array(12).fill(idLlega)]);
  assert.equal(noches('107')[2].departing.id, idSale, 'la misma noche sale uno y llega otro');
  assert.deepEqual(ocupa('108'), Array(14).fill(null), 'la cancelada no ocupa');
  assert.deepEqual(ocupa('109'), Array(14).fill(null), 'la que empieza después no aparece');
  assert.deepEqual(cal.missing, [...Array(12).fill(0), 2, 2], 'piezas sin asignar por noche');
  assert.equal(cal.rooms.find((r) => r.number === '106').max_guests, 2);

  for (const [i, date] of cal.dates.entries()) {
    const map = await rooms.roomMap({ date });
    assert.equal(map.missing, cal.missing[i], date);
    assert.deepEqual(
      map.rooms.map((r) => [r.number, r.stay?.id, r.departing?.id]),
      cal.rooms.map((r) => [r.number, r.nights[i].stay?.id, r.nights[i].departing?.id]),
      date
    );
  }
});

/* ---------------- Llegada del huésped ---------------- */

const arrive = (id, kind = 'booking', today = TODAY) => rooms.registerArrival({ kind, id }, { today });
const undo = (id, kind = 'booking', today = TODAY) => rooms.undoArrival({ kind, id }, { today });
/** ¿La estadía que ocupa la pieza esa noche tiene su llegada registrada? */
const arrivedIn = async (number, date = TODAY) =>
  Boolean((await rooms.roomMap({ date })).rooms.find((r) => r.number === number).stay?.arrivedAt);

test('registrar y anular la llegada de una reserva del sitio: vale para todas sus piezas y noches', async () => {
  const grupo = await book({ llegada: TODAY, salida: '2030-01-13', habitaciones: { doble: 2 }, huespedes: 4 });
  await assign(grupo, '106');
  await assign(grupo, '107');
  assert.equal(await arrivedIn('106'), false, 'llegar hoy no basta: hay que registrarlo');

  await arrive(grupo.id);
  assert.equal(await arrivedIn('106'), true);
  assert.equal(await arrivedIn('107'), true);
  assert.equal(await arrivedIn('106', '2030-01-12'), true);
  await rejectsWith(arrive(grupo.id), 'INVALID', /ya estaba registrada/);

  await undo(grupo.id);
  assert.equal(await arrivedIn('106'), false);
  await rejectsWith(undo(grupo.id), 'INVALID', /no tiene una llegada registrada/);
});

test('la llegada de una reserva por otro canal no marca la del sitio con el mismo id', async () => {
  const web = await book({ llegada: TODAY, salida: '2030-01-12' });
  await createBlock({ canal: 'booking', roomType: 'doble', desde: TODAY, hasta: '2030-01-12', cantidad: 1 }, opts);
  const block = (await query('SELECT id FROM blocks')).rows[0];
  assert.equal(Number(block.id), Number(web.id), 'ambas tablas numeran por separado');
  await assign(web, '106');
  await assign(block, '107', 'block');

  await arrive(block.id, 'block');
  assert.equal(await arrivedIn('107'), true);
  assert.equal(await arrivedIn('106'), false);
  await undo(block.id, 'block');
  assert.equal(await arrivedIn('107'), false);
});

test('la llegada se registra desde su día, con todas las piezas asignadas y solo en reservas vigentes', async () => {
  const futura = await book({ llegada: '2030-01-11', salida: '2030-01-13' });
  await assign(futura, '106');
  await rejectsWith(arrive(futura.id), 'INVALID', /llega el 11\/01\/2030/);
  await arrive(futura.id, 'booking', '2030-01-12'); // llegó un día tarde

  const grupo = await book({ llegada: TODAY, salida: '2030-01-12', habitaciones: { doble: 2 }, huespedes: 4 });
  await rejectsWith(arrive(grupo.id), 'INVALID', /Asigna todas las piezas/);
  await assign(grupo, '107');
  await rejectsWith(arrive(grupo.id), 'INVALID', /Asigna todas las piezas/);
  await assign(grupo, '108');
  await rejectsWith(arrive(grupo.id, 'booking', '2030-01-12'), 'INVALID', /ya terminó/);
  await cancelBooking(grupo.id);
  await rejectsWith(arrive(grupo.id), 'INVALID', /cancelada/);
  await rejectsWith(arrive(999_999), 'INVALID', /no existe/);
  await rejectsWith(arrive(futura.id, 'otra'), 'INVALID');
});

test('cambiar de pieza a un huésped alojado conserva su llegada, y npm run db:setup también', async () => {
  const b = await book({ llegada: TODAY, salida: '2030-01-12' });
  await assign(b, '106');
  await arrive(b.id);
  const { rows } = await query('SELECT id FROM room_assignments WHERE booking_id = $1', [b.id]);
  await rooms.unassignRoom(rows[0].id);
  await assign(b, '109');
  await applySchema();
  assert.equal(await arrivedIn('109'), true);
  assert.equal(await arrivedIn('106'), false);
});

test('las reservas de una pieza: solo las que la tienen asignada, completas', async () => {
  const grupo = await book({ habitaciones: { doble: 2 }, huespedes: 4 });
  const otra = await book({});
  await assign(grupo, '106');
  await assign(grupo, '107');
  await assign(otra, '108');

  const stays = await rooms.listStays({ room: '107', today: TODAY });
  assert.deepEqual(stays.map((s) => s.id), [Number(grupo.id)]);
  assert.deepEqual(stays[0].units[0].assigned.map((a) => a.number), ['106', '107'], 'con todas sus piezas');
  assert.deepEqual(await rooms.listStays({ room: '109', today: TODAY }), []);
});
