/**
 * core/receivecode.js
 *
 * Receive codes - the short string a recipient reads out so a sender can
 * address a document to them.
 *
 * What this is, and what it is not:
 *   - It is an ADDRESSING mechanism. Holding someone's code lets you send
 *     a document TO them; it never lets you read anything FROM them.
 *   - It is not authentication and adds no cryptographic strength. What it
 *     does add is a practical guard against the mistake that cannot be
 *     undone: sending to the wrong person. You cannot address a document to
 *     someone who has not given you their current code.
 *
 * The code rotates on every login, so one read out yesterday is already dead.
 */

import crypto from 'node:crypto';

/**
 * Crockford-style alphabet with the ambiguous glyphs removed: no 0/O, no
 * 1/I/L. Codes get read aloud across a room, so characters that sound or
 * look alike cause real errors.
 */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const LENGTH = 8;

/** A fresh code, e.g. "K7P2-9WQF". 31^8 ~= 8.5e11 possibilities. */
export function generateReceiveCode() {
  let out = '';
  for (let i = 0; i < LENGTH; i += 1) {
    out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  }
  return out;
}

/** Grouped for display and for reading aloud. */
export function formatReceiveCode(code) {
  if (!code) return '';
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Accept whatever the sender typed - lower case, spaces, the dash or no
 * dash - and reduce it to the stored form. Returns null if it cannot be a
 * valid code, so the caller never runs a pointless query.
 */
export function normaliseReceiveCode(input) {
  if (typeof input !== 'string') return null;

  const cleaned = input.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (cleaned.length !== LENGTH) return null;

  for (const ch of cleaned) {
    if (!ALPHABET.includes(ch)) return null;
  }
  return cleaned;
}

export const RECEIVE_CODE_LENGTH = LENGTH;
