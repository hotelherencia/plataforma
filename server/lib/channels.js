// Canales de venta de las reservas por otros canales (tabla blocks).
// Si cambia esta lista, actualiza también blocks_channel_check en schema.sql.
export const CHANNELS = Object.freeze({
  booking: 'Booking.com',
  airbnb: 'Airbnb',
  telefono: 'Teléfono',
  fisico: 'Físico',
  otro: 'Otro',
});
