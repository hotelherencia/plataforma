// Hoja de aseo en PDF (tamaño carta), para imprimir y entregar a la mucama.
// Circula por el hotel: no lleva nombres ni datos de contacto de los huéspedes.
// Se lee en blanco y negro: lo importante se distingue por el texto, no por el color.
import PDFDocument from 'pdfkit';
import { chileClock, formatDate } from '../lib/dates.js';
import { CLEANING_GROUPS, cleaningOf } from '../lib/housekeeping.js';
import { roomLabel, shortType } from './admin.js';

const PAGE = { width: 612, height: 792, margin: 36 };
const BOTTOM = PAGE.height - PAGE.margin - 16; // deja lugar al número de página
const COLUMNS = [
  { key: 'room', label: 'Pieza', width: 66 },
  { key: 'type', label: 'Tipo', width: 112 },
  { key: 'people', label: 'Personas', width: 104 },
  { key: 'cleaning', label: 'Aseo', width: 62 },
  { key: 'done', label: 'Hecha', width: 44 },
  { key: 'notes', label: 'Observaciones', width: 152 },
];
const WIDTH = COLUMNS.reduce((sum, c) => sum + c.width, 0);
const CLEANING_LABELS = { si: 'SÍ', no: 'NO', revisar: 'REVISAR' };
const INK = '#1F201C';
const MUTED = '#54564E';
const LINE = '#B9B6AE';

const longDate = (iso) =>
  `${new Intl.DateTimeFormat('es-CL', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`))} ${formatDate(iso)}`;

/**
 * rooms y answers: de housekeepingList y readCleaningAnswers, con todas las respuestas.
 * compress: false deja legible el texto del PDF (para los tests).
 */
export function housekeepingPdf({ date, rooms, answers, now = new Date(), compress = true }) {
  // Sin márgenes de pdfkit: con ellos agrega páginas por su cuenta al escribir cerca del borde
  const doc = new PDFDocument({
    size: [PAGE.width, PAGE.height], margin: 0, bufferPages: true, compress, lang: 'es-CL',
    info: { Title: `Hoja de aseo ${formatDate(date)}`, Author: 'Hotel Herencia' },
  });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = PAGE.margin;
  let y = PAGE.margin;
  /** Una línea de texto; si no cabe en width, termina en "…". */
  const text = (value, x, top, { size = 10, bold = false, color = INK, width = WIDTH, align = 'left' } = {}) =>
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color)
      .text(value, x, top, { width, height: size, align, ellipsis: true });
  const rule = (top, width = 0.75) =>
    doc.moveTo(left, top).lineTo(left + WIDTH, top).lineWidth(width).strokeColor(LINE).stroke();

  const cleaning = rooms.map((room) => cleaningOf(room, answers));
  const count = (value) => cleaning.filter((c) => c === value).length;
  const clock = chileClock(now);

  text('Hotel Herencia', left, y, { size: 10, color: MUTED });
  text('Hoja de aseo', left, y + 14, { size: 22, bold: true });
  text(longDate(date), left, y + 18, { size: 14, bold: true, align: 'right' });
  text(`Preparada el ${formatDate(clock.date)} a las ${clock.time}`, left, y + 46, { size: 9, color: MUTED });
  text(`Hacer aseo: ${count('si')}   ·   No hacer: ${count('no')}   ·   Revisar: ${count('revisar')}`, left, y + 45, { size: 11, bold: true, align: 'right' });
  y += 70;

  const tableHead = () => {
    let x = left;
    for (const { label, width } of COLUMNS) {
      text(label, x + 6, y + 4, { size: 9, bold: true, color: MUTED, width: width - 8 });
      x += width;
    }
    y += 18;
    rule(y, 1.25);
  };
  const groupHead = (key, total, continued) => {
    doc.rect(left, y, WIDTH, 20).fill('#E9E6DF');
    const { label, help } = CLEANING_GROUPS[key];
    text(`${label} (${total}) – ${continued ? 'continuación' : help}`, left + 6, y + 6, { size: 10, bold: true });
    y += 20;
  };

  const row = (room, value) => {
    const height = rowHeight(room);
    const middle = (size) => y + (height - size) / 2 + size * 0.1;
    let x = left;
    for (const { key, width } of COLUMNS) {
      const cell = { width: width - 8 };
      if (key === 'room') {
        // Un número largo se achica hasta caber entero: cortado no se sabría qué pieza es
        const label = roomLabel(room.number);
        const size = Math.min(12, 12 * (cell.width - 1) / doc.font('Helvetica-Bold').fontSize(12).widthOfString(label));
        text(label, x + 6, middle(size), { ...cell, size, bold: true });
      }
      if (key === 'type') text(shortType(room.type_name), x + 6, middle(10), cell);
      if (key === 'people') {
        room.people.forEach((line, i) => text(line, x + 6, middle(10) + (i - (room.people.length - 1) / 2) * 13, cell));
      }
      if (key === 'cleaning') {
        // NO va en negativo: es la pieza a la que no hay que entrar
        if (value === 'no') doc.rect(x + 4, y + (height - 18) / 2, 34, 18).fill(INK);
        text(CLEANING_LABELS[value], x + 4, middle(value === 'revisar' ? 10 : 12), {
          size: value === 'revisar' ? 10 : 12, bold: true, color: value === 'no' ? '#FFFFFF' : INK,
          width: value === 'revisar' ? width - 4 : 34, align: value === 'revisar' ? 'left' : 'center',
        });
      }
      if (key === 'done' && value !== 'no') doc.rect(x + 12, y + (height - 13) / 2, 13, 13).lineWidth(1).strokeColor(INK).stroke();
      x += width;
    }
    y += height;
    rule(y);
  };
  const rowHeight = (room) => (room.people.length > 1 ? 34 : 28);

  tableHead();
  for (const key of Object.keys(CLEANING_GROUPS)) {
    const list = rooms.filter((room) => room.group === key);
    list.forEach((room, i) => {
      // El título de un grupo no queda solo al final de la página
      const needed = rowHeight(room) + (i === 0 ? 20 : 0);
      const newPage = y + needed > BOTTOM;
      if (newPage) {
        doc.addPage();
        y = PAGE.margin;
        text(`Hoja de aseo · ${longDate(date)}`, left, y, { size: 10, bold: true });
        y += 18;
        tableHead();
      }
      if (i === 0 || newPage) groupHead(key, list.length, i > 0);
      row(room, cleaningOf(room, answers));
    });
  }

  const pages = doc.bufferedPageRange().count;
  for (let i = 0; pages > 1 && i < pages; i++) {
    doc.switchToPage(i);
    text(`Página ${i + 1} de ${pages}`, left, PAGE.height - PAGE.margin - 8, { size: 8, color: MUTED, align: 'right' });
  }
  doc.end();
  return done;
}
