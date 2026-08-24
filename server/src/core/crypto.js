/**
 * core/crypto.js
 *
 * All cryptographic primitives for the project. Deliberately free of any
 * dependency on Express, MySQL or React so it can be driven from the CLI
 * (see scripts/proof.js) and reasoned about on its own.
 *
 * Concepts demonstrated here:
 *   - RSA-2048 public key cryptography (key pair generation)
 *   - SHA-256 hashing (document fingerprint, packet checksums)
 *   - RSA digital signatures  -> authenticity, integrity, non-repudiation
 *   - AES-256-GCM + scrypt    -> protecting the private key at rest
 */

import crypto from 'node:crypto';

/* ------------------------------------------------------------------ *
 * 1. RSA key pair generation
 * ------------------------------------------------------------------ */

export const RSA_MODULUS_BITS = 2048;

/**
 * Generate an RSA-2048 key pair in PEM form.
 * Public key  : SPKI  (this is what other users read to verify signatures)
 * Private key : PKCS#8 (never stored in the clear - see sealPrivateKey)
 */
export function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: RSA_MODULUS_BITS,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey, privateKey };
}

/**
 * A short, human-comparable fingerprint of a public key.
 * Shown in the UI so key generation is visible rather than implied.
 */
export function publicKeyFingerprint(publicKeyPem) {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  const hex = crypto.createHash('sha256').update(der).digest('hex').toUpperCase();
  return hex.match(/.{2}/g).slice(0, 16).join(':'); // 16 byte-pairs, colon separated
}

/* ------------------------------------------------------------------ *
 * 2. Private key protection at rest  (AES-256-GCM under a scrypt key)
 * ------------------------------------------------------------------ *
 *
 * The users table stores `private_key_encrypted`. That column is only
 * meaningful if the key cannot be read without the user's password, so the
 * encryption key is derived from the password itself and is never stored.
 *
 * Stored format:  salt : iv : authTag : ciphertext   (all hex, colon joined)
 */

const SCRYPT_KEYLEN = 32; // 256-bit AES key
const SCRYPT_SALT_BYTES = 16;
const GCM_IV_BYTES = 12;

function deriveKey(password, salt) {
  return crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
}

/** Encrypt a PEM private key so it can be stored in the database. */
export function sealPrivateKey(privateKeyPem, password) {
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES);
  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const key = deriveKey(password, salt);

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(privateKeyPem, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [salt.toString('hex'), iv.toString('hex'), authTag.toString('hex'), ciphertext.toString('hex')].join(':');
}

/**
 * Recover the PEM private key. Throws if the password is wrong - GCM's
 * authentication tag makes a wrong key a hard failure, not silent garbage.
 */
export function unsealPrivateKey(sealed, password) {
  const parts = String(sealed).split(':');
  if (parts.length !== 4) throw new Error('Malformed sealed private key');

  const [saltHex, ivHex, tagHex, ctHex] = parts;
  const key = deriveKey(password, Buffer.from(saltHex, 'hex'));

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));

  try {
    return Buffer.concat([decipher.update(Buffer.from(ctHex, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Could not unseal private key - wrong password');
  }
}

/* ------------------------------------------------------------------ *
 * 3. SHA-256 hashing
 * ------------------------------------------------------------------ */

/** SHA-256 of a Buffer, as 64 lowercase hex characters. */
export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Checksum for a single packet payload.
 *
 * Computed over the RAW chunk bytes, never the base64 encoding: base64 has
 * more than one representation for some trailing byte sequences, and a
 * corrupted base64 character can fail to decode instead of producing a clean
 * checksum mismatch.
 */
export const packetChecksum = sha256;

/* ------------------------------------------------------------------ *
 * 4. Digital signature
 * ------------------------------------------------------------------ *
 *
 * doc.txt describes this as "encrypt the SHA-256 hash with the private key".
 * That is the textbook description of what RSA signing does; the correct
 * Node implementation is crypto.sign / crypto.verify, which hash the message
 * and apply the RSA private-key operation with proper padding.
 *
 * RSA-PSS is used rather than PKCS#1 v1.5 - it is the modern recommendation
 * and costs nothing extra here.
 */

const SIGN_OPTS = {
  padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
  saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
};

/** Sign a document. Returns a base64 signature string. */
export function signDocument(fileBuffer, privateKeyPem) {
  const signature = crypto.sign('sha256', fileBuffer, { key: privateKeyPem, ...SIGN_OPTS });
  return signature.toString('base64');
}

/**
 * Verify a signature against the bytes the receiver actually reassembled.
 *
 * Never verify against the sender's stored copy - the entire point is to
 * check what arrived, not what was sent.
 */
export function verifyDocument(reassembledBuffer, signatureBase64, publicKeyPem) {
  try {
    return crypto.verify(
      'sha256',
      reassembledBuffer,
      { key: publicKeyPem, ...SIGN_OPTS },
      Buffer.from(signatureBase64, 'base64'),
    );
  } catch {
    // A malformed signature or key is a verification failure, not a crash.
    return false;
  }
}

/**
 * Character-level comparison of two hex hashes, for the side-by-side display
 * on the verification screen.
 */
export function diffHashes(hashA, hashB) {
  const len = Math.max(hashA.length, hashB.length);
  const positions = [];
  for (let i = 0; i < len; i += 1) {
    if (hashA[i] !== hashB[i]) positions.push(i);
  }
  return { equal: positions.length === 0, differingPositions: positions };
}
