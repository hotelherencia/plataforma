// Reservas ficticias para probar el panel en desarrollo: npm run db:demo
//
// Crea, con fechas relativas a hoy, reservas del sitio (en curso, que salen hoy,
// que llegan hoy, futuras y una cancelada) y reservas por otros canales, y les
// asigna piezas para que el mapa y la tabla de ocupación muestren todos los
// estados. Usa las mismas funciones que el sitio y el panel, así que respeta la
// disponibilidad y las reglas, pero NO envía correos (los envía solo la ruta web).
//
// Se reconocen por el correo @ejemplo.test (dominio reservado: nunca entrega
// correo) y, en otros canales, por la nota "Ficticia: …". Al volver a ejecutarlo
// se borran las anteriores y se crean de nuevo con las fechas de hoy.
//   npm run db:demo              crea (o recrea) las reservas ficticias
//   npm run db:demo -- --borrar  solo las borra
import { pathToFileURL } from 'node:url';
import { query, closePool } from './db.js';
import { createBooking, cancelBooking } from './lib/bookings.js';
import { createBlock } from './lib/admin-data.js';
import { assignRoom, registerArrival } from './lib/rooms.js';
import { addDays, todayInChile } from './lib/dates.js';
import { computeDv } from '../public/js/rut.js';

const DOMAIN = 'ejemplo.test';
const BLOCK_PREFIX = 'Ficticia:';

/** Borra solo los datos ficticios (sus piezas asignadas se liberan en cascada). */
export async function deleteDemoData() {
  const bookings = await query('DELETE FROM bookings WHERE email LIKE $1', [`%@${DOMAIN}`]);
  const blocks = await query('DELETE FROM blocks WHERE note LIKE $1', [`${BLOCK_PREFIX}%`]);
  return { bookings: bookings.rowCount, blocks: blocks.rowCount };
}

// d: días desde hoy (negativo = antes de hoy). piezas: números de pieza a asignar (vacío = sin asignar).
const BOOKINGS = [
  // En curso esta noche
  { nombre: 'Valentina Rojas Muñoz', acompanantes: ['Felipe Rojas Muñoz'], hab: { matrimonial: 1 }, d: [-2, 2], piezas: ['9'] },
  { nombre: 'Diego Fuentes Soto', acompanantes: [], hab: { single: 1 }, d: [-1, 3], piezas: ['7'] },
  { nombre: 'Carolina Pérez Lagos', acompanantes: ['Andrés Pérez Lagos', 'Sofía Pérez Lagos'], hab: { triple: 1 }, d: [-3, 1], piezas: ['17'] },
  // Sale hoy (la pieza 2 recibe hoy a otra reserva: "Confirmada" con la marca "Sale")
  { nombre: 'Matías González Vera', acompanantes: ['Paula Ibarra Rivas'], hab: { matrimonial: 1 }, d: [-2, 0], piezas: ['2'] },
  // Llegan hoy
  { nombre: 'Javiera Morales Castro', acompanantes: ['Nicolás Morales Castro'], hab: { matrimonial: 1 }, d: [0, 2], piezas: ['2'] },
  { nombre: 'Sebastián Araya Díaz', acompanantes: ['Daniela Araya Díaz', 'Cristóbal Araya Díaz', 'Renata Araya Díaz'], hab: { doble: 2 }, d: [0, 3], piezas: ['5', '6'], comentarios: 'Llegamos tarde, cerca de las 22:00.' },
  { nombre: 'Camila Soto Reyes', acompanantes: ['Vicente Soto Reyes'], hab: { matrimonial: 1 }, d: [0, 1], piezas: [] },
  // Próximas
  { nombre: 'Tomás Herrera Pino', acompanantes: ['Catalina Herrera Pino', 'Agustín Herrera Pino'], hab: { 'matrimonial-plus': 1 }, d: [1, 4], piezas: ['8'] },
  { nombre: 'Fernanda Vargas Ortiz', acompanantes: ['Rodrigo Vargas Ortiz'], hab: { matrimonial: 1 }, d: [2, 5], piezas: [] },
  { nombre: 'Ignacio Castillo Bravo', acompanantes: [], hab: { single: 1 }, d: [3, 5], piezas: [] },
  { nombre: 'Antonia Silva Espinoza', acompanantes: ['Pedro Silva Espinoza', 'Josefa Silva Espinoza', 'Martín Silva Espinoza'], hab: { matrimonial: 2 }, d: [5, 8], piezas: [] },
  { nombre: 'Benjamín Muñoz Tapia', acompanantes: ['Florencia Muñoz Tapia', 'Emilia Muñoz Tapia'], hab: { triple: 1 }, d: [7, 10], piezas: [] },
  { nombre: 'Isidora Navarro Campos', acompanantes: ['Gabriel Navarro Campos'], hab: { doble: 1 }, d: [10, 12], piezas: [] },
  { nombre: 'Joaquín Sepúlveda Rivas', acompanantes: ['Amanda Sepúlveda Rivas'], hab: { matrimonial: 1 }, d: [14, 17], piezas: [] },
  { nombre: 'Martina Contreras Leiva', acompanantes: ['Lucas Contreras Leiva', 'Julieta Contreras Leiva'], hab: { 'matrimonial-plus': 1 }, d: [18, 21], piezas: [] },
  // Cancelada (aparece en Reservas con "Todas")
  { nombre: 'Lucas Gutiérrez Mena', acompanantes: ['Elena Gutiérrez Mena'], hab: { doble: 1 }, d: [4, 6], piezas: [], cancelar: true },
];

const BLOCKS = [
  { canal: 'booking', roomType: 'matrimonial', cantidad: 2, d: [0, 3], nota: 'Booking.com 4471823', piezas: ['3', '4'] },
  { canal: 'airbnb', roomType: 'matrimonial-plus', cantidad: 1, d: [2, 6], nota: 'Airbnb HMX9Q2', piezas: [] },
  { canal: 'telefono', roomType: 'single', cantidad: 1, d: [6, 8], nota: 'Teléfono, pagará al llegar', piezas: [] },
];

const slug = (name) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(' ').slice(0, 2).join('.');

export async function createDemoData(today = todayInChile()) {
  const { rows } = await query('SELECT id, number FROM rooms');
  const roomId = new Map(rows.map((r) => [r.number, Number(r.id)]));
  const assign = async (kind, id, numbers, checkIn) => {
    for (const number of numbers) {
      if (!roomId.has(number)) throw new Error(`La pieza ${number} no existe: ajusta BOOKINGS/BLOCKS en server/demo-data.js.`);
      // Las estadías que ya empezaron (o salen hoy) se asignan como si fuera su día de llegada
      await assignRoom({ kind, id, roomId: roomId.get(number) }, { today: checkIn < today ? checkIn : today });
    }
  };

  const created = [];
  for (const [i, b] of BOOKINGS.entries()) {
    const llegada = addDays(today, b.d[0]);
    const salida = addDays(today, b.d[1]);
    const body = String(15_200_000 + i * 7919);
    const booking = await createBooking({
      llegada,
      salida,
      huespedes: b.acompanantes.length + 1,
      habitaciones: b.hab,
      nombre: b.nombre,
      acompanantes: b.acompanantes,
      rut: body + computeDv(body),
      correo: `${slug(b.nombre)}@${DOMAIN}`,
      telefono: `+56 9 ${String(5100_0000 + i * 1373).replace(/(\d{4})(\d{4})/, '$1 $2')}`,
      comentarios: b.comentarios ?? '',
      acepta: true,
      website: '',
    }, { today: llegada < today ? llegada : today });
    await assign('booking', Number(booking.id), b.piezas, llegada);
    // Las que empezaron antes de hoy ya llegaron ("En estadía"); las de hoy quedan "Confirmada"
    if (llegada < today) await registerArrival({ kind: 'booking', id: Number(booking.id) }, { today: llegada });
    if (b.cancelar) await cancelBooking(Number(booking.id));
    created.push({ codigo: booking.code, titular: b.nombre, llegada, salida, piezas: b.piezas.join(', ') || '—', estado: b.cancelar ? 'cancelada' : '' });
  }

  for (const bl of BLOCKS) {
    const desde = addDays(today, bl.d[0]);
    const hasta = addDays(today, bl.d[1]);
    const nota = `${BLOCK_PREFIX} ${bl.nota}`;
    await createBlock({ canal: bl.canal, roomType: bl.roomType, desde, hasta, cantidad: bl.cantidad, nota }, { today });
    const { rows: [block] } = await query('SELECT id FROM blocks WHERE note = $1 ORDER BY id DESC LIMIT 1', [nota]);
    await assign('block', Number(block.id), bl.piezas, desde);
    created.push({ codigo: '(otro canal)', titular: nota, llegada: desde, salida: hasta, piezas: bl.piezas.join(', ') || '—', estado: '' });
  }
  return created;
}

// Solo se ejecuta al llamarlo directamente (npm run db:demo)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.env.NODE_ENV === 'production') throw new Error('Las reservas ficticias son solo para desarrollo (NODE_ENV=production).');
    const removed = await deleteDemoData();
    if (removed.bookings || removed.blocks) {
      console.log(`Borradas: ${removed.bookings} reservas ficticias del sitio y ${removed.blocks} por otros canales.`);
    }
    if (!process.argv.includes('--borrar')) {
      const created = await createDemoData();
      console.log(`Creadas ${created.length} reservas ficticias (sin enviar correos):`);
      console.table(created);
    }
  } catch (err) {
    console.error('No se pudieron crear las reservas ficticias:', err.message);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
