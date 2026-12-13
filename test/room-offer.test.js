import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offerRooms } from '../public/js/room-offer.js';

const CAPACIDAD = { single: 1, doble: 2, matrimonial: 2, 'matrimonial-plus': 3, triple: 3 };
const LIBRES = { single: 1, doble: 4, matrimonial: 9, 'matrimonial-plus': 2, triple: 1 };

const tipos = (libres = {}, capacidad = {}) =>
  Object.entries({ ...LIBRES, ...libres }).map(([slug, disponibles]) => ({
    slug, disponibles, capacidad: { ...CAPACIDAD, ...capacidad }[slug],
  }));

const visibles = (oferta) => oferta.map((t) => t.slug);
const elegibles = (oferta) => oferta.filter((t) => t.elegible).map((t) => t.slug);

test('1 o 2 huéspedes no ven las habitaciones para 3 si queda otra donde quepan', () => {
  for (const huespedes of [1, 2]) {
    const oferta = offerRooms(tipos(), huespedes);
    assert.deepEqual(visibles(oferta), ['single', 'doble', 'matrimonial']);
    assert.deepEqual(elegibles(oferta), ['single', 'doble', 'matrimonial']);
  }
  // Basta con que quede una; la agotada se ve, pero no se puede elegir
  const oferta = offerRooms(tipos({ doble: 0, matrimonial: 1 }), 2);
  assert.deepEqual(visibles(oferta), ['single', 'doble', 'matrimonial']);
  assert.deepEqual(elegibles(oferta), ['single', 'matrimonial']);
});

test('2 huéspedes: sin dobles ni matrimoniales solo se pueden elegir las de 3', () => {
  const oferta = offerRooms(tipos({ doble: 0, matrimonial: 0 }), 2);
  assert.deepEqual(visibles(oferta), ['single', 'doble', 'matrimonial', 'matrimonial-plus', 'triple']);
  assert.deepEqual(elegibles(oferta), ['matrimonial-plus', 'triple']); // la single libre no alcanza para 2
});

test('de las habitaciones para 3 solo se ofrecen a 1 o 2 huéspedes las que están libres', () => {
  const oferta = offerRooms(tipos({ doble: 0, matrimonial: 0, 'matrimonial-plus': 0 }), 2);
  assert.deepEqual(visibles(oferta), ['single', 'doble', 'matrimonial', 'triple']);
  assert.deepEqual(elegibles(oferta), ['triple']);
});

test('1 huésped: sin single ve doble y matrimonial; las de 3, solo si se agotan todas', () => {
  assert.deepEqual(elegibles(offerRooms(tipos({ single: 0 }), 1)), ['doble', 'matrimonial']);
  assert.deepEqual(
    elegibles(offerRooms(tipos({ single: 0, doble: 0, matrimonial: 0 }), 1)),
    ['matrimonial-plus', 'triple']
  );
});

test('sin ninguna habitación donde quepan, nada se puede elegir', () => {
  const oferta = offerRooms(tipos({ doble: 0, matrimonial: 0, 'matrimonial-plus': 0, triple: 0 }), 2);
  assert.deepEqual(visibles(oferta), ['single', 'doble', 'matrimonial']);
  assert.deepEqual(elegibles(oferta), []);
  assert.deepEqual(offerRooms([], 2), []);
});

test('3 o más huéspedes ven todos los tipos', () => {
  for (const huespedes of [3, 4, 6]) {
    const oferta = offerRooms(tipos({ triple: 0 }), huespedes);
    assert.deepEqual(visibles(oferta), ['single', 'doble', 'matrimonial', 'matrimonial-plus', 'triple']);
    assert.deepEqual(elegibles(oferta), ['single', 'doble', 'matrimonial', 'matrimonial-plus']);
  }
});

test('la regla usa la capacidad ajustada en el panel, no el nombre del tipo', () => {
  assert.deepEqual(
    visibles(offerRooms(tipos({}, { doble: 3, 'matrimonial-plus': 2 }), 2)),
    ['single', 'matrimonial', 'matrimonial-plus']
  );
});
