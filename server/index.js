import { createApp } from './app.js';
import { closePool } from './db.js';

const port = Number(process.env.PORT || 3000);

if (!process.env.DATABASE_URL) {
  console.error('Falta DATABASE_URL. Copia .env.example como .env y complétalo.');
  process.exit(1);
}
if (!process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET) {
  console.warn('Aviso: sin ADMIN_PASSWORD y SESSION_SECRET el panel /admin queda deshabilitado.');
}
if (process.env.ADMIN_PASSWORD && !process.env.RECEPCION_PASSWORD) {
  console.warn('Aviso: sin RECEPCION_PASSWORD solo entra el Administrador al panel.');
} else if (process.env.ADMIN_PASSWORD && process.env.RECEPCION_PASSWORD === process.env.ADMIN_PASSWORD) {
  console.warn('Aviso: RECEPCION_PASSWORD es igual a ADMIN_PASSWORD, así que esa clave entra como Administrador. Usa una distinta.');
}
if (!process.env.SMTP_HOST) {
  console.warn('Aviso: sin SMTP_HOST los correos de reserva se muestran en consola y no se envían.');
}

const server = createApp().listen(port, () => {
  console.log(`Hotel Herencia en http://localhost:${port}  ·  panel: http://localhost:${port}/admin`);
});

// Al cerrar se terminan las solicitudes en curso y se cortan las demás conexiones: el
// navegador deja algunas abiertas sin usar, y server.close() las esperaría para siempre.
const MAX_WAIT_MS = 10_000;
let activeRequests = 0;
let closing = false;
server.on('request', (req, res) => {
  activeRequests++;
  res.once('close', () => {
    activeRequests--;
    if (closing && activeRequests === 0) server.closeAllConnections();
  });
});

const shutdown = () => {
  if (closing) return;
  closing = true;
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
  if (activeRequests === 0) server.closeAllConnections();
  else setTimeout(() => server.closeAllConnections(), MAX_WAIT_MS).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
