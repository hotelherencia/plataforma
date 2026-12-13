/* ==========================================================================
   RUT chileno: normalizar, validar (módulo 11) y formatear.
   Módulo compartido: lo usan el navegador y el servidor.
   ========================================================================== */

/** Quita puntos, guion y espacios; deja la K en mayúscula. "12.345.678-k" → "12345678K" */
export function normalizeRut(value) {
  return String(value ?? '').replace(/[^0-9kK]/g, '').toUpperCase();
}

/** Dígito verificador para el cuerpo numérico del RUT. */
export function computeDv(body) {
  let sum = 0;
  let factor = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const dv = 11 - (sum % 11);
  if (dv === 11) return '0';
  if (dv === 10) return 'K';
  return String(dv);
}

/** true si el RUT tiene formato válido y su dígito verificador coincide. */
export function isValidRut(value) {
  const rut = normalizeRut(value);
  if (!/^\d{7,8}[0-9K]$/.test(rut)) return false;
  const body = rut.slice(0, -1);
  const dv = rut.slice(-1);
  return computeDv(body) === dv;
}

/** "12345678K" → "12.345.678-K". Sirve también para formatear mientras se escribe. */
export function formatRut(value) {
  const rut = normalizeRut(value).replace(/K(?=.)/g, ''); // la K solo puede ir al final
  if (rut.length <= 1) return rut;
  const body = rut.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${body}-${rut.slice(-1)}`;
}
