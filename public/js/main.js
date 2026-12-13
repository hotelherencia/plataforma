/* ==========================================================================
 Hotel Herencia — interacciones generales
 (la reserva en línea está en booking.js)
 ========================================================================== */
import { $, $$, errorFor, showError, linkDateInputs, waLink, generalMessage, MESSAGES, prefersReducedMotion } from './utils.js';

/* ------------------------------------------------------------------
   Header: sombra al hacer scroll, menú móvil y enlace activo
   ------------------------------------------------------------------ */
function initHeader() {
  const header = $('.site-header');
  const nav = $('#site-nav');
  const toggle = $('.nav-toggle');
  if (!header) return;

  const onScroll = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  if (toggle && nav) {
    const setOpen = (open) => {
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú');
      nav.classList.toggle('is-open', open);
    };
    toggle.addEventListener('click', () => {
      setOpen(toggle.getAttribute('aria-expanded') !== 'true');
    });
    nav.addEventListener('click', (e) => {
      if (e.target.closest('a')) setOpen(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && nav.classList.contains('is-open')) {
        setOpen(false);
        toggle.focus();
      }
    });
    document.addEventListener('click', (e) => {
      if (nav.classList.contains('is-open') && !header.contains(e.target)) setOpen(false);
    });
    window.matchMedia('(min-width: 1081px)').addEventListener('change', (e) => {
      if (e.matches) setOpen(false);
    });
  }

  // Enlace activo según la sección visible
  const links = $$('.site-nav a[href^="#"]');
  const sections = links
    .map((a) => document.getElementById(a.getAttribute('href').slice(1)))
    .filter(Boolean);
  if (!('IntersectionObserver' in window) || !sections.length) return;

  const setActive = (id) => {
    links.forEach((a) => {
      const active = a.getAttribute('href') === `#${id}`;
      a.classList.toggle('is-active', active);
      if (active) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
  };
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) setActive(entry.target.id);
      });
    },
    { rootMargin: '-45% 0px -50% 0px' }
  );
  sections.forEach((s) => observer.observe(s));
}

/* ------------------------------------------------------------------
   Enlaces de WhatsApp con un mensaje inicial
   ------------------------------------------------------------------ */
function initWhatsAppLinks() {
  $$('[data-wa]').forEach((el) => {
    el.href = waLink(generalMessage());
  });
}

/* ------------------------------------------------------------------
   Carruseles de habitaciones
   ------------------------------------------------------------------ */
function initCarousels() {
  $$('[data-carousel]').forEach((carousel) => {
    const track = $('.carousel__track', carousel);
    const slides = $$('.carousel__slide', carousel);
    const label = $('.carousel__label', carousel);
    const dotsWrap = $('.carousel__dots', carousel);
    const prev = $('[data-prev]', carousel);
    const next = $('[data-next]', carousel);
    if (!track || slides.length === 0) return;

    // Con una sola foto no hay nada que recorrer: se ocultan flechas y puntos.
    if (slides.length < 2) {
      carousel.classList.add('is-single');
      carousel.removeAttribute('tabindex');
      if (label) label.textContent = slides[0].dataset.label || '';
      return;
    }

    let index = 0;

    const dots = slides.map((slide, i) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'carousel__dot';
      dot.setAttribute('aria-label', `Ver foto ${i + 1} de ${slides.length}: ${slide.dataset.label || ''}`.trim());
      dot.addEventListener('click', () => goTo(i));
      dotsWrap && dotsWrap.appendChild(dot);
      return dot;
    });

    function goTo(i) {
      index = (i + slides.length) % slides.length;
      track.style.transform = `translateX(${-index * 100}%)`;
      slides.forEach((s, n) => s.setAttribute('aria-hidden', String(n !== index)));
      dots.forEach((d, n) => d.setAttribute('aria-current', String(n === index)));
      if (label) label.textContent = slides[index].dataset.label || '';
    }

    prev && prev.addEventListener('click', () => goTo(index - 1));
    next && next.addEventListener('click', () => goTo(index + 1));

    carousel.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(index - 1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); goTo(index + 1); }
    });

    // Deslizar con el dedo o el mouse
    const viewport = $('.carousel__viewport', carousel);
    let startX = 0;
    let deltaX = 0;
    let dragging = false;

    viewport.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      deltaX = 0;
      carousel.classList.add('is-dragging');
      viewport.setPointerCapture(e.pointerId);
    });
    viewport.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      deltaX = e.clientX - startX;
      const pct = (deltaX / viewport.offsetWidth) * 100;
      track.style.transform = `translateX(calc(${-index * 100}% + ${pct}%))`;
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      carousel.classList.remove('is-dragging');
      const threshold = viewport.offsetWidth * 0.15;
      if (deltaX > threshold) goTo(index - 1);
      else if (deltaX < -threshold) goTo(index + 1);
      else goTo(index);
    };
    viewport.addEventListener('pointerup', endDrag);
    viewport.addEventListener('pointercancel', endDrag);

    goTo(0);
  });
}

/* ------------------------------------------------------------------
   Formulario de consultas (solo maquetado: valida y simula el envío)
   ------------------------------------------------------------------ */
/**
 * Punto único para conectar el envío real (Formspree, Web3Forms, backend…).
 * Por ahora solo simula una respuesta exitosa.
 */
function submitInquiry(data) {
  // TODO: reemplazar por un fetch() al servicio elegido. Ejemplo:
  // return fetch('https://formspree.io/f/XXXX', { method: 'POST', headers: { Accept: 'application/json' }, body: JSON.stringify(data) });
  console.info('[Hotel Herencia] Consulta lista para enviar (sin conexión configurada):', data);
  return new Promise((resolve) => setTimeout(resolve, 500));
}

function initInquiryForm() {
  const form = $('#inquiry-form');
  if (!form) return;
  const success = $('#inquiry-success');
  const submitBtn = $('button[type="submit"]', form);
  const fields = $$('input, textarea', form).filter((f) => f.id);

  linkDateInputs(form.llegada, form.salida);

  const checkDates = () => {
    form.salida.setCustomValidity('');
    if (form.llegada.value && form.salida.value && form.salida.value <= form.llegada.value) {
      form.salida.setCustomValidity(MESSAGES.dateOrder);
    }
  };

  // Valida al salir del campo y corrige en vivo cuando ya tiene error
  fields.forEach((field) => {
    field.addEventListener('blur', () => {
      if (field === form.salida || field === form.llegada) checkDates();
      if (field.value || field.hasAttribute('aria-invalid')) showError(field, errorFor(field));
    });
    field.addEventListener('input', () => {
      if (field.hasAttribute('aria-invalid')) {
        if (field === form.salida || field === form.llegada) checkDates();
        showError(field, errorFor(field));
      }
    });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    success.hidden = true;
    checkDates();

    let firstInvalid = null;
    fields.forEach((field) => {
      const msg = errorFor(field);
      showError(field, msg);
      if (msg && !firstInvalid) firstInvalid = field;
    });
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    const data = Object.fromEntries(new FormData(form).entries());
    submitBtn.disabled = true;
    const label = submitBtn.textContent;
    submitBtn.textContent = 'Enviando…';

    try {
      await submitInquiry(data);
      const name = (data.nombre || '').trim().split(/\s+/)[0];
      success.innerHTML = '';
      const msg = document.createElement('p');
      msg.textContent = `¡Gracias${name ? `, ${name}` : ''}! Recibimos tu consulta. Recepción te responderá a la brevedad por correo o teléfono.`;
      success.appendChild(msg);
      success.hidden = false;
      success.focus();
      form.reset();
      fields.forEach((f) => showError(f, ''));
    } catch (err) {
      console.error(err);
      success.hidden = false;
      success.textContent = 'No pudimos enviar tu consulta. Inténtalo de nuevo o escríbenos por WhatsApp.';
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = label;
    }
  });
}

/* ------------------------------------------------------------------
   Varios
   ------------------------------------------------------------------ */
/** Enlaces que además deben enfocar un campo (ej. "barra rápida de fechas"). */
function initFocusLinks() {
  $$('[data-focus]').forEach((link) => {
    link.addEventListener('click', () => {
      const target = document.getElementById(link.dataset.focus);
      if (target) setTimeout(() => target.focus({ preventScroll: true }), prefersReducedMotion() ? 0 : 600);
    });
  });
}

/** Muestra un respaldo con el nombre del archivo si una foto aún no existe. */
function initImageFallbacks() {
  $$('.media img').forEach((img) => {
    const mark = () => img.closest('.media')?.classList.add('is-missing');
    const unmark = () => img.closest('.media')?.classList.remove('is-missing');
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) mark();
    img.addEventListener('error', mark);
    img.addEventListener('load', unmark);
  });
}

function initYear() {
  $$('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
}

/* ------------------------------------------------------------------ */
initImageFallbacks();
initHeader();
initWhatsAppLinks();
initCarousels();
initInquiryForm();
initFocusLinks();
initYear();
