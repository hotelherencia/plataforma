// Plano de las piezas para la pestaña Ocupación y Disponibilidad del panel.
// Cada piso es una lista de filas; cada fila, [pieza de la izquierda, pieza de la
// derecha], con el pasillo al medio. Un lado sin pieza se escribe null y queda
// como un espacio vacío. Los números deben coincidir con los de Habitaciones.
// Para cambiar un plano o agregar un piso, edita FLOORS.
export const FLOORS = Object.freeze([
  Object.freeze({
    name: 'Primer piso',
    // Según el dibujo de recepción: impares a la izquierda, pares a la derecha.
    rows: [
      ['1', '2'],
      ['3', '4'],
      ['5', '6'],
      ['7', '8'],
    ],
  }),
  Object.freeze({
    name: 'Segundo piso',
    // Igual que el primero: impares a la izquierda, pares a la derecha; la 17 va
    // sola a la izquierda en la última fila.
    rows: [
      ['9', '10'],
      ['11', '12'],
      ['13', '14'],
      ['15', '16'],
      ['17', null],
    ],
  }),
]);
