/**
 * Central configuration, read once from .env.
 * Local-only project: these values are defaults for a single dev machine.
 */

import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(here, '..');

const int = (v, fallback) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
};

const bool = (v, fallback) => {
  if (v === undefined || v === '') return fallback;
  return v === 'true' || v === '1';
};

export const config = {
  port: int(process.env.PORT, 4000),
  host: process.env.HOST ?? '0.0.0.0',
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',

  // On a server the API also serves client/dist, so the UI and the API share
  // one origin and the client's relative /api paths need no configuration.
  // Locally this stays off and Vite proxies /api instead.
  serveClient: bool(process.env.SERVE_CLIENT, false),
  clientDist: process.env.CLIENT_DIST
    ? path.resolve(process.env.CLIENT_DIST)
    : path.resolve(SERVER_ROOT, '..', 'client', 'dist'),

  db: {
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: int(process.env.DB_PORT, 3306),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'secure_doc_transfer',
  },

  jwt: {
    secret: process.env.JWT_SECRET ?? 'local-demo-jwt-secret',
    expiresIn: process.env.JWT_EXPIRES_IN ?? '8h',
  },

  uploadDir: path.join(SERVER_ROOT, 'uploads'),
  maxUploadBytes: int(process.env.MAX_UPLOAD_BYTES, 50 * 1024 * 1024),
  maxFragmentBytes: int(process.env.MAX_FRAGMENT_BYTES, 2 * 1024 * 1024),

  packetSizes: (process.env.PACKET_SIZES ?? '512,1024,4096,8192')
    .split(',')
    .map((s) => int(s.trim(), 1024)),
  defaultPacketSize: int(process.env.DEFAULT_PACKET_SIZE, 1024),

  maxRetransmitRounds: int(process.env.MAX_RETRANSMIT_ROUNDS, 5),
};
