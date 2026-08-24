/**
 * core/reassembler.js
 *
 * Receiver-side logic. Takes whatever arrived - out of order, with gaps,
 * duplicates and corrupted payloads mixed in - and either rebuilds the exact
 * original bytes or reports precisely why it cannot.
 *
 * Order of operations matters, and it is checksum FIRST:
 *   1. verify checksums   (a packet that fails is discarded, as a real link
 *                          layer would - it never occupies a buffer slot)
 *   2. detect duplicates  (among the packets that passed; report, don't hide)
 *   3. detect gaps        (drives retransmission requests)
 *   4. order and merge
 *
 * Doing duplicate detection first would be a bug: if a corrupted copy of
 * packet 20 arrives before a good one, a first-copy-wins rule would keep the
 * corrupt copy and throw away the good one. Retransmission could then never
 * repair a corrupted packet, because every resent copy would look like a
 * duplicate of the damaged original.
 */

import { packetChecksum } from './crypto.js';

/**
 * @param {Array<object>} arrivedPackets  packets delivered to the receiver
 * @param {number} totalPackets           how many were originally sent
 * @returns {object} reassembly result
 */
export function reassemble(arrivedPackets, totalPackets) {
  /* --- 1. per-packet checksum verification ----------------------- *
   * Re-hash each payload and compare it against the checksum carried in
   * the header. A mismatch means the bytes changed in transit, so the
   * packet is discarded here and never reaches the reassembly buffer. */
  const corrupted = [];
  const intact = [];

  for (const packet of arrivedPackets) {
    const raw = Buffer.from(packet.packet_data, 'base64');
    if (packetChecksum(raw) === packet.checksum) {
      intact.push({ packet, raw });
    } else {
      corrupted.push(packet.sequence_number);
    }
  }

  /* --- 2. duplicate detection ------------------------------------ *
   * Among the packets that passed their checksum, the first copy of each
   * sequence number is used and any further copies are counted as
   * duplicates. They are reported, not silently dropped - doc.txt
   * requires duplicate detection to appear in the transmission report. */
  const valid = new Map();
  const duplicates = [];

  for (const { packet, raw } of intact) {
    const seq = packet.sequence_number;
    if (valid.has(seq)) {
      duplicates.push(seq);
    } else {
      valid.set(seq, raw);
    }
  }

  /* --- 3. gap detection ------------------------------------------ *
   * Corrupted packets are treated exactly like lost ones: unusable,
   * and worth re-requesting. */
  const missing = [];
  for (let seq = 1; seq <= totalPackets; seq += 1) {
    if (!valid.has(seq)) missing.push(seq);
  }

  const complete = missing.length === 0;

  /* --- 4. ordering and merge ------------------------------------- */
  let document = null;
  if (complete) {
    const ordered = [];
    for (let seq = 1; seq <= totalPackets; seq += 1) ordered.push(valid.get(seq));
    document = Buffer.concat(ordered);
  }

  return {
    complete,
    document, // Buffer when complete, otherwise null
    receivedCount: arrivedPackets.length,
    intactCount: intact.length,
    uniqueCount: valid.size,
    validCount: valid.size,
    duplicates, // intact copies of a sequence number already held
    corrupted, // failed their checksum, discarded before reassembly
    missing, // never arrived, or arrived corrupted -> retransmit these
    totalPackets,
  };
}

/**
 * Sequence numbers the receiver should ask the sender to resend.
 * This is the NACK list: lost packets and corrupted ones together.
 */
export function buildNackList(result) {
  return [...result.missing];
}
