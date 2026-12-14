import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { TODAY, resetDb, roomId, rutFor, request, companionsFor, pdfText } from './helpers.js';

const { createBooking, cancelBooking } = await import('../server/lib/bookings.js');
const { createBlock } = await import('../server/lib/admin-data.js');
const { assignRoom, registerArrival } = await import('../server/lib/rooms.js');
const { addDays } = await import('../server/lib/dates.js');
const { housekeepingList, readCleaningAnswers } = await import('../server/lib/housekeeping.js');
const { housekeepingPdf } = await import('../server/views/housekeeping-pdf.js');
const { closePool, query } = await import('../server/db.js');

const en = (n) => addDays(TODAY, n);
let n = 0;

/** Reserva del sitio de en(desde) a en(hasta), con sus piezas asignadas. Se crea como si fuera su día de llegada. */
async function book(desde, hasta, piezas, { huespedes = 2, habitaciones = { doble: 1 }, llego = desde < 0, ...datos } = {}) {
  n++;
  const opts = { today: desde < 0 ? en(desde) : TODAY };
  const booking = await createBooking(request({
    rut: rutFor(900 + n), correo: `a${n}@correo.cl`, llegada: en(desde), salida: en(hasta), huespedes, habitaciones, acompanantes: companionsFor(huespedes), ...datos,
  }), opts);
  for (const pieza of piezas) await assignRoom({ kind: 'booking', id: booking.id, roomId: await roomId(pieza) }, opts);
  if (llego) await registerArrival({ kind: 'booking', id: booking.id }, opts);
  return booking;
}
const block = (desde, hasta, pieza) =>
  createBlock({ canal: 'booking', pieza, desde: en(desde), hasta: en(hasta), nota: 'Sra. Díaz' }, { today: en(Math.min(desde, 0)) });
const list = (dia = 0) => housekeepingList({ date: en(dia), today: TODAY });
const resumen = ({ rooms }) => rooms.map((r) => [r.number, r.group, ...r.people]);

beforeEach(resetDb);
after(closePool);

test('salen las piezas donde durmió alguien anoche o llega alguien hoy, en el orden en que conviene hacerlas', async () => {
  await book(0, 2, ['106']); // llega a pieza vacía
  await book(-2, 3, ['107']); // sigue
  await book(-1, 0, ['109']); // sale
  await book(-3, 0, ['108']); // sale…
  await book(0, 1, ['108'], { huespedes: 1 }); // …y llega otro
  await book(1, 3, ['110']); // llega mañana: hoy no se hace
  await book(-3, -1, ['111']); // salió ayer
  assert.deepEqual(resumen(await list()), [
    ['108', 'cambio', 'Salen 2', 'Llegan 1'],
    ['109', 'salida', '2'],
    ['107', 'sigue', '2'],
    ['106', 'llegada', '2'],
  ]);
  // Otro día: la misma regla con esas fechas
  assert.deepEqual(resumen(await list(1)), [
    ['108', 'salida', '1'], ['106', 'sigue', '2'], ['107', 'sigue', '2'], ['110', 'llegada', '2'],
  ]);
  assert.deepEqual(resumen(await list(30)), []);
});

test('personas: el total si la reserva tiene varias piezas, y la capacidad en otros canales', async () => {
  await book(-1, 2, ['106', '107'], { huespedes: 3, habitaciones: { doble: 2 } });
  await block(-1, 2, '108');
  await block(0, 2, '101');
  assert.deepEqual(resumen(await list()), [
    ['106', 'sigue', '3 en 2 piezas'],
    ['107', 'sigue', '3 en 2 piezas'],
    ['108', 'sigue', 'hasta 2'],
    ['101', 'llegada', '1'],
  ]);
});

test('una reserva cancelada no sale; una sin pieza asignada se avisa; la llegada sin registrar se marca', async () => {
  const cancelada = await book(0, 2, ['106']);
  await cancelBooking(cancelada.id);
  let hoy = await list();
  assert.deepEqual([hoy.rooms, hoy.unassigned], [[], false]);

  await book(-1, 0, [], { llego: false }); // durmió anoche, pero nadie anotó su pieza
  assert.equal((await list()).unassigned, true);
  await query('TRUNCATE bookings CASCADE');

  await book(-1, 2, ['106'], { llego: false });
  await book(-1, 2, ['107']);
  await book(0, 2, ['108']);
  hoy = await list();
  assert.deepEqual(hoy.rooms.map((r) => [r.number, r.lateArrival]), [['106', true], ['107', false], ['108', false]]);
});

test('las respuestas valen solo en las piezas que siguen ocupadas, y solo sí o no', async () => {
  await book(-1, 2, ['106']);
  await book(-1, 2, ['107']);
  await book(-1, 2, ['108']);
  await book(-1, 0, ['109']);
  const { rooms } = await list();
  const id = Object.fromEntries(rooms.map((r) => [r.number, r.id]));
  const { answers, pending } = readCleaningAnswers(rooms, { [`aseo_${id[106]}`]: 'si', [`aseo_${id[107]}`]: 'quizás', [`aseo_${id[109]}`]: 'no' });
  assert.deepEqual(answers, { [id[106]]: 'si' });
  assert.deepEqual(pending.map((r) => r.number), ['107', '108']);
});

test('la hoja en PDF: grupos, aseo sí, no o revisar, totales, y sin datos de los huéspedes', async () => {
  await book(-2, 0, ['108']);
  await book(0, 1, ['108']);
  await book(-1, 2, ['106'], { nombre: 'Clara Ríos' });
  await block(-1, 2, '107');
  await book(0, 2, ['112'], { habitaciones: { matrimonial: 1 } });
  const { rooms } = await list();
  const id = Object.fromEntries(rooms.map((r) => [r.number, r.id]));
  const pdf = await housekeepingPdf({ date: TODAY, rooms, answers: { [id[106]]: 'si', [id[107]]: 'no' }, now: new Date('2030-01-10T12:05:00Z') });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const { text, pages } = pdfText(pdf);
  assert.equal(pages, 1);
  assert.match(text, /jueves 10\/01\/2030/);
  assert.match(text, /Preparada el 10\/01\/2030 a las 09:05/);
  assert.match(text, /Hacer aseo: 2 {3}· {3}No hacer: 1 {3}· {3}Revisar: 1/);
  const filas = text.slice(text.indexOf('Observaciones\n') + 'Observaciones\n'.length);
  assert.equal(filas, [
    'Salen y llega otro huésped (1) – hacer primero', 'HAB-108', 'Doble', 'Salen 2', 'Llegan 2', 'SÍ',
    'Siguen ocupadas (2) – el huésped se queda', 'HAB-106', 'Doble', '2', 'SÍ', 'HAB-107', 'Doble', 'hasta 2', 'NO',
    'Llegan a pieza vacía (1) – revisar antes de la llegada', 'HAB-112', 'Matrimonial', '2', 'REVISAR',
  ].join('\n'));
  assert.doesNotMatch(text, /Ana|Clara|Acompañante|Díaz|correo|\+56/);
});

test('si no caben en una página, la hoja repite el encabezado, numera las páginas y no corta ningún número', async () => {
  await book(-1, 2, ['106']);
  const [room] = (await list()).rooms;
  const rooms = Array.from({ length: 60 }, (_, i) => ({ ...room, id: i, number: String(i + 1) }));
  rooms.push({ ...room, id: 60, number: 'WWWWWWWWWW' }); // el número más largo que se puede crear
  const { text, pages } = pdfText(await housekeepingPdf({ date: TODAY, rooms, answers: Object.fromEntries(rooms.map((r) => [r.id, 'si'])) }));
  assert.equal(pages, 3);
  assert.equal(text.match(/Observaciones/g).length, 3);
  assert.match(text, /Siguen ocupadas \(61\) – continuación/);
  assert.match(text, /Página 3 de 3/);
  for (let i = 1; i <= 60; i++) assert.ok(text.includes(`HAB-${String(i).padStart(2, '0')}\n`), `pieza ${i}`);
  assert.match(text, /HAB-WWWWWWWWWW\n/);
});
