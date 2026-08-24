/**
 * scripts/proof.js
 *
 * Drives the whole cryptographic and packet-switching core from the command
 * line - no database, no HTTP, no browser. Run it with:
 *
 *     npm run proof
 *
 * It exercises the five scenarios the project has to demonstrate:
 *   1. clean transfer                 -> Document Verified
 *   2. packet loss, no retransmission -> Incomplete Transmission
 *   3. packet loss, retransmission on -> recovers, Document Verified
 *   4. corruption + duplication       -> checksums catch it, recovers
 *   5. tampering after delivery       -> Document Tampered (unrecoverable)
 */

import crypto from 'node:crypto';
import {
  generateKeyPair,
  publicKeyFingerprint,
  sealPrivateKey,
  unsealPrivateKey,
  sha256,
  signDocument,
  verifyDocument,
  diffHashes,
} from '../src/core/crypto.js';
import { fragment, totalPayloadBytes } from '../src/core/fragmenter.js';
import { reassemble, buildNackList } from '../src/core/reassembler.js';
import { transmit, mergeStats } from '../src/core/simulator.js';

/* ------------------------------------------------------------------ *
 * console helpers
 * ------------------------------------------------------------------ */
const c = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
  blue: '\x1b[34m', cyan: '\x1b[36m',
};
const line = (ch = '-') => console.log(c.dim + ch.repeat(74) + c.reset);
const title = (t) => { console.log(); line('='); console.log(c.bold + c.cyan + '  ' + t + c.reset); line('='); };
const step = (n, t) => console.log(`\n${c.bold}[${n}]${c.reset} ${t}`);
const ok = (m) => console.log(`    ${c.green}PASS${c.reset}  ${m}`);
const bad = (m) => console.log(`    ${c.red}FAIL${c.reset}  ${m}`);
const info = (k, v) => console.log(`    ${c.dim}${k.padEnd(22)}${c.reset}${v}`);

let failures = 0;
const assert = (cond, msg) => { if (cond) ok(msg); else { bad(msg); failures += 1; } };

/* ------------------------------------------------------------------ *
 * Fixture: a fake "document"
 * ------------------------------------------------------------------ */
// The packet count is chosen, not arbitrary. Scenario 4 asserts that
// corruption and duplication actually happened; at 40 packets a 12% rate
// produces none roughly 0.6% of the time, which is a test that fails at
// random. At 128 packets that probability is about 1 in 10 million.
const DOC_SIZE = 128 * 1024; // 128 KB
const PACKET_SIZE = 1024; // -> 128 packets
const document = crypto.randomBytes(DOC_SIZE);

// Retransmitted packets travel over the same lossy link and can fail again,
// so the round limit has to exceed the obvious "one more try". Measured over
// 60 runs at 5% loss + 12% corruption: 3 rounds left ~1.7% of transfers
// unrecovered, 5 rounds recovered every one.
const MAX_ROUNDS = 5;

/* ================================================================== *
 * PART 1 - Keys, hashing and signatures
 * ================================================================== */
title('PART 1  Key generation, hashing, digital signature');

step(1, 'Generate an RSA-2048 key pair for Ram');
const ram = generateKeyPair();
info('public key fingerprint', publicKeyFingerprint(ram.publicKey));
assert(ram.publicKey.includes('BEGIN PUBLIC KEY'), 'public key is a valid SPKI PEM');
assert(ram.privateKey.includes('BEGIN PRIVATE KEY'), 'private key is a valid PKCS#8 PEM');

step(2, "Seal Ram's private key with their password (AES-256-GCM + scrypt)");
const PASSWORD = 'ram-password-123';
const sealed = sealPrivateKey(ram.privateKey, PASSWORD);
info('stored form', sealed.slice(0, 58) + '...');
info('length', `${sealed.length} chars (salt:iv:tag:ciphertext)`);
assert(!sealed.includes('BEGIN PRIVATE KEY'), 'sealed form contains no readable key material');
assert(unsealPrivateKey(sealed, PASSWORD) === ram.privateKey, 'correct password recovers the key exactly');

let wrongPasswordRejected = false;
try { unsealPrivateKey(sealed, 'wrong-password'); } catch { wrongPasswordRejected = true; }
assert(wrongPasswordRejected, 'wrong password is rejected (GCM auth tag fails)');

step(3, 'Hash the document with SHA-256');
const originalHash = sha256(document);
info('document size', `${DOC_SIZE.toLocaleString()} bytes`);
info('SHA-256', originalHash);
assert(originalHash.length === 64, 'hash is 64 hex characters');

const oneBitChanged = Buffer.from(document);
oneBitChanged[12345] ^= 1;
const changedHash = sha256(oneBitChanged);
const bitDiff = diffHashes(originalHash, changedHash);
assert(!bitDiff.equal, `flipping one bit changes ${bitDiff.differingPositions.length}/64 hash characters`);

step(4, "Sign the document with Ram's private key (RSA-PSS + SHA-256)");
const signature = signDocument(document, unsealPrivateKey(sealed, PASSWORD));
info('signature (base64)', signature.slice(0, 52) + '...');
info('signature length', `${signature.length} chars`);
assert(verifyDocument(document, signature, ram.publicKey), "verifies with Ram's public key");

const bob = generateKeyPair();
assert(!verifyDocument(document, signature, bob.publicKey), "does NOT verify with Bob's public key");
assert(!verifyDocument(oneBitChanged, signature, ram.publicKey), 'does NOT verify against a modified document');

/* ================================================================== *
 * PART 2 - Fragmentation
 * ================================================================== */
title('PART 2  Fragmentation');

step(5, `Split the document into ${PACKET_SIZE}-byte packets`);
const packets = fragment(document, { sourceUserId: 1, destUserId: 2, packetSize: PACKET_SIZE });
info('total packets', packets.length);
info('sum of payload_length', `${totalPayloadBytes(packets).toLocaleString()} bytes`);
info('original file size', `${DOC_SIZE.toLocaleString()} bytes`);
assert(totalPayloadBytes(packets) === DOC_SIZE, 'payload bytes reconcile exactly with the file size');
assert(packets.at(-1).end_flag === 1 && packets.at(-1).more_fragments === 0, 'last packet: MF=0, end_flag=1');
assert(packets.slice(0, -1).every((p) => p.more_fragments === 1), 'every other packet: MF=1');

const sample = packets[16];
console.log(`\n    ${c.dim}Packet inspector - packet #17:${c.reset}`);
info('  packet_number', sample.packet_number);
info('  sequence_number', sample.sequence_number);
info('  byte range', `${sample.byte_offset} - ${sample.byte_offset + sample.payload_length - 1}`);
info('  payload_length', sample.payload_length);
info('  checksum', sample.checksum);
info('  more_fragments', sample.more_fragments);
info('  payload (hex)', Buffer.from(sample.packet_data, 'base64').subarray(0, 16).toString('hex') + ' ...');

const expected = document.subarray(sample.byte_offset, sample.byte_offset + sample.payload_length);
assert(Buffer.from(sample.packet_data, 'base64').equals(expected), 'packet payload is the real slice of the document');

/* ================================================================== *
 * Transmission harness
 * ================================================================== */

/**
 * Run one transmission, with optional retransmission rounds.
 * Mirrors what the API layer will do, minus the database writes.
 */
async function runTransfer(conditions, { retransmit = false, maxRounds = 3 } = {}) {
  const arrived = [];
  const events = { lost: 0, delivered: 0 };

  const collect = (packet, delivery) => {
    arrived.push({ ...packet, packet_data: delivery.payload });
    events.delivered += 1;
  };

  let stats = await transmit(packets, conditions, {
    onArrive: collect,
    onLost: () => { events.lost += 1; },
  });

  let result = reassemble(arrived, packets.length);
  let rounds = 0;

  while (retransmit && !result.complete && rounds < maxRounds) {
    rounds += 1;
    const nack = buildNackList(result);
    const resendSet = new Set(nack);
    const resend = packets.filter((p) => resendSet.has(p.sequence_number));

    // Retransmission runs over the same lossy conditions - it is not a
    // guaranteed channel, which is why more than one round may be needed.
    const roundStats = await transmit(resend, conditions, { onArrive: collect, onLost: () => {} });
    stats = mergeStats(stats, roundStats);
    stats.retransmitted = (stats.retransmitted ?? 0) + resend.length;

    result = reassemble(arrived, packets.length);
  }

  return { stats, result, rounds, arrived };
}

function verdict(result, doc, sig, pubKey) {
  if (!result.complete) return { label: 'Incomplete Transmission', status: 'incomplete', symbol: 'WARN', colour: c.yellow };
  const receivedHash = sha256(result.document);
  const sigOk = verifyDocument(result.document, sig, pubKey);
  if (sigOk) return { label: 'Document Verified', status: 'verified', symbol: 'OK', colour: c.green, receivedHash };
  return { label: 'Document Tampered', status: 'tampered', symbol: 'FAIL', colour: c.red, receivedHash };
}

function report(name, { stats, result, rounds }, v) {
  console.log(`\n    ${c.dim}Transmission report - ${name}${c.reset}`);
  info('  packets sent', stats.sent);
  info('  delivered', stats.delivered);
  info('  lost', stats.lost);
  info('  corrupted', stats.corrupted);
  info('  duplicated', stats.duplicated);
  info('  retransmit rounds', rounds);
  info('  duplicates detected', result.duplicates.length);
  info('  checksum failures', result.corrupted.length);
  info('  still missing', result.missing.length);
  console.log(`\n    ${v.colour}${c.bold}VERDICT: ${v.label}${c.reset}`);
}

/* ================================================================== *
 * PART 3 - Scenario 1: clean transfer
 * ================================================================== */
title('PART 3  Scenario 1 - clean network');

step(6, 'Transmit with 0% loss, 0% corruption');
const clean = await runTransfer({ lossRate: 0, corruptionRate: 0, duplicationRate: 0, maxJitterMs: 60 });
const cleanVerdict = verdict(clean.result, document, signature, ram.publicKey);
report('clean', clean, cleanVerdict);

assert(clean.result.complete, 'all packets arrived');
assert(clean.result.document.equals(document), 'reassembled bytes are identical to the original');
assert(cleanVerdict.receivedHash === originalHash, 'recomputed SHA-256 matches the original hash');
assert(cleanVerdict.status === 'verified', 'verdict is Document Verified');

// Proof that arrival order was not the transmission order.
const arrivalOrder = clean.arrived.map((p) => p.sequence_number);
const wasOrdered = arrivalOrder.every((seq, i) => seq === i + 1);
assert(!wasOrdered, 'packets arrived OUT OF ORDER and were still reassembled correctly');
info('first 12 arrivals', arrivalOrder.slice(0, 12).join(', ') + ' ...');

/* ================================================================== *
 * PART 4 - Scenario 2: loss, no retransmission
 * ================================================================== */
title('PART 4  Scenario 2 - 15% packet loss, retransmission OFF');

step(7, 'Transmit over a lossy link with no recovery');
const lossy = await runTransfer({ lossRate: 0.15, maxJitterMs: 60 }, { retransmit: false });
const lossyVerdict = verdict(lossy.result, document, signature, ram.publicKey);
report('lossy, no recovery', lossy, lossyVerdict);

assert(!lossy.result.complete, 'transfer is incomplete');
assert(lossy.result.missing.length > 0, `missing sequence numbers: ${lossy.result.missing.slice(0, 8).join(', ')}...`);
assert(lossyVerdict.status === 'incomplete', 'verdict is Incomplete Transmission - no download offered');

/* ================================================================== *
 * PART 5 - Scenario 3: loss with retransmission
 * ================================================================== */
title('PART 5  Scenario 3 - 15% packet loss, retransmission ON');

step(8, 'Same lossy link, but the receiver NACKs the missing packets');
const recovered = await runTransfer({ lossRate: 0.15, maxJitterMs: 60 }, { retransmit: true, maxRounds: MAX_ROUNDS });
const recoveredVerdict = verdict(recovered.result, document, signature, ram.publicKey);
report('lossy, with recovery', recovered, recoveredVerdict);

assert(recovered.result.complete, 'retransmission recovered every missing packet');
assert(recovered.result.document.equals(document), 'reassembled bytes are byte-exact');
assert(recoveredVerdict.status === 'verified', 'verdict is Document Verified');

/* ================================================================== *
 * PART 6 - Scenario 4: corruption and duplication
 * ================================================================== */
title('PART 6  Scenario 4 - 12% corruption, 15% duplication');

step(9, 'Transmit with damaged and doubled packets');
const messy = await runTransfer(
  { lossRate: 0.05, corruptionRate: 0.12, duplicationRate: 0.15, maxJitterMs: 60 },
  { retransmit: true, maxRounds: MAX_ROUNDS },
);
const messyVerdict = verdict(messy.result, document, signature, ram.publicKey);
report('corruption + duplication', messy, messyVerdict);

assert(messy.stats.duplicated > 0, `${messy.stats.duplicated} duplicate packets were sent`);
assert(messy.stats.corrupted > 0, `${messy.stats.corrupted} packets were corrupted in transit`);
assert(messy.result.complete, 'checksums caught the damage and retransmission repaired it');
assert(messyVerdict.status === 'verified', 'verdict is Document Verified');

/* ================================================================== *
 * PART 7 - Scenario 5: tampering
 * ================================================================== */
title('PART 7  Scenario 5 - tampering after delivery');

step(10, 'Deliver cleanly, then modify one packet before reassembly');
const tampered = await runTransfer({ lossRate: 0, maxJitterMs: 40 });

// An attacker who alters a payload AND recomputes its checksum defeats the
// packet-level check entirely. The signature is what catches them.
const victim = tampered.arrived.find((p) => p.sequence_number === 20);
const rawVictim = Buffer.from(victim.packet_data, 'base64');
const forged = Buffer.from(rawVictim);
forged.write('HACKED', 0);
victim.packet_data = forged.toString('base64');
victim.checksum = sha256(forged); // attacker fixes the checksum too

const tamperedResult = reassemble(tampered.arrived, packets.length);
const tamperedVerdict = verdict(tamperedResult, document, signature, ram.publicKey);

info('packet checksums', 'all pass - the attacker recomputed them');
info('original hash', originalHash);
info('received hash', tamperedVerdict.receivedHash);
const hashDiff = diffHashes(originalHash, tamperedVerdict.receivedHash);
info('differing chars', `${hashDiff.differingPositions.length} of 64`);
console.log(`\n    ${tamperedVerdict.colour}${c.bold}VERDICT: ${tamperedVerdict.label}${c.reset}`);

assert(tamperedResult.complete, 'reassembly succeeded - packet-level checks were defeated');
assert(tamperedResult.corrupted.length === 0, 'no checksum failures: the network layer saw nothing wrong');
assert(tamperedVerdict.status === 'tampered', 'the DIGITAL SIGNATURE caught it - Document Tampered');
assert(
  !verifyDocument(tamperedResult.document, signature, ram.publicKey),
  "the attacker cannot re-sign without Ram's private key",
);

/* ================================================================== *
 * Summary
 * ================================================================== */
title('SUMMARY');
console.log(`
  ${c.bold}Two independent guarantees, two different failures:${c.reset}

    ${c.yellow}Packet checksum${c.reset}  -> network-level integrity, one packet
                        catches corruption in transit, ${c.green}recoverable by retransmission${c.reset}

    ${c.blue}RSA signature${c.reset}    -> security-level integrity + authenticity, whole document
                        catches tampering and forgery, ${c.red}not recoverable${c.reset}

  Scenario 4 and Scenario 7 both fail - for completely different reasons.
`);
line('=');
if (failures === 0) {
  console.log(`  ${c.green}${c.bold}ALL CHECKS PASSED${c.reset}  - the cryptographic and packet core is working.`);
} else {
  console.log(`  ${c.red}${c.bold}${failures} CHECK(S) FAILED${c.reset}`);
}
line('=');
console.log();

process.exit(failures === 0 ? 0 : 1);
