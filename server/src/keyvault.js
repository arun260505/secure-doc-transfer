/**
 * src/keyvault.js
 *
 * The private key is sealed with AES-256-GCM under a key derived from the
 * user's password, so signing requires that password. Re-prompting for it on
 * every send is friction nobody wants during a demo, so it is held here in
 * memory for the lifetime of the login session and never written to disk.
 *
 * This is the documented academic-scope trade-off (ANALYSIS.md 11a). In a
 * real system the signing would happen client-side and the private key would
 * never reach the server at all.
 */

const sessions = new Map(); // userId -> { password, expiresAt }

const TTL_MS = 8 * 60 * 60 * 1000; // matches the JWT lifetime

export function rememberPassword(userId, password) {
  sessions.set(userId, { password, expiresAt: Date.now() + TTL_MS });
}

export function recallPassword(userId) {
  const entry = sessions.get(userId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    sessions.delete(userId);
    return null;
  }
  return entry.password;
}

export function forgetPassword(userId) {
  sessions.delete(userId);
}
