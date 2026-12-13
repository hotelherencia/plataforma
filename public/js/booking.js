/* ==========================================================================
   Reserva en línea desde la barra del hero
   Paso 1: elegir habitaciones (según disponibilidad real)
   Paso 2: datos del huésped (RUT, correo…) y nombres de los acompañantes
   Paso 3: confirmación
   ========================================================================== */
import { $, $$, formatDate, linkDateInputs, waLink, bookingMessage, errorFor, showError, prefersReducedMotion } from './utils.js';
import { formatRut, isValidRut } from './rut.js';
import { offerRooms } from './room-offer.js';

const MAX_ROOMS = 2;

const bar = $('#booking-bar');
const dialog = $('#booking-dialog');

const state = {
  llegada: '',
  salida: '',
  huespedes: 1,
  noches: 0,
  tipos: [],
  seleccion: {},
  preselect: null,
  busy: false,
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const totalRooms = () => Object.values(state.seleccion).reduce((a, b) => a + b, 0);
const capacity = () =>
  state.tipos.reduce((sum, t) => sum + (state.seleccion[t.slug] || 0) * t.capacidad, 0);
/** Tipos que se muestran para la cantidad de huéspedes, con `elegible` en cada uno. */
const offered = () => offerRooms(state.tipos, state.huespedes);

/* ---------------- API ---------------- */

async function api(url, options = {}) {
  let res;
  try {
    res = await fetch(url, { headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, ...options });
  } catch {
    throw Object.assign(new Error('network'), { network: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || 'Error'), { status: res.status, data });
  return data;
}

/* ---------------- Diálogo y pasos ---------------- */

const TITLES = { 1: 'Elige tus habitaciones', 2: 'Tus datos', 3: '¡Reserva confirmada!' };

function setStep(step) {
  $$('[data-step]', dialog).forEach((el) => { el.hidden = Number(el.dataset.step) !== step; });
  $$('[data-step-indicator]', dialog).forEach((li) => {
    const n = Number(li.dataset.stepIndicator);
    if (n === step) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
    li.classList.toggle('is-done', n < step);
  });
  $('#bd-title').textContent = TITLES[step];
  dialog.dataset.currentStep = String(step);
  $('.booking-dialog__inner', dialog).scrollTop = 0;
}

function setStatus(type, message, { whatsapp = false } = {}) {
  const box = $('#bd-status');
  box.replaceChildren();
  box.className = 'booking-status';
  if (!message) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  if (type) box.classList.add(`is-${type}`);
  const text = document.createElement('p');
  text.textContent = message;
  box.append(text);
  if (whatsapp) {
    const link = document.createElement('a');
    link.className = 'btn btn--outline btn--sm';
    link.href = waLink(bookingMessage(state));
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Reservar por WhatsApp';
    box.append(link);
  }
}

function openDialog() {
  if (!dialog.open) dialog.showModal();
  document.documentElement.classList.add('has-dialog');
}

function closeDialog() {
  if (state.busy) return;
  dialog.close();
}

function renderSummary() {
  $('#bd-summary').textContent =
    `${formatDate(state.llegada)} → ${formatDate(state.salida)} · ${plural(state.noches, 'noche', 'noches')} · ${plural(state.huespedes, 'huésped', 'huéspedes')}`;
}

/* ---------------- Paso 1: habitaciones ---------------- */

function stockLabel({ disponibles, elegible }) {
  if (disponibles <= 0) return 'Sin disponibilidad';
  if (!elegible) return `No alcanza para ${plural(state.huespedes, 'huésped', 'huéspedes')}`;
  if (disponibles === 1) return 'Queda 1';
  return `Quedan ${disponibles}`;
}

function renderRooms() {
  const list = $('#bd-rooms');
  list.replaceChildren();
  const total = totalRooms();
  const tipos = offered();

  for (const tipo of tipos) {
    const qty = state.seleccion[tipo.slug] || 0;
    const li = document.createElement('li');
    li.className = 'room-option';
    li.classList.toggle('is-selected', qty > 0);
    li.classList.toggle('is-soldout', !tipo.elegible);

    const info = document.createElement('div');
    info.className = 'room-option__info';
    const name = document.createElement('strong');
    name.textContent = tipo.nombre;
    const cap = document.createElement('span');
    cap.textContent = `Hasta ${plural(tipo.capacidad, 'persona', 'personas')}`;
    info.append(name, cap);

    const stock = document.createElement('span');
    stock.className = 'room-option__stock';
    stock.classList.toggle('is-low', tipo.disponibles === 1);
    stock.textContent = stockLabel(tipo);

    const stepper = document.createElement('div');
    stepper.className = 'stepper';
    const dec = document.createElement('button');
    dec.type = 'button';
    dec.className = 'stepper__btn';
    dec.textContent = '−';
    dec.setAttribute('aria-label', `Quitar una ${tipo.nombre}`);
    dec.disabled = qty === 0;
    dec.addEventListener('click', () => changeQty(tipo.slug, -1));

    const out = document.createElement('output');
    out.className = 'stepper__value';
    out.textContent = String(qty);
    out.setAttribute('aria-label', `${tipo.nombre}: ${qty} seleccionadas`);

    const inc = document.createElement('button');
    inc.type = 'button';
    inc.className = 'stepper__btn';
    inc.textContent = '+';
    inc.setAttribute('aria-label', `Agregar una ${tipo.nombre}`);
    inc.disabled = !tipo.elegible || qty >= tipo.disponibles || total >= MAX_ROOMS;
    inc.addEventListener('click', () => changeQty(tipo.slug, +1));

    stepper.append(dec, out, inc);
    li.append(info, stock, stepper);
    list.append(li);
  }

  const cap = capacity();
  $('#bd-capacity').textContent = total
    ? `${plural(total, 'habitación', 'habitaciones')} para ${plural(cap, 'persona', 'personas')} · ${plural(state.huespedes, 'huésped', 'huéspedes')}`
    : `Elige hasta ${MAX_ROOMS} habitaciones.`;

  if (tipos.length && tipos.every((t) => !t.elegible)) {
    setStatus('error', 'No quedan habitaciones para esas fechas. Prueba con otras fechas o escríbenos.', { whatsapp: true });
  }
}

function changeQty(slug, delta) {
  const tipos = offered();
  const idx = tipos.findIndex((t) => t.slug === slug);
  const tipo = tipos[idx];
  if (!tipo?.elegible) return;
  const next = Math.max(0, Math.min((state.seleccion[slug] || 0) + delta, tipo.disponibles));
  if (delta > 0 && totalRooms() >= MAX_ROOMS) return;
  if (next) state.seleccion[slug] = next;
  else delete state.seleccion[slug];
  $('#bd-rooms-error').textContent = '';
  renderRooms();
  // Mantiene el foco en el mismo control después de redibujar
  const btn = $$('.room-option', dialog)[idx]?.querySelectorAll('.stepper__btn')[delta > 0 ? 1 : 0];
  if (btn && !btn.disabled) btn.focus();
}

function validateRooms() {
  const total = totalRooms();
  if (total < 1) return 'Elige al menos una habitación.';
  if (total > MAX_ROOMS) return `Puedes reservar hasta ${MAX_ROOMS} habitaciones.`;
  const cap = capacity();
  if (cap < state.huespedes) {
    return `Las habitaciones elegidas reciben hasta ${plural(cap, 'persona', 'personas')} y son ${plural(state.huespedes, 'huésped', 'huéspedes')}. ${total < MAX_ROOMS ? 'Agrega otra habitación' : 'Elige habitaciones más amplias'} o reduce los huéspedes.`;
  }
  return '';
}

/* ---------------- Búsqueda (barra del hero) ---------------- */

async function search() {
  state.llegada = bar.llegada.value;
  state.salida = bar.salida.value;
  state.huespedes = Number(bar.huespedes.value) || 1;
  state.tipos = [];
  state.seleccion = {};

  openDialog();
  setStep(1);
  renderSummary();
  $('#bd-rooms').replaceChildren();
  $('#bd-capacity').textContent = '';
  $('#bd-rooms-error').textContent = '';
  setStatus('loading', 'Buscando disponibilidad…');

  try {
    const data = await api(`/api/availability?llegada=${encodeURIComponent(state.llegada)}&salida=${encodeURIComponent(state.salida)}`);
    state.tipos = data.tipos;
    state.noches = data.noches;
    const pre = state.preselect && offered().find((t) => t.slug === state.preselect && t.elegible);
    if (pre) state.seleccion[pre.slug] = 1;
    renderSummary();
    setStatus('', '');
    renderRooms();
  } catch (err) {
    if (err.data?.errors) {
      setStatus('error', Object.values(err.data.errors)[0]);
    } else if (err.status === 429) {
      setStatus('error', err.message, { whatsapp: true });
    } else {
      setStatus('error', 'No pudimos consultar la disponibilidad en este momento.', { whatsapp: true });
    }
  }
}

function initBar() {
  linkDateInputs(bar.llegada, bar.salida);
  bar.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!bar.reportValidity()) return;
    search();
  });
}

/** Botones "Reservar" del sitio: llevan a la barra; si ya tiene fechas, abre la disponibilidad. */
function initBookButtons() {
  $$('[data-book]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      state.preselect = btn.dataset.roomType || null;
      if (bar.llegada.value && bar.salida.value && bar.checkValidity()) {
        search();
        return;
      }
      bar.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      const target = bar.llegada.value ? bar.salida : bar.llegada;
      setTimeout(() => target.focus({ preventScroll: true }), prefersReducedMotion() ? 0 : 500);
    });
  });
}

/* ---------------- Paso 2: datos ---------------- */

const form = $('#bd-form');
const fields = () => $$('input:not([name="website"]), textarea', form).filter((f) => f.id);

function checkRut() {
  const rut = form.rut;
  rut.setCustomValidity(rut.value && !isValidRut(rut.value) ? 'Ingresa un RUT válido, por ejemplo 12.345.678-5.' : '');
}

/** Validación en vivo de un campo: al salir de él y, si ya mostraba un error, al escribir. */
function bindField(field) {
  field.addEventListener('blur', () => {
    if (field === form.rut) checkRut();
    if (field.value || field.hasAttribute('aria-invalid')) showError(field, errorFor(field));
  });
  field.addEventListener(field.type === 'checkbox' ? 'change' : 'input', () => {
    if (field.hasAttribute('aria-invalid') && field !== form.rut) showError(field, errorFor(field));
  });
}

const companionFields = () => $$('[name="acompanante"]', form);

/**
 * Un campo por acompañante (huéspedes 2…N; el titular es el huésped 1).
 * Conserva lo ya escrito si cambia la cantidad de huéspedes.
 */
function renderGuests() {
  const box = $('#bd-guests');
  const previous = companionFields().map((f) => f.value);
  const count = Math.max(0, state.huespedes - 1);
  if (!count) {
    box.replaceChildren();
    return;
  }

  const fieldset = document.createElement('fieldset');
  fieldset.className = 'guest-names';
  const legend = document.createElement('legend');
  legend.textContent = 'Acompañantes';
  const hint = document.createElement('p');
  hint.className = 'guest-names__hint';
  hint.textContent = 'Nombre completo de cada persona que se aloja contigo. Tú eres el huésped 1.';
  fieldset.append(legend, hint);

  for (let i = 0; i < count; i++) {
    const n = i + 2;
    const id = `bd-acompanante-${n}`;
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const label = document.createElement('label');
    label.htmlFor = id;
    label.textContent = `Huésped ${n} · nombre completo `;
    const req = document.createElement('span');
    req.className = 'req';
    req.setAttribute('aria-hidden', 'true');
    req.textContent = '*';
    label.append(req);
    const input = document.createElement('input');
    Object.assign(input, { className: 'input', type: 'text', id, name: 'acompanante', required: true, minLength: 3, maxLength: 120, autocomplete: 'off' });
    input.value = previous[i] ?? '';
    const error = document.createElement('p');
    error.className = 'field__error';
    error.id = `${id}-error`;
    wrap.append(label, input, error);
    fieldset.append(wrap);
    bindField(input);
  }
  box.replaceChildren(fieldset);
}

function initForm() {
  form.rut.addEventListener('input', () => {
    const formatted = formatRut(form.rut.value);
    if (formatted !== form.rut.value) form.rut.value = formatted;
    if (form.rut.hasAttribute('aria-invalid')) {
      checkRut();
      showError(form.rut, errorFor(form.rut));
    }
  });

  fields().forEach(bindField);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.busy) return;
    setStatus('', '');
    checkRut();

    let firstInvalid = null;
    for (const field of fields()) {
      const msg = errorFor(field);
      showError(field, msg);
      if (msg && !firstInvalid) firstInvalid = field;
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }
    await submitBooking();
  });
}

async function submitBooking() {
  const submit = $('button[type="submit"]', form);
  const label = submit.textContent;
  state.busy = true;
  submit.disabled = true;
  submit.textContent = 'Reservando…';

  try {
    const data = await api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        llegada: state.llegada,
        salida: state.salida,
        huespedes: state.huespedes,
        habitaciones: state.seleccion,
        nombre: form.nombre.value,
        acompanantes: companionFields().map((f) => f.value),
        rut: form.rut.value,
        correo: form.correo.value,
        telefono: form.telefono.value,
        comentarios: form.comentarios.value,
        acepta: form.acepta.checked,
        website: form.website.value,
      }),
    });
    renderDone(data);
  } catch (err) {
    handleBookingError(err);
  } finally {
    state.busy = false;
    submit.disabled = false;
    submit.textContent = label;
  }
}

const STEP2_FIELDS = { nombre: 'bd-nombre', rut: 'bd-rut', correo: 'bd-correo', telefono: 'bd-telefono', acepta: 'bd-acepta' };
/** Campo del paso 2 para un error del servidor (acompanante_3 → #bd-acompanante-3). */
const step2Field = (key) =>
  document.getElementById(STEP2_FIELDS[key] ?? (key.startsWith('acompanante_') ? `bd-acompanante-${key.slice(12)}` : ''));

function handleBookingError(err) {
  const data = err.data || {};
  if (data.error === 'SOLD_OUT') {
    state.tipos = data.tipos || state.tipos;
    // Ajusta lo elegido a lo que queda y quita lo que ya no se ofrece
    const tipos = offered();
    for (const [slug, qty] of Object.entries(state.seleccion)) {
      const tipo = tipos.find((t) => t.slug === slug && t.elegible);
      if (tipo) state.seleccion[slug] = Math.min(qty, tipo.disponibles);
      else delete state.seleccion[slug];
    }
    setStep(1);
    renderRooms();
    setStatus('error', `${data.message} Revisa la disponibilidad actualizada.`);
    return;
  }
  if (data.error === 'LIMIT_REACHED') {
    showError(
      form.rut,
      data.restantes > 0
        ? `Con este RUT o correo puedes reservar solo ${data.restantes} habitación más.`
        : `Este RUT o correo ya alcanzó el máximo de ${MAX_ROOMS} habitaciones.`
    );
    form.correo.setAttribute('aria-invalid', 'true');
    setStatus('error', data.message);
    form.rut.focus();
    return;
  }
  if (data.error === 'INVALID' && data.errors) {
    const entries = Object.entries(data.errors);
    const step2 = entries.filter(([k]) => step2Field(k));
    if (step2.length) {
      step2.forEach(([k, msg]) => showError(step2Field(k), msg));
      step2Field(step2[0][0]).focus();
    }
    // Faltan o sobran nombres de acompañantes: aviso en el mismo paso
    if (data.errors.acompanantes) {
      renderGuests();
      setStatus('error', data.errors.acompanantes);
    }
    const other = entries.filter(([k]) => !step2Field(k) && k !== 'acompanantes');
    if (other.length) {
      setStep(1);
      renderRooms();
      setStatus('error', other[0][1]);
    }
    if (!entries.length) setStatus('error', data.message || 'No pudimos procesar la solicitud.');
    return;
  }
  if (err.status === 429) {
    setStatus('error', err.message, { whatsapp: true });
    return;
  }
  setStatus('error', 'No pudimos completar la reserva en este momento. Inténtalo de nuevo o reserva por WhatsApp.', { whatsapp: true });
}

/* ---------------- Paso 3: confirmación ---------------- */

function renderDone(data) {
  $('#bd-code').textContent = data.codigo;
  const rows = [
    ['Llegada', `${formatDate(data.llegada)} · desde las 14:00`],
    ['Salida', `${formatDate(data.salida)} · hasta las 12:00`],
    ['Noches', String(data.noches)],
    ['Habitaciones', data.habitaciones.map((h) => `${h.cantidad} × ${h.nombre}`).join(', ')],
    ['Huéspedes', String(data.huespedes)],
  ];
  if (data.acompanantes?.length) rows.push(['Acompañantes', data.acompanantes.join(', ')]);
  const dl = $('#bd-details');
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const wrap = document.createElement('div');
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = k;
    dd.textContent = v;
    wrap.append(dt, dd);
    dl.append(wrap);
  }
  $('#bd-done-note').textContent =
    `Te enviamos la confirmación a ${data.correo}. El pago se realiza en el hotel. Para cambios o cancelaciones, contáctanos indicando tu código.`;
  setStatus('', '');
  setStep(3);
  dialog.dataset.completed = 'true';
  $('[data-step="3"] [data-close]', dialog).focus();
}

/* ---------------- Inicio ---------------- */

function resetAfterSuccess() {
  if (dialog.dataset.completed !== 'true') return;
  delete dialog.dataset.completed;
  form.reset();
  fields().forEach((f) => showError(f, ''));
  form.correo.removeAttribute('aria-invalid');
  state.seleccion = {};
  state.preselect = null;
}

function initDialog() {
  $$('[data-close]', dialog).forEach((btn) => btn.addEventListener('click', closeDialog));
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) closeDialog(); // clic fuera del contenido
  });
  dialog.addEventListener('cancel', (e) => {
    if (state.busy) e.preventDefault();
  });
  dialog.addEventListener('close', () => {
    document.documentElement.classList.remove('has-dialog');
    resetAfterSuccess();
  });

  $('[data-next]', dialog).addEventListener('click', () => {
    const error = validateRooms();
    $('#bd-rooms-error').textContent = error;
    if (error) return;
    setStatus('', '');
    renderGuests();
    setStep(2);
    form.nombre.focus();
  });
  $('[data-back]', dialog).addEventListener('click', () => {
    setStatus('', '');
    setStep(1);
    renderRooms();
  });
}

if (bar && dialog && form) {
  initBar();
  initBookButtons();
  initDialog();
  initForm();
}
