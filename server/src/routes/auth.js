/**
 * Module 1 (Registration) and Module 2 (Login) from doc.txt.
 *
 * Registration does three things at once:
 *   - hashes the password with bcrypt
 *   - generates an RSA-2048 key pair
 *   - seals the private key with AES-256-GCM under the user's password
 */

import express from 'express';
import bcrypt from 'bcryptjs';
import { query, queryOne, execute } from '../db.js';
import { generateKeyPair, sealPrivateKey, publicKeyFingerprint } from '../core/crypto.js';
import { generateReceiveCode, formatReceiveCode } from '../core/receivecode.js';
import { signToken, requireAuth } from '../middleware/auth.js';
import { rememberPassword, forgetPassword } from '../keyvault.js';

const router = express.Router();

/**
 * Assign a fresh receive code to a user.
 *
 * The column is UNIQUE, so a collision is a duplicate-key error rather than
 * a silent overwrite. Retrying a few times is far simpler than locking, and
 * with 31^8 possibilities a second attempt is already vanishingly unlikely.
 */
async function rotateReceiveCode(userId) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateReceiveCode();
    try {
      await execute(
        'UPDATE users SET receive_code = ?, receive_code_at = CURRENT_TIMESTAMP WHERE id = ?',
        [code, userId],
      );
      return code;
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
    }
  }
  throw new Error('Could not allocate a receive code');
}

router.post('/register', async (req, res, next) => {
  try {
    const { name, email, password } = req.body ?? {};

    if (!name?.trim() || !email?.trim() || !password) {
      return res.status(400).json({ error: 'Name, email and password are all required' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const existing = await queryOne('SELECT id FROM users WHERE email = ?', [email.trim().toLowerCase()]);
    if (existing) return res.status(409).json({ error: 'That email is already registered' });

    const passwordHash = await bcrypt.hash(password, 10);

    // The visible part of Module 1: a real RSA-2048 key pair per user.
    const { publicKey, privateKey } = generateKeyPair();
    const sealed = sealPrivateKey(privateKey, password);
    const fingerprint = publicKeyFingerprint(publicKey);

    const result = await execute(
      `INSERT INTO users (name, email, password_hash, role, public_key, private_key_encrypted, key_fingerprint)
       VALUES (?, ?, ?, 'user', ?, ?, ?)`,
      [name.trim(), email.trim().toLowerCase(), passwordHash, publicKey, sealed, fingerprint],
    );

    const user = { id: result.insertId, name: name.trim(), email: email.trim().toLowerCase(), role: 'user' };
    rememberPassword(user.id, password);

    const receiveCode = await rotateReceiveCode(user.id);

    return res.status(201).json({
      token: signToken(user),
      user: { ...user, keyFingerprint: fingerprint, receiveCode: formatReceiveCode(receiveCode) },
      keyGeneration: {
        algorithm: 'RSA',
        modulusBits: 2048,
        fingerprint,
        publicKeyPreview: publicKey.split('\n').slice(0, 3).join('\n') + '\n...',
        privateKeyProtection: 'AES-256-GCM, key derived from your password with scrypt',
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body ?? {};
    if (!email?.trim() || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const user = await queryOne(
      'SELECT id, name, email, password_hash, role, key_fingerprint FROM users WHERE email = ?',
      [email.trim().toLowerCase()],
    );

    // Same message either way, so the response does not reveal which emails exist.
    const ok = user && (await bcrypt.compare(password, user.password_hash));
    if (!ok) return res.status(401).json({ error: 'Incorrect email or password' });

    // Needed later to unseal the private key when this user signs a document.
    rememberPassword(user.id, password);

    // A new session means a new receive code. Anything read out before this
    // login stops resolving, which is the point of the mechanism.
    const receiveCode = await rotateReceiveCode(user.id);

    return res.json({
      token: signToken(user),
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        keyFingerprint: user.key_fingerprint,
        receiveCode: formatReceiveCode(receiveCode),
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/logout', requireAuth, (req, res) => {
  forgetPassword(req.user.id);
  res.json({ ok: true });
});

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await queryOne(
      'SELECT id, name, email, role, key_fingerprint, public_key, created_at FROM users WHERE id = ?',
      [req.user.id],
    );
    if (!user) return res.status(404).json({ error: 'User not found' });

    return res.json({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      keyFingerprint: user.key_fingerprint,
      publicKey: user.public_key,
      createdAt: user.created_at,
    });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 * Receive codes
 * ------------------------------------------------------------------ */

/** My current receive code — the one I read out to whoever is sending to me. */
router.get('/receive-code', requireAuth, async (req, res, next) => {
  try {
    const row = await queryOne(
      'SELECT receive_code, receive_code_at FROM users WHERE id = ?',
      [req.user.id],
    );
    if (!row) return res.status(404).json({ error: 'User not found' });

    // A user seeded or migrated without one still needs a code to receive.
    const code = row.receive_code ?? (await rotateReceiveCode(req.user.id));

    return res.json({
      receiveCode: formatReceiveCode(code),
      issuedAt: row.receive_code ? row.receive_code_at : new Date(),
    });
  } catch (err) {
    return next(err);
  }
});

/** Throw the current code away and issue a new one. */
router.post('/receive-code/refresh', requireAuth, async (req, res, next) => {
  try {
    const code = await rotateReceiveCode(req.user.id);
    return res.json({ receiveCode: formatReceiveCode(code), issuedAt: new Date() });
  } catch (err) {
    return next(err);
  }
});

/** Everyone a document can be sent to, with their public keys. */
router.get('/recipients', requireAuth, async (req, res, next) => {
  try {
    const rows = await query(
      'SELECT id, name, email, key_fingerprint FROM users WHERE id <> ? ORDER BY name',
      [req.user.id],
    );
    return res.json(rows.map((r) => ({
      id: r.id, name: r.name, email: r.email, keyFingerprint: r.key_fingerprint,
    })));
  } catch (err) {
    return next(err);
  }
});

export default router;
