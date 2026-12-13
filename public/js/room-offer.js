/* ==========================================================================
   Qué tipos de habitación se ofrecen según la cantidad de huéspedes.
   Las habitaciones para 3 o más personas se guardan para grupos de 3 o más:
   a 1 o 2 huéspedes solo se les ofrecen cuando no queda otra donde quepan.
   ========================================================================== */

/** Hasta esta capacidad, una habitación se ofrece a cualquier cantidad de huéspedes. */
const SMALL_ROOM = 2;

/**
 * Tipos visibles para esa cantidad de huéspedes, en el mismo orden. Cada uno lleva
 * `elegible`: si se puede seleccionar.
 * @param {{slug: string, capacidad: number, disponibles: number}[]} tipos
 * @param {number} huespedes
 */
export function offerRooms(tipos, huespedes) {
  const free = (t) => t.disponibles > 0;
  const small = (t) => t.capacidad <= SMALL_ROOM;

  if (huespedes > SMALL_ROOM) return tipos.map((t) => ({ ...t, elegible: free(t) }));

  if (tipos.some((t) => small(t) && free(t) && t.capacidad >= huespedes)) {
    return tipos.filter(small).map((t) => ({ ...t, elegible: free(t) }));
  }

  // No queda ninguna donde quepan: se ofrecen las más grandes y las demás no se pueden elegir.
  return tipos.filter((t) => small(t) || free(t)).map((t) => ({ ...t, elegible: !small(t) }));
}
