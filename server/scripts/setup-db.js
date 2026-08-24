/**
 * scripts/setup-db.js
 *
 * Creates the database and tables, then seeds demo users.
 *
 *     npm run db:setup
 *
 * Seeded accounts (all with password "arun123"):
 *   arun@demo.local   - admin, and the account to demo from
 *   bob@demo.local    - receiver, the counterparty to send to
 *   ram@demo.local  - a second sender
 *
 * Each seeded user gets a real RSA-2048 key pair, with the private key sealed
 * under their password exactly as registration does.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import { config, SERVER_ROOT } from '../src/config.js';
import { generateKeyPair, sealPrivateKey, publicKeyFingerprint } from '../src/core/crypto.js';
import { generateReceiveCode, formatReceiveCode } from '../src/core/receivecode.js';

const DEMO_PASSWORD = 'arun123';

const DEMO_USERS = [
  { name: 'Arun', email: 'arun@demo.local', role: 'admin' },
  { name: 'Bob Receiver', email: 'bob@demo.local', role: 'user' },
  { name: 'Ram', email: 'ram@demo.local', role: 'user' },
];

async function main() {
  console.log('Connecting to MySQL at %s:%d ...', config.db.host, config.db.port);

  // Connect without a database so the schema file can create it.
  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    multipleStatements: true,
  });

  const schemaPath = path.join(SERVER_ROOT, 'db', 'schema.sql');
  const schema = await fs.readFile(schemaPath, 'utf8');

  console.log('Applying schema (this drops and recreates all four tables) ...');
  await conn.query(schema);
  await conn.changeUser({ database: config.db.database });
  console.log('  tables created: users, documents, packets, transmission_logs');

  console.log('Seeding demo users (generating RSA-2048 key pairs) ...');
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);

  for (const user of DEMO_USERS) {
    const { publicKey, privateKey } = generateKeyPair();
    const sealed = sealPrivateKey(privateKey, DEMO_PASSWORD);
    const fingerprint = publicKeyFingerprint(publicKey);

    // Seeded so a fresh database can receive immediately. Logging in rotates
    // it, so the code shown here is only valid until that user's first login.
    const receiveCode = generateReceiveCode();

    await conn.execute(
      `INSERT INTO users (name, email, password_hash, role, public_key, private_key_encrypted,
                          key_fingerprint, receive_code, receive_code_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [user.name, user.email, passwordHash, user.role, publicKey, sealed, fingerprint, receiveCode],
    );
    console.log(
      '  %s  %s  code %s  key %s',
      user.email.padEnd(18), user.role.padEnd(6), formatReceiveCode(receiveCode), fingerprint,
    );
  }

  await fs.mkdir(config.uploadDir, { recursive: true });
  console.log('Upload directory ready: %s', config.uploadDir);

  await conn.end();

  console.log('\nDone. Log in with any seeded email and the password: %s\n', DEMO_PASSWORD);
}

main().catch((err) => {
  console.error('\nSetup failed:', err.message);
  if (err.code === 'ER_ACCESS_DENIED_ERROR') {
    console.error('Check DB_USER / DB_PASSWORD in server/.env');
  } else if (err.code === 'ECONNREFUSED') {
    console.error('MySQL does not appear to be running on %s:%d', config.db.host, config.db.port);
  }
  process.exit(1);
});
