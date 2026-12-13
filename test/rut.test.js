import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDv, formatRut, isValidRut, normalizeRut } from '../public/js/rut.js';

test('valida RUT reales con y sin formato', () => {
  assert.equal(isValidRut('76.707.504-9'), true); // Herencia SpA
  assert.equal(isValidRut('76707504-9'), true);
  assert.equal(isValidRut('767075049'), true);
  assert.equal(isValidRut('12.345.678-5'), true);
  assert.equal(isValidRut('6.000.000-k'), true); // dígito verificador K, en minúscula
});

test('rechaza dígito verificador incorrecto y formatos inválidos', () => {
  assert.equal(isValidRut('76.707.504-8'), false);
  assert.equal(isValidRut('12.345.678-K'), false);
  assert.equal(isValidRut(''), false);
  assert.equal(isValidRut('123'), false);
  assert.equal(isValidRut('abc'), false);
  assert.equal(isValidRut(null), false);
});

test('normaliza y formatea', () => {
  assert.equal(normalizeRut(' 12.345.678-k '), '12345678K');
  assert.equal(formatRut('123456785'), '12.345.678-5');
  assert.equal(formatRut('6000000k'), '6.000.000-K');
  assert.equal(formatRut('1'), '1');
  assert.equal(formatRut('12'), '1-2');
});

test('calcula el dígito verificador (0, K y números)', () => {
  assert.equal(computeDv('6000000'), 'K');
  assert.equal(computeDv('76707504'), '9');
  // Recorre muchos cuerpos: el RUT formado con su DV siempre es válido
  for (let n = 1_000_000; n < 1_000_400; n++) {
    assert.equal(isValidRut(`${n}${computeDv(String(n))}`), true);
  }
});
