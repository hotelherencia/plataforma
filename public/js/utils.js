/* ==========================================================================
   Utilidades compartidas por main.js y booking.js
   ========================================================================== */

export const CONFIG = {
  whatsapp: '56956491501',
  hotel: 'Hotel Herencia',
};

export const $ = (sel, ctx = document) => ctx.querySelector(sel);
export const $$ = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel));

export const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------------- Fechas ---------------- */
const pad = (n) => String(n).padStart(2, '0');

/** Fecha local en formato yyyy-mm-dd, el que usan los <input type="date">. */
export const toISODate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** yyyy-mm-dd → dd/mm/aaaa */
export const formatDate = (iso) => {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
};

export const addDays = (iso, days) => {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + days);
  return toISODate(date);
};

/** Mínimo hoy y salida posterior a la llegada. */
export function linkDateInputs(checkin, checkout) {
  if (!checkin || !checkout) return;
  const today = toISODate(new Date());
  checkin.min = today;
  checkout.min = addDays(today, 1);

  checkin.addEventListener('change', () => {
    if (!checkin.value) {
      checkout.min = addDays(today, 1);
      return;
    }
    const minOut = addDays(checkin.value, 1);
    checkout.min = minOut;
    if (checkout.value && checkout.value < minOut) checkout.value = '';
  });
}

/* ---------------- WhatsApp ---------------- */
export const waLink = (text) => `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(text)}`;

export const generalMessage = () => `Hola, me gustaría hacer una consulta sobre ${CONFIG.hotel}.`;

/** Mensaje de reserva para WhatsApp (respaldo si la reserva en línea no está disponible). */
export const bookingMessage = ({ llegada, salida, huespedes } = {}) => [
  `Hola, quiero reservar en ${CONFIG.hotel}.`,
  `Llegada: ${llegada ? formatDate(llegada) : 'por definir'}`,
  `Salida: ${salida ? formatDate(salida) : 'por definir'}`,
  huespedes ? `Huéspedes: ${huespedes}` : '',
].filter(Boolean).join('\n');

/* ---------------- Errores de formulario ---------------- */
export const MESSAGES = {
  valueMissing: 'Este campo es obligatorio.',
  typeMismatch: { email: 'Ingresa un correo válido, por ejemplo nombre@correo.cl.' },
  patternMismatch: { tel: 'Ingresa un teléfono válido, por ejemplo +56 9 1234 5678.' },
  tooShort: 'Escribe tu nombre completo.',
  rangeUnderflow: 'Debe haber al menos 1 huésped.',
  rangeOverflow: 'Para grupos muy grandes, cuéntanos el detalle en el mensaje.',
  badInput: 'Revisa este dato.',
  dateOrder: 'La salida debe ser posterior a la llegada.',
  datePast: 'Elige una fecha desde hoy en adelante.',
};

/** Mensaje en español según la validación nativa del campo. */
export function errorFor(field) {
  const v = field.validity;
  if (v.valid) return '';
  if (v.valueMissing) return field.type === 'checkbox' ? 'Debes aceptar para continuar.' : MESSAGES.valueMissing;
  if (v.typeMismatch) return MESSAGES.typeMismatch[field.type] || MESSAGES.badInput;
  if (v.patternMismatch) return MESSAGES.patternMismatch[field.type] || MESSAGES.badInput;
  if (v.tooShort) return MESSAGES.tooShort;
  if (v.rangeUnderflow) return field.type === 'date' ? MESSAGES.datePast : MESSAGES.rangeUnderflow;
  if (v.rangeOverflow) return MESSAGES.rangeOverflow;
  if (v.customError) return field.validationMessage;
  return MESSAGES.badInput;
}

/** Muestra u oculta el error de un campo (usa el elemento #<id>-error). */
export function showError(field, message) {
  const box = document.getElementById(`${field.id}-error`);
  if (message) {
    field.setAttribute('aria-invalid', 'true');
    if (box) {
      box.textContent = message;
      field.setAttribute('aria-describedby', box.id);
    }
  } else {
    field.removeAttribute('aria-invalid');
    if (box) box.textContent = '';
  }
}
