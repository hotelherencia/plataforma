// Aplicación Express: sitio estático + API de reservas + panel de recepción.
import express from 'express';
import { fileURLToPath } from 'node:url';
import apiRouter from './routes/api.js';
import adminRouter from './routes/admin.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);

  // Cabeceras de seguridad básicas
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    next();
  });

  app.use('/api', apiRouter);
  app.use('/admin', adminRouter);

  app.use(
    express.static(publicDir, {
      extensions: ['html'],
      setHeaders(res, path) {
        // El HTML siempre fresco; el resto (css, js, imágenes) con caché corta.
        res.set('Cache-Control', path.endsWith('.html') ? 'no-cache' : 'public, max-age=3600');
      },
    })
  );

  app.use((req, res) => res.status(404).type('text').send('Página no encontrada.'));

  app.use((err, req, res, _next) => {
    console.error('[app]', err);
    res.status(500).type('text').send('Ocurrió un error en el servidor.');
  });

  return app;
}
