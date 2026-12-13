// ==========================================================================
// Correos de reserva. Sin SMTP_HOST, se muestran en la consola (desarrollo).
// ==========================================================================
import nodemailer from 'nodemailer';
import { formatRut } from '../../public/js/rut.js';
import { formatDate } from './dates.js';

let transport = null;

function getTransport() {
  if (transport) return transport;
  if (process.env.SMTP_HOST) {
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  } else {
    transport = nodemailer.createTransport({ jsonTransport: true });
  }
  return transport;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const roomsText = (items) => items.map((i) => `${i.cantidad} × ${i.nombre}`).join(', ');
const companionsText = (b) => (b.companions ?? []).join(', ');

const HOTEL = {
  name: 'Hotel Herencia',
  address: 'Calle Diego de Almagro 751, Chillán, Región de Ñuble',
  phone: '+56 9 5649 1501',
};

function guestEmail(b) {
  const lines = [
    `Hola ${b.full_name}:`,
    '',
    `Tu reserva en ${HOTEL.name} está confirmada.`,
    '',
    `Código de reserva: ${b.code}`,
    `Llegada: ${formatDate(b.check_in)} (desde las 14:00)`,
    `Salida: ${formatDate(b.check_out)} (hasta las 12:00)`,
    `Noches: ${b.nights}`,
    `Habitaciones: ${roomsText(b.items)}`,
    `Huéspedes: ${b.guests}`,
    ...(companionsText(b) ? [`Acompañantes: ${companionsText(b)}`] : []),
    '',
    'El pago se realiza en el hotel. Incluye desayuno buffet.',
    '',
    `Dirección: ${HOTEL.address}`,
    `Para cambios o cancelaciones escríbenos o llámanos al ${HOTEL.phone} indicando tu código.`,
    '',
    HOTEL.name,
  ];
  const text = lines.join('\n');
  const html = `<div style="font-family:Arial,sans-serif;color:#1F201C;line-height:1.55;max-width:560px">
    <h2 style="font-family:Georgia,serif;color:#173326;margin:0 0 12px">Reserva confirmada</h2>
    <p>Hola ${esc(b.full_name)}, tu reserva en ${HOTEL.name} está confirmada.</p>
    <table style="border-collapse:collapse;margin:16px 0">
      ${[
        ['Código', `<strong>${esc(b.code)}</strong>`],
        ['Llegada', `${formatDate(b.check_in)} · desde las 14:00`],
        ['Salida', `${formatDate(b.check_out)} · hasta las 12:00`],
        ['Noches', b.nights],
        ['Habitaciones', esc(roomsText(b.items))],
        ['Huéspedes', b.guests],
        ...(companionsText(b) ? [['Acompañantes', esc(companionsText(b))]] : []),
      ].map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#54564E">${k}</td><td style="padding:4px 0">${v}</td></tr>`).join('')}
    </table>
    <p>El pago se realiza en el hotel. Incluye desayuno buffet.</p>
    <p style="color:#54564E">${HOTEL.address}<br>Cambios o cancelaciones: ${HOTEL.phone} (teléfono y WhatsApp), indicando tu código.</p>
  </div>`;
  return { subject: `Reserva confirmada ${b.code} · ${HOTEL.name}`, text, html };
}

function receptionEmail(b) {
  const text = [
    `Nueva reserva ${b.code}`,
    '',
    `Huésped: ${b.full_name}`,
    `RUT: ${formatRut(b.rut)}`,
    `Correo: ${b.email}`,
    `Teléfono: ${b.phone}`,
    '',
    `Llegada: ${formatDate(b.check_in)}`,
    `Salida: ${formatDate(b.check_out)} (${b.nights} noche${b.nights === 1 ? '' : 's'})`,
    `Habitaciones: ${roomsText(b.items)}`,
    `Huéspedes: ${b.guests}`,
    ...(companionsText(b) ? [`Acompañantes: ${companionsText(b)}`] : []),
    b.notes ? `\nComentarios:\n${b.notes}` : '',
  ].join('\n');
  return { subject: `Nueva reserva ${b.code} · ${formatDate(b.check_in)}`, text };
}

/** Envía la confirmación al huésped y el aviso a recepción. Nunca lanza errores. */
export async function sendBookingEmails(booking) {
  const from = process.env.MAIL_FROM || `${HOTEL.name} <no-reply@localhost>`;
  const messages = [{ to: booking.email, ...guestEmail(booking) }];
  if (process.env.HOTEL_EMAIL) messages.push({ to: process.env.HOTEL_EMAIL, replyTo: booking.email, ...receptionEmail(booking) });

  for (const msg of messages) {
    try {
      const info = await getTransport().sendMail({ from, ...msg });
      if (!process.env.SMTP_HOST) {
        console.info(`[correo] (sin SMTP, no enviado) Para: ${msg.to} · ${msg.subject}`);
      } else {
        console.info(`[correo] Enviado a ${msg.to}: ${info.messageId}`);
      }
    } catch (err) {
      console.error(`[correo] No se pudo enviar a ${msg.to}:`, err.message);
    }
  }
}
