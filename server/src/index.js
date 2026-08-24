/**
 * Express entry point.
 *
 * Secure Digital Document Transfer Using Digital Signature and
 * Packet-Based Transmission - backend.
 */

import express from 'express';
import cors from 'cors';
import compression from 'compression';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { healthcheck } from './db.js';
import authRoutes from './routes/auth.js';
import documentRoutes from './routes/documents.js';
import reportRoutes from './routes/reports.js';
import adminRoutes from './routes/admin.js';
import devRoutes from './routes/dev.js';

const app = express();

// In development the client is a Vite dev server on another port, so it needs
// CORS. In production Express serves the built client itself and every fetch
// is same-origin, which makes CORS unnecessary - and leaving it off means one
// less thing to misconfigure when the public hostname changes.
if (!config.serveClient) {
  app.use(cors({ origin: config.clientOrigin, credentials: true }));
}

// The transmission canvas polls /stream every 500 ms and the response carries
// a row per packet - a few hundred KB for a large document. On localhost that
// cost is invisible; across the internet it is the difference between a smooth
// animation and a stuttering one. gzip takes it down by roughly 90%.
app.use(compression());

app.use(express.json({ limit: '2mb' }));

app.get('/api/health', async (req, res) => {
  const db = await healthcheck().catch(() => false);
  res.json({ ok: true, database: db ? 'connected' : 'unreachable' });
});

app.use('/api/auth', authRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/dev', devRoutes);

// An unknown /api path is always an error, never the React app.
app.use('/api', (req, res) => res.status(404).json({ error: `No route for ${req.method} ${req.path}` }));

/* ------------------------------------------------------------------ *
 * Serving the built client (production only)
 * ------------------------------------------------------------------ *
 *
 * The client calls `/api/...` with no host, relying on the Vite dev proxy
 * locally. On a server there is no Vite, so Express serves client/dist from
 * the same origin and those relative paths keep working unchanged - no build
 * -time API URL, no CORS, no mixed content over HTTPS.
 */
if (config.serveClient) {
  if (!fs.existsSync(path.join(config.clientDist, 'index.html'))) {
    console.error(`\n  client/dist not found at ${config.clientDist}`);
    console.error('  Run "npm run build" in the client folder first.\n');
    process.exit(1);
  }

  app.use(express.static(config.clientDist, { maxAge: '1h', index: false }));

  // React Router owns every remaining path, so unknown URLs return the shell
  // rather than a 404. index.html itself must not be cached, or a redeploy
  // leaves browsers pointing at hashed asset files that no longer exist.
  app.get('*', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(config.clientDist, 'index.html'));
  });
} else {
  app.use((req, res) => res.status(404).json({ error: `No route for ${req.method} ${req.path}` }));
}

// eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `File is larger than the ${(config.maxUploadBytes / 1048576).toFixed(0)} MB limit`
        : err.message;
    return res.status(400).json({ error: message });
  }

  if (err?.code === 'ECONNREFUSED' || err?.code === 'ER_ACCESS_DENIED_ERROR') {
    console.error('Database error:', err.message);
    return res.status(503).json({ error: 'Database unavailable - check MySQL and server/.env' });
  }

  console.error(err);
  return res.status(500).json({ error: err.message ?? 'Unexpected server error' });
});

// Bind on all interfaces so nginx (and, on a server, the outside world) can
// reach it. Locally this still answers on http://localhost:PORT exactly as before.
app.listen(config.port, config.host, () => {
  console.log(`\n  Secure Document Transfer - API on http://localhost:${config.port}`);
  console.log(
    config.serveClient
      ? `  Serving the built client from ${config.clientDist}`
      : `  Client origin allowed: ${config.clientOrigin}`,
  );
  console.log(`  Packet sizes: ${config.packetSizes.join(', ')} bytes`);
  console.log(`  Fragment limit: ${(config.maxFragmentBytes / 1048576).toFixed(1)} MB`);
  console.log(`  Retransmit rounds: ${config.maxRetransmitRounds}\n`);
});
