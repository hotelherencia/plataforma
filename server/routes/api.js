// API pública de reservas.
import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { BookingError, createBooking, getAvailability } from '../lib/bookings.js';
import { sendBookingEmails } from '../lib/mailer.js';

const router = Router();
router.use(express.json({ limit: '10kb' }));

const STATUS = { INVALID: 422, SOLD_OUT: 409, LIMIT_REACHED: 409, NOT_FOUND: 404 };

const tooMany = (message) => ({ error: 'TOO_MANY_REQUESTS', message });

const availabilityLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: tooMany('Demasiadas consultas seguidas. Espera un momento e inténtalo de nuevo.'),
});

const bookingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.RATE_LIMIT_BOOKINGS || 5),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: tooMany('Demasiados intentos de reserva. Espera unos minutos o escríbenos por WhatsApp.'),
});

router.get('/availability', availabilityLimiter, async (req, res, next) => {
  try {
    const { llegada, salida } = req.query;
    res.set('Cache-Control', 'no-store');
    res.json(await getAvailability(String(llegada ?? ''), String(salida ?? '')));
  } catch (err) {
    next(err);
  }
});

router.post('/bookings', bookingLimiter, async (req, res, next) => {
  try {
    const booking = await createBooking(req.body);
    // Los correos se envían después de guardar; si fallan, la reserva sigue válida.
    sendBookingEmails(booking);
    res.status(201).json({
      codigo: booking.code,
      llegada: booking.check_in,
      salida: booking.check_out,
      noches: booking.nights,
      huespedes: booking.guests,
      acompanantes: booking.companions,
      habitaciones: booking.items,
      correo: booking.email,
    });
  } catch (err) {
    next(err);
  }
});

// Errores de la API en JSON
router.use((err, req, res, _next) => {
  if (err instanceof BookingError) {
    const body = { error: err.code, message: err.message };
    if (err.details.errors) body.errors = err.details.errors;
    if (err.details.tipos) body.tipos = err.details.tipos;
    if (err.details.restantes !== undefined) body.restantes = err.details.restantes;
    return res.status(STATUS[err.code] ?? 400).json(body);
  }
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(400).json({ error: 'BAD_REQUEST', message: 'Solicitud inválida.' });
  }
  console.error('[api]', err);
  res.status(500).json({ error: 'SERVER_ERROR', message: 'Ocurrió un error. Inténtalo de nuevo en unos minutos.' });
});

router.use((req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'Ruta no encontrada.' }));

export default router;
