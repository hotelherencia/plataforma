import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { TODAY, resetDb, setTotal, rutFor, request, insertBooking } from './helpers.js';

const { createBooking, getAvailability, cancelBooking, BookingError } = await import('../server/lib/bookings.js');
const { createBlock } = await import('../server/lib/admin-data.js');
const { closePool, query } = await import('../server/db.js');

const opts = { today: TODAY };
const book = (overrides) => createBooking(request(overrides), opts);
const avail = async (llegada = '2030-02-01', salida = '2030-02-03') =>
  Object.fromEntries((await getAvailability(llegada, salida, opts)).tipos.map((t) => [t.slug, t.disponibles]));

/** Espera que la promesa falle con un BookingError del código indicado y lo devuelve. */
async function rejectsWith(promise, code) {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof BookingError, `se esperaba BookingError y llegó ${err}`);
    assert.equal(err.code, code, err.message);
    return err;
  }
  assert.fail(`se esperaba ${code} y la reserva se creó`);
}

before(resetDb);
beforeEach(resetDb);
after(closePool);

/* ---------------- Disponibilidad ---------------- */

test('disponibilidad inicial y cantidad de noches', async () => {
  const res = await getAvailability('2030-02-01', '2030-02-03', opts);
  assert.equal(res.noches, 2);
  assert.deepEqual(Object.fromEntries(res.tipos.map((t) => [t.slug, [t.disponibles, t.capacidad]])), {
    single: [5, 1],
    doble: [6, 2],
    matrimonial: [3, 2],
    'matrimonial-plus': [0, 3],
    triple: [3, 3],
  });
});

test('una reserva descuenta solo las noches que se cruzan', async () => {
  await book({ habitaciones: { doble: 2 } });
  assert.equal((await avail('2030-02-01', '2030-02-03')).doble, 4);
  assert.equal((await avail('2030-02-02', '2030-02-05')).doble, 4); // se cruza la noche del 2
  assert.equal((await avail('2030-02-03', '2030-02-05')).doble, 6); // llega el día que el otro sale
  assert.equal((await avail('2030-01-30', '2030-02-01')).doble, 6); // sale el día que el otro llega
});

test('agotado: no se vende más que el inventario', async () => {
  await setTotal('doble', 1);
  await book();
  const err = await rejectsWith(book({ rut: rutFor(2), correo: 'otro@correo.cl' }), 'SOLD_OUT');
  assert.equal(err.details.tipos.find((t) => t.slug === 'doble').disponibles, 0);
});

test('las reservas por otros canales descuentan disponibilidad', async () => {
  await setTotal('matrimonial', 2);
  await createBlock({ canal: 'booking', roomType: 'matrimonial', desde: '2030-02-02', hasta: '2030-02-04', cantidad: 2, nota: 'Booking.com' }, opts);
  assert.equal((await avail('2030-02-01', '2030-02-03')).matrimonial, 0);
  await rejectsWith(book({ habitaciones: { matrimonial: 1 } }), 'SOLD_OUT');
  assert.equal((await avail('2030-02-04', '2030-02-06')).matrimonial, 2);
});

test('una reserva por otro canal no puede superar lo disponible', async () => {
  await setTotal('single', 1);
  await book({ habitaciones: { single: 1 }, huespedes: 1 });
  await rejectsWith(createBlock({ canal: 'telefono', roomType: 'single', desde: '2030-02-01', hasta: '2030-02-02', cantidad: 1 }, opts), 'INVALID');
});

test('una reserva por otro canal exige un canal válido y lo guarda', async () => {
  const datos = { roomType: 'doble', desde: '2030-02-01', hasta: '2030-02-03', cantidad: 1 };
  let err = await rejectsWith(createBlock(datos, opts), 'INVALID');
  assert.match(err.message, /canal/);
  err = await rejectsWith(createBlock({ ...datos, canal: 'mantencion' }, opts), 'INVALID');
  assert.match(err.message, /canal/);
  await createBlock({ ...datos, canal: 'airbnb', nota: 'HMX123' }, opts);
  const { rows } = await query('SELECT channel, note FROM blocks');
  assert.deepEqual(rows, [{ channel: 'airbnb', note: 'HMX123' }]);
  assert.equal((await avail()).doble, 5);
});

test('el canal Físico se acepta, se guarda y descuenta disponibilidad', async () => {
  await createBlock({ canal: 'fisico', roomType: 'doble', desde: '2030-02-01', hasta: '2030-02-03', cantidad: 2 }, opts);
  const { rows } = await query('SELECT channel, quantity FROM blocks');
  assert.deepEqual(rows, [{ channel: 'fisico', quantity: 2 }]);
  assert.equal((await avail()).doble, 4);
});

/* ---------------- Límite por RUT y correo ---------------- */

test('máximo 2 habitaciones activas por RUT (aunque cambie el correo)', async () => {
  await book({ habitaciones: { doble: 2 }, huespedes: 4 });
  const err = await rejectsWith(
    book({ correo: 'distinto@correo.cl', llegada: '2030-03-10', salida: '2030-03-12' }),
    'LIMIT_REACHED'
  );
  assert.equal(err.details.restantes, 0);
});

test('máximo 2 habitaciones activas por correo (aunque cambie el RUT)', async () => {
  await book({ habitaciones: { doble: 1 } });
  await book({ rut: rutFor(7), habitaciones: { single: 1 }, huespedes: 1, llegada: '2030-04-01', salida: '2030-04-02' });
  await rejectsWith(book({ rut: rutFor(8), llegada: '2030-05-01', salida: '2030-05-02' }), 'LIMIT_REACHED');
});

test('con 1 habitación activa solo se puede sumar 1 más', async () => {
  await book();
  const err = await rejectsWith(book({ habitaciones: { doble: 2 }, huespedes: 3 }), 'LIMIT_REACHED');
  assert.equal(err.details.restantes, 1);
  const ok = await book({ habitaciones: { single: 1 }, huespedes: 1 });
  assert.match(ok.code, /^HH-[A-Z2-9]{6}$/);
});

test('cancelar libera la habitación y el cupo', async () => {
  await setTotal('doble', 2);
  const first = await book({ habitaciones: { doble: 2 }, huespedes: 4 });
  assert.equal((await avail()).doble, 0);
  await rejectsWith(book({ llegada: '2030-06-01', salida: '2030-06-02' }), 'LIMIT_REACHED');
  await cancelBooking(first.id);
  assert.equal((await avail()).doble, 2);
  await book({ habitaciones: { doble: 2 }, huespedes: 4 });
  await rejectsWith(cancelBooking(first.id), 'NOT_FOUND'); // ya estaba cancelada
});

test('una estadía terminada no cuenta; una en curso sí', async () => {
  const rut = rutFor(1);
  await insertBooking({ checkIn: '2030-01-01', checkOut: '2030-01-10', rut, email: 'ana@correo.cl', quantity: 2 }); // salió hoy
  await book({ habitaciones: { doble: 2 }, huespedes: 4 });

  await resetDb();
  await insertBooking({ checkIn: '2030-01-08', checkOut: '2030-01-12', rut, email: 'ana@correo.cl', quantity: 2 }); // en curso
  await rejectsWith(book(), 'LIMIT_REACHED');
});

/* ---------------- Validaciones ---------------- */

test('rechaza fechas inválidas', async () => {
  let err = await rejectsWith(book({ llegada: '2030-01-09', salida: '2030-01-11' }), 'INVALID');
  assert.ok(err.details.errors.llegada);
  err = await rejectsWith(book({ llegada: '2030-02-03', salida: '2030-02-03' }), 'INVALID');
  assert.ok(err.details.errors.salida);
  err = await rejectsWith(book({ llegada: '2030-02-01', salida: '2030-03-05' }), 'INVALID'); // 32 noches
  assert.ok(err.details.errors.salida);
  err = await rejectsWith(book({ llegada: '2031-02-01', salida: '2031-02-02' }), 'INVALID'); // > 365 días
  assert.ok(err.details.errors.llegada);
  await rejectsWith(getAvailability('2030-02-30', '2030-03-02', opts), 'INVALID'); // 30 de febrero
});

test('la triple recibe 3 personas y dos triples, hasta 6', async () => {
  const una = await book({ huespedes: 3, habitaciones: { triple: 1 } });
  assert.equal(una.guests, 3);
  let err = await rejectsWith(book({ rut: rutFor(21), correo: 'otra@example.com', huespedes: 4, habitaciones: { triple: 1 } }), 'INVALID');
  assert.ok(err.details.errors.huespedes);
  await book({ rut: rutFor(22), correo: 'familia@example.com', huespedes: 6, habitaciones: { triple: 2 } });
  assert.equal((await avail()).triple, 0);
  await rejectsWith(book({ rut: rutFor(23), correo: 'tarde@example.com', huespedes: 3, habitaciones: { triple: 1 } }), 'SOLD_OUT');
});

test('la matrimonial + 1 cama recibe 3 personas y se vende según sus piezas', async () => {
  await rejectsWith(book({ huespedes: 3, habitaciones: { 'matrimonial-plus': 1 } }), 'SOLD_OUT'); // aún sin piezas
  await setTotal('matrimonial-plus', 1);
  const err = await rejectsWith(book({ huespedes: 4, habitaciones: { 'matrimonial-plus': 1 } }), 'INVALID');
  assert.ok(err.details.errors.huespedes);
  const una = await book({ huespedes: 3, habitaciones: { 'matrimonial-plus': 1 } });
  assert.equal(una.guests, 3);
  assert.equal((await avail())['matrimonial-plus'], 0);
  await rejectsWith(book({ rut: rutFor(32), correo: 'tarde@example.com', huespedes: 3, habitaciones: { 'matrimonial-plus': 1 } }), 'SOLD_OUT');
});

test('rechaza capacidad insuficiente y más de 2 habitaciones', async () => {
  let err = await rejectsWith(book({ huespedes: 3, habitaciones: { doble: 1 } }), 'INVALID');
  assert.ok(err.details.errors.huespedes);
  err = await rejectsWith(book({ habitaciones: { single: 2, doble: 1 } }), 'INVALID');
  assert.ok(err.details.errors.habitaciones);
  err = await rejectsWith(book({ habitaciones: {} }), 'INVALID');
  assert.ok(err.details.errors.habitaciones);
  err = await rejectsWith(book({ habitaciones: { suite: 1 } }), 'INVALID');
  assert.ok(err.details.errors.habitaciones);
});

test('rechaza datos personales inválidos y exige aceptación', async () => {
  const err = await rejectsWith(
    book({ rut: '12.345.678-K', correo: 'ana@', telefono: 'abc', nombre: 'A', acepta: false }),
    'INVALID'
  );
  assert.deepEqual(Object.keys(err.details.errors).sort(), ['acepta', 'correo', 'nombre', 'rut', 'telefono']);
});

test('normaliza RUT y correo antes de guardar y comparar', async () => {
  const b = await book({ rut: '10.000.001-' + rutFor(1).slice(-1), correo: '  ANA@Correo.CL ' });
  assert.equal(b.rut, rutFor(1));
  assert.equal(b.email, 'ana@correo.cl');
  await book({ habitaciones: { single: 1 }, huespedes: 1 });
  await rejectsWith(book({ correo: 'Ana@correo.cl', rut: rutFor(9) }), 'LIMIT_REACHED');
});

test('el campo trampa (honeypot) bloquea bots', async () => {
  await rejectsWith(book({ website: 'http://spam.example' }), 'INVALID');
  const { rows } = await query('SELECT count(*)::int AS n FROM bookings');
  assert.equal(rows[0].n, 0);
});

/* ---------------- Concurrencia ---------------- */

test('10 reservas simultáneas por la última habitación: solo 1 se concreta', async () => {
  await setTotal('doble', 1);
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, i) => book({ rut: rutFor(100 + i), correo: `p${i}@correo.cl` }))
  );
  const ok = results.filter((r) => r.status === 'fulfilled');
  const soldOut = results.filter((r) => r.status === 'rejected' && r.reason.code === 'SOLD_OUT');
  assert.equal(ok.length, 1);
  assert.equal(soldOut.length, 9);
  assert.equal((await avail()).doble, 0);
});

test('envíos simultáneos del mismo RUT no se saltan el límite', async () => {
  const results = await Promise.allSettled([
    book({ habitaciones: { doble: 2 }, huespedes: 4 }),
    book({ habitaciones: { matrimonial: 2 }, huespedes: 4 }),
    book({ habitaciones: { single: 1 }, huespedes: 1 }),
  ]);
  const rooms = results
    .filter((r) => r.status === 'fulfilled')
    .reduce((sum, r) => sum + r.value.items.reduce((s, i) => s + i.cantidad, 0), 0);
  assert.ok(rooms <= 2, `se reservaron ${rooms} habitaciones`);
  assert.ok(results.some((r) => r.status === 'rejected' && r.reason.code === 'LIMIT_REACHED'));
});

/* ---------------- Acompañantes ---------------- */

test('se pide el nombre completo de cada acompañante (huéspedes 2…N)', async () => {
  const trio = { huespedes: 3, habitaciones: { triple: 1 } };
  let err = await rejectsWith(book({ ...trio, acompanantes: undefined }), 'INVALID');
  assert.deepEqual(Object.keys(err.details.errors), ['acompanantes']);
  err = await rejectsWith(book({ ...trio, acompanantes: ['Luis Soto'] }), 'INVALID');
  assert.ok(err.details.errors.acompanantes, 'falta un nombre');
  err = await rejectsWith(book({ ...trio, acompanantes: ['Luis Soto', 'Marta Díaz', 'Otra Más'] }), 'INVALID');
  assert.ok(err.details.errors.acompanantes, 'sobra un nombre');
  err = await rejectsWith(book({ ...trio, acompanantes: ['Luis Soto', 'Al'] }), 'INVALID');
  assert.deepEqual(err.details.errors, { acompanante_3: 'Escribe el nombre completo del huésped 3.' });
  err = await rejectsWith(book({ ...trio, acompanantes: ['Luis Soto', { nombre: 'Marta' }] }), 'INVALID');
  assert.ok(err.details.errors.acompanante_3, 'un valor que no es texto no cuenta como nombre');

  // Con un solo huésped no se piden acompañantes
  const solo = await book({ huespedes: 1, habitaciones: { single: 1 }, acompanantes: undefined, rut: rutFor(41), correo: 'solo@correo.cl' });
  assert.deepEqual(solo.companions, []);

  const ok = await book({ ...trio, acompanantes: ['  Luis   Soto ', 'Marta Díaz'] });
  assert.deepEqual(ok.companions, ['Luis Soto', 'Marta Díaz']);
  const { rows } = await query('SELECT companions FROM bookings WHERE id = $1', [ok.id]);
  assert.deepEqual(rows[0].companions, ['Luis Soto', 'Marta Díaz']);

  // La base no acepta más acompañantes que huéspedes − 1
  await assert.rejects(
    query(`UPDATE bookings SET companions = ARRAY['A', 'B', 'C'] WHERE id = $1`, [ok.id]),
    /bookings_companions_check/
  );
});
