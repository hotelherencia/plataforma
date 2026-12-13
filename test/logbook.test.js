import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb } from './helpers.js';

const { BookingError } = await import('../server/lib/bookings.js');
const { createReport, currentShift, listShifts, previousShift, shiftStatus, welcomeReport } = await import('../server/lib/logbook.js');
const { closePool, query } = await import('../server/db.js');
const { applySchema } = await import('../server/setup-db.js');

/** Hora de Chile en enero (verano, UTC−3). */
const at = (local) => new Date(`${local}:00-03:00`);

async function rejectsWith(promise, code, pattern) {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof BookingError, `se esperaba BookingError y llegó ${err}`);
    assert.equal(err.code, code, err.message);
    if (pattern) assert.match(err.message, pattern);
    return err;
  }
  assert.fail('se esperaba un error');
}

const tarde = at('2030-01-10T16:00'); // Tarde del 10/01
const datos = (o = {}) => ({ autor: 'Ana Pérez', turno: '2030-01-10|tarde', texto: 'Sin novedades.', ...o });

beforeEach(resetDb);
after(closePool);

test('el turno se deduce de la hora de Chile; la Noche es del día en que empieza', () => {
  assert.deepEqual(currentShift(at('2030-01-10T06:59')), { date: '2030-01-09', shift: 'noche' });
  assert.deepEqual(currentShift(at('2030-01-10T07:00')), { date: '2030-01-10', shift: 'manana' });
  assert.deepEqual(currentShift(at('2030-01-10T14:59')), { date: '2030-01-10', shift: 'manana' });
  assert.deepEqual(currentShift(at('2030-01-10T15:00')), { date: '2030-01-10', shift: 'tarde' });
  assert.deepEqual(currentShift(at('2030-01-10T22:59')), { date: '2030-01-10', shift: 'tarde' });
  assert.deepEqual(currentShift(at('2030-01-10T23:00')), { date: '2030-01-10', shift: 'noche' });
  // En invierno (UTC−4) también
  assert.deepEqual(currentShift(new Date('2030-07-10T23:30:00-04:00')), { date: '2030-07-10', shift: 'noche' });

  assert.deepEqual(previousShift({ date: '2030-01-10', shift: 'manana' }), { date: '2030-01-09', shift: 'noche' });
  assert.deepEqual(previousShift({ date: '2030-01-10', shift: 'tarde' }), { date: '2030-01-10', shift: 'manana' });
  assert.deepEqual(previousShift({ date: '2030-01-10', shift: 'noche' }), { date: '2030-01-10', shift: 'tarde' });
});

test('la novedad general exige nombre, turno actual o anterior y texto; hay una sola por turno', async () => {
  const opts = { now: tarde };
  await rejectsWith(createReport(datos({ autor: '   ' }), opts), 'INVALID', /nombre/);
  await rejectsWith(createReport(datos({ autor: 'x'.repeat(61) }), opts), 'INVALID', /60/);
  await rejectsWith(createReport(datos({ turno: '2030-01-09|tarde' }), opts), 'INVALID', /turno/);
  await rejectsWith(createReport(datos({ turno: '2030-01-10|noche' }), opts), 'INVALID', /turno/);
  await rejectsWith(createReport(datos({ texto: ' \r\n ' }), opts), 'INVALID', /Escribe la novedad general/);
  await rejectsWith(createReport(datos({ texto: 'a'.repeat(10001) }), opts), 'INVALID', /10\.000/);
  assert.equal((await query('SELECT count(*)::int AS n FROM shift_reports')).rows[0].n, 0);

  const ok = await createReport(datos({ autor: '  Ana   Pérez ', texto: 'Caja cuadrada.\r\nSin pendientes.' }), opts);
  assert.equal(ok.author, 'Ana Pérez');
  await rejectsWith(createReport(datos({ autor: 'Luis' }), opts), 'INVALID', /La Tarde del 10\/01\/2030 ya tiene su novedad general/);
  // El turno siguiente puede escribir la del turno que terminó
  await createReport(datos({ turno: '2030-01-10|manana' }), opts);
  // A las 02:00 del 11/01 el turno es la Noche del 10/01, y el anterior la Tarde (que ya tiene la suya)
  await createReport(datos({ turno: '2030-01-10|noche' }), { now: at('2030-01-11T02:00') });
  await rejectsWith(createReport(datos({ turno: '2030-01-10|tarde' }), { now: at('2030-01-11T02:00') }), 'INVALID', /ya tiene/);

  const { rows } = await query('SELECT shift_date, shift, author, body FROM shift_reports ORDER BY id');
  assert.deepEqual(rows, [
    { shift_date: '2030-01-10', shift: 'tarde', author: 'Ana Pérez', body: 'Caja cuadrada.\nSin pendientes.' },
    { shift_date: '2030-01-10', shift: 'manana', author: 'Ana Pérez', body: 'Sin novedades.' },
    { shift_date: '2030-01-10', shift: 'noche', author: 'Ana Pérez', body: 'Sin novedades.' },
  ]);
});

test('la base no deja editar, borrar ni duplicar una novedad general', async () => {
  const { id } = await createReport(datos(), { now: tarde });
  await assert.rejects(query('UPDATE shift_reports SET body = $2 WHERE id = $1', [id, 'Otro texto']), /no permite editar ni borrar/);
  await assert.rejects(query('DELETE FROM shift_reports WHERE id = $1', [id]), /no permite editar ni borrar/);
  await assert.rejects(
    query(`INSERT INTO shift_reports (shift_date, shift, author, body) VALUES ('2030-01-10', 'tarde', 'Luis', 'Otra')`),
    /shift_reports_shift_date_shift_key/
  );
  const { rows } = await query('SELECT author, body FROM shift_reports');
  assert.deepEqual(rows, [{ author: 'Ana Pérez', body: 'Sin novedades.' }]);
});

test('shiftStatus dice si el turno actual y el anterior ya tienen su novedad general', async () => {
  const estado = async () => {
    const s = await shiftStatus({ now: tarde });
    return [s.current, s.previous, s.currentDone, s.previousDone];
  };
  const tardeDel10 = { date: '2030-01-10', shift: 'tarde' };
  const mananaDel10 = { date: '2030-01-10', shift: 'manana' };
  assert.deepEqual(await estado(), [tardeDel10, mananaDel10, false, false]);
  await createReport(datos({ turno: '2030-01-10|manana' }), { now: tarde });
  assert.deepEqual(await estado(), [tardeDel10, mananaDel10, false, true]);
  await createReport(datos(), { now: tarde });
  assert.deepEqual(await estado(), [tardeDel10, mananaDel10, true, true]);
});

test('el historial trae todos los turnos desde la primera novedad general y marca los que faltan', async () => {
  await createReport(datos({ turno: '2030-01-08|manana', texto: 'Llegó un grupo.' }), { now: at('2030-01-08T10:00') });
  await createReport(datos({ turno: '2030-01-08|noche', autor: 'Marta', texto: 'Ruido en el segundo piso.' }), { now: at('2030-01-09T03:00') });
  await createReport(datos({ turno: '2030-01-09|tarde', texto: 'Caja cuadrada.' }), { now: at('2030-01-09T23:30') });
  await createReport(datos({ turno: '2030-01-10|manana', texto: 'Sin novedades.' }), { now: tarde });

  const resumen = (shifts) => shifts.map((s) => `${s.date} ${s.shift} ${s.report ? 'ok' : s.missing ? 'falta' : 'en curso'}`);
  let list = await listShifts({ now: tarde });
  assert.equal(list.from, '2030-01-04');
  assert.equal(list.to, '2030-01-10');
  assert.equal(list.limited, false);
  // Los turnos anteriores a la primera novedad general (antes del 08/01 en la mañana) no se listan
  assert.deepEqual(resumen(list.shifts), [
    '2030-01-10 tarde en curso',
    '2030-01-10 manana ok',
    '2030-01-09 noche falta',
    '2030-01-09 tarde ok',
    '2030-01-09 manana falta',
    '2030-01-08 noche ok',
    '2030-01-08 tarde falta',
    '2030-01-08 manana ok',
  ]);
  assert.equal(list.missingCount, 3);
  assert.equal(list.shifts[0].current, true);
  assert.equal(list.shifts[5].report.author, 'Marta');

  assert.deepEqual(resumen((await listShifts({ desde: '2030-01-09', hasta: '2030-01-09', now: tarde })).shifts), [
    '2030-01-09 noche falta', '2030-01-09 tarde ok', '2030-01-09 manana falta',
  ]);
  // Con búsqueda, solo las novedades que coinciden (en el texto o el nombre)
  list = await listShifts({ q: 'MARTA', now: tarde });
  assert.deepEqual(resumen(list.shifts), ['2030-01-08 noche ok']);
  assert.equal(list.missingCount, 0);
  assert.deepEqual(resumen((await listShifts({ q: 'caja', now: tarde })).shifts), ['2030-01-09 tarde ok']);

  // Con una novedad más antigua, el libro empieza antes: toda la semana cuenta
  await createReport(datos({ turno: '2029-12-30|tarde' }), { now: at('2029-12-30T16:00') });
  list = await listShifts({ now: tarde });
  assert.equal(list.shifts.length, 20); // del 04/01 en la mañana a la Tarde del 10/01
  assert.equal(list.missingCount, 15); // 20 − 4 con novedad − el turno en curso

  list = await listShifts({ desde: '2029-01-01', hasta: '2030-01-10', now: tarde });
  assert.equal(list.limited, true);
  assert.equal(list.from, '2029-10-03');
});

test('Bienvenida: la novedad del turno anterior o, si faltó, la última disponible', async () => {
  const noche = at('2030-01-10T23:30'); // Noche del 10/01: el turno anterior es la Tarde
  const resumen = (w) => (w.report ? [w.report.date, w.report.shift, w.report.author, w.report.body, w.isPrevious] : null);

  // Libro vacío: nada que mostrar
  let w = await welcomeReport({ now: tarde });
  assert.deepEqual(w.current, { date: '2030-01-10', shift: 'tarde' });
  assert.deepEqual(w.previous, { date: '2030-01-10', shift: 'manana' });
  assert.equal(w.report, null);
  assert.equal(w.isPrevious, false);

  // La Mañana del 10 no escribió la suya: se muestra la última disponible (la Noche del 09)
  await createReport(datos({ turno: '2030-01-09|noche', autor: 'Marta', texto: 'Noche tranquila.' }), { now: at('2030-01-10T06:30') });
  assert.deepEqual(resumen(await welcomeReport({ now: tarde })), ['2030-01-09', 'noche', 'Marta', 'Noche tranquila.', false]);

  // Con la de la Mañana, en la Tarde se muestra esa, con la fecha y la hora en que se escribió
  await createReport(datos({ turno: '2030-01-10|manana', texto: 'Caja cuadrada.\nSin pendientes.' }), { now: tarde });
  w = await welcomeReport({ now: tarde });
  assert.deepEqual(resumen(w), ['2030-01-10', 'manana', 'Ana Pérez', 'Caja cuadrada.\nSin pendientes.', true]);
  assert.match(w.report.createdDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(w.report.createdTime, /^\d{2}:\d{2}$/);

  // En la Noche, sin la de la Tarde: aviso y la última disponible (la Mañana)
  assert.deepEqual(resumen(await welcomeReport({ now: noche })), ['2030-01-10', 'manana', 'Ana Pérez', 'Caja cuadrada.\nSin pendientes.', false]);

  // La novedad del turno actual no cuenta: la Tarde sigue viendo la de la Mañana…
  await createReport(datos({ texto: 'Escrita antes de terminar.' }), { now: tarde });
  assert.equal((await welcomeReport({ now: tarde })).report.shift, 'manana');
  // …y la Noche ya ve la de la Tarde
  assert.deepEqual(resumen(await welcomeReport({ now: noche })), ['2030-01-10', 'tarde', 'Ana Pérez', 'Escrita antes de terminar.', true]);
});

test('migración: la tabla de novedades sueltas se elimina solo si está vacía', async () => {
  const exists = async () => (await query(`SELECT to_regclass('logbook_entries') AS t`)).rows[0].t !== null;
  try {
    await query('DROP TABLE IF EXISTS logbook_entries CASCADE');
    await query('CREATE TABLE logbook_entries (id serial PRIMARY KEY, body text)');
    await applySchema();
    assert.equal(await exists(), false, 'vacía: se elimina');

    await query('CREATE TABLE logbook_entries (id serial PRIMARY KEY, body text)');
    await query(`INSERT INTO logbook_entries (body) VALUES ('Algo anotado')`);
    await applySchema();
    assert.equal(await exists(), true, 'con algo anotado: se conserva');
    assert.equal((await query('SELECT count(*)::int AS n FROM logbook_entries')).rows[0].n, 1);
  } finally {
    await query('DROP TABLE IF EXISTS logbook_entries CASCADE');
  }
});
