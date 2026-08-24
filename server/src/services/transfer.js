/**
 * services/transfer.js
 *
 * Orchestration layer: connects the pure core modules to the database.
 *
 * Design note - what a row in `packets` represents:
 *   A row is one transmitted COPY of a packet, holding the payload exactly as
 *   it arrived. A corrupted arrival keeps its original header checksum and
 *   stores the damaged payload, which is precisely why the checksum catches
 *   it at reassembly. A duplicated arrival gets its own row so it can be
 *   counted and reported rather than silently dropped.
 *
 *   The pristine payloads are never overwritten, because they are always
 *   re-derivable: fragment() is deterministic and the original file is on
 *   disk. Retransmission re-fragments from disk and inserts fresh rows with
 *   an incremented `attempt`.
 */

import fs from 'node:fs/promises';
import { query, execute, bulkInsert } from '../db.js';
import { config } from '../config.js';
import { fragment } from '../core/fragmenter.js';
import { reassemble, buildNackList } from '../core/reassembler.js';
import { transmit, mergeStats, DEFAULT_CONDITIONS } from '../core/simulator.js';
import { sha256, verifyDocument, diffHashes } from '../core/crypto.js';

/** Statuses that mean "this copy reached the receiver". */
const ARRIVED = ['delivered', 'corrupted', 'duplicate'];

/* ------------------------------------------------------------------ *
 * Fragmentation
 * ------------------------------------------------------------------ */

/**
 * Split a stored document into packets and persist them.
 * Returns { totalPackets, packetSize, totalPayloadBytes }.
 */
export async function fragmentDocument(doc, packetSize) {
  const fileBuffer = await fs.readFile(doc.stored_path);

  const packets = fragment(fileBuffer, {
    sourceUserId: doc.sender_id,
    destUserId: doc.receiver_id,
    packetSize,
  });

  // Clear any previous attempt so re-fragmenting is idempotent.
  await execute('DELETE FROM packets WHERE document_id = ?', [doc.document_id]);

  const rows = packets.map((p) => [
    doc.document_id, p.packet_number, p.sequence_number,
    p.source_user_id, p.dest_user_id, p.payload_length,
    p.packet_data, p.checksum, p.more_fragments, p.end_flag, 'created', 1,
  ]);

  await bulkInsert(
    `INSERT INTO packets
       (document_id, packet_number, sequence_number, source_user_id, dest_user_id,
        payload_length, packet_data, checksum, more_fragments, end_flag, packet_status, attempt)
     VALUES ?`,
    rows,
  );

  await execute(
    `UPDATE documents SET packet_size = ?, total_packets = ?, status = 'fragmented' WHERE document_id = ?`,
    [packetSize, packets.length, doc.document_id],
  );

  return {
    totalPackets: packets.length,
    packetSize,
    totalPayloadBytes: packets.reduce((s, p) => s + p.payload_length, 0),
  };
}

/* ------------------------------------------------------------------ *
 * Transmission
 * ------------------------------------------------------------------ */

/**
 * Send every packet of a document across the simulated network.
 *
 * Runs asynchronously: packet rows are updated as arrivals fire, so the UI
 * can poll /stream and animate the transfer while it is still in progress.
 */
export async function transmitDocument(doc, conditions) {
  const cond = { ...DEFAULT_CONDITIONS, ...conditions };
  const fileBuffer = await fs.readFile(doc.stored_path);
  const packets = fragment(fileBuffer, {
    sourceUserId: doc.sender_id,
    destUserId: doc.receiver_id,
    packetSize: doc.packet_size,
  });

  await execute(`UPDATE documents SET status = 'transmitting' WHERE document_id = ?`, [doc.document_id]);
  await execute(`UPDATE packets SET packet_status = 'sent' WHERE document_id = ? AND attempt = 1`, [doc.document_id]);

  // The hooks return their promises so transmit() cannot resolve before the
  // last arrival has been written - retransmitMissing() reads these rows
  // immediately afterwards.
  const stats = await transmit(packets, cond, {
    onArrive: (packet, delivery) => recordArrival(doc.document_id, packet, delivery, 1),
    onLost: (packet) =>
      execute(
        `UPDATE packets SET packet_status = 'lost'
         WHERE document_id = ? AND sequence_number = ? AND attempt = 1`,
        [doc.document_id, packet.sequence_number],
      ),
  });

  return { ...stats, retransmitted: 0, rounds: 0 };
}

/**
 * Persist one arriving copy.
 *
 * The first intact copy updates the packet's own row; a duplicate gets a new
 * row so both are visible in the packet log.
 */
async function recordArrival(documentId, packet, delivery, attempt) {
  const status = delivery.isDuplicate ? 'duplicate' : delivery.corrupt ? 'corrupted' : 'delivered';

  if (delivery.isDuplicate) {
    await execute(
      `INSERT INTO packets
         (document_id, packet_number, sequence_number, source_user_id, dest_user_id,
          payload_length, packet_data, checksum, more_fragments, end_flag, packet_status,
          attempt, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'duplicate', ?, CURRENT_TIMESTAMP(3))`,
      [
        documentId, packet.packet_number, packet.sequence_number,
        packet.source_user_id, packet.dest_user_id, packet.payload_length,
        delivery.payload, packet.checksum, packet.more_fragments, packet.end_flag, attempt,
      ],
    );
    return;
  }

  // packet_data is set to what actually arrived: if it was corrupted in
  // transit it no longer matches the checksum in the header, which is exactly
  // how the receiver detects the damage.
  await execute(
    `UPDATE packets SET packet_status = ?, packet_data = ?, received_at = CURRENT_TIMESTAMP(3)
     WHERE document_id = ? AND sequence_number = ? AND attempt = ?`,
    [status, delivery.payload, documentId, packet.sequence_number, attempt],
  );
}

/* ------------------------------------------------------------------ *
 * Retransmission
 * ------------------------------------------------------------------ */

/**
 * Ask for the packets the receiver is still missing, up to maxRounds times.
 *
 * Resent packets travel over the same lossy link, so a single round is not
 * enough - see the measurement note in .env.example.
 */
export async function retransmitMissing(doc, conditions, maxRounds = config.maxRetransmitRounds) {
  const cond = { ...DEFAULT_CONDITIONS, ...conditions };
  const fileBuffer = await fs.readFile(doc.stored_path);
  const allPackets = fragment(fileBuffer, {
    sourceUserId: doc.sender_id,
    destUserId: doc.receiver_id,
    packetSize: doc.packet_size,
  });

  let stats = { sent: 0, delivered: 0, lost: 0, corrupted: 0, duplicated: 0 };
  let retransmitted = 0;
  let rounds = 0;

  for (let round = 0; round < maxRounds; round += 1) {
    const result = await currentReassembly(doc);
    if (result.complete) break;

    rounds += 1;
    const attempt = round + 2; // attempt 1 was the original transmission
    const nack = new Set(buildNackList(result));
    const resend = allPackets.filter((p) => nack.has(p.sequence_number));
    if (resend.length === 0) break;

    retransmitted += resend.length;

    // New rows for this round, so the packet log shows every attempt.
    const rows = resend.map((p) => [
      doc.document_id, p.packet_number, p.sequence_number,
      p.source_user_id, p.dest_user_id, p.payload_length,
      p.packet_data, p.checksum, p.more_fragments, p.end_flag, 'sent', attempt,
    ]);
    await bulkInsert(
      `INSERT INTO packets
         (document_id, packet_number, sequence_number, source_user_id, dest_user_id,
          payload_length, packet_data, checksum, more_fragments, end_flag, packet_status, attempt)
       VALUES ?`,
      rows,
    );

    const roundStats = await transmit(resend, cond, {
      onArrive: (packet, delivery) => recordArrival(doc.document_id, packet, delivery, attempt),
      onLost: (packet) =>
        execute(
          `UPDATE packets SET packet_status = 'lost'
           WHERE document_id = ? AND sequence_number = ? AND attempt = ?`,
          [doc.document_id, packet.sequence_number, attempt],
        ),
    });

    stats = mergeStats(stats, roundStats);
  }

  return { ...stats, retransmitted, rounds };
}

/* ------------------------------------------------------------------ *
 * Reassembly and verification
 * ------------------------------------------------------------------ */

/** Run the reassembler over whatever has arrived so far. */
export async function currentReassembly(doc) {
  const arrived = await query(
    `SELECT sequence_number, packet_data, checksum, packet_status, attempt
     FROM packets
     WHERE document_id = ? AND packet_status IN (?, ?, ?)
     ORDER BY attempt, packet_id`,
    [doc.document_id, ...ARRIVED],
  );

  return reassemble(arrived, doc.total_packets);
}

/**
 * Module 8 + Module 9: rebuild the document, then answer the two questions -
 * are these the same bytes, and did the claimed sender really sign them.
 */
export async function reassembleAndVerify(doc, senderPublicKey) {
  const result = await currentReassembly(doc);

  if (!result.complete) {
    await execute(
      `UPDATE documents SET status = 'incomplete' WHERE document_id = ?`,
      [doc.document_id],
    );
    return {
      status: 'incomplete',
      verdict: 'Incomplete Transmission',
      reassembly: summarise(result),
      originalHash: doc.document_hash,
      receivedHash: null,
      signatureValid: null,
      hashesMatch: null,
      differingPositions: [],
    };
  }

  const receivedHash = sha256(result.document);
  const signatureValid = verifyDocument(result.document, doc.digital_signature, senderPublicKey);
  const { equal, differingPositions } = diffHashes(doc.document_hash, receivedHash);

  const status = signatureValid ? 'verified' : 'tampered';
  const verdict = signatureValid ? 'Document Verified' : 'Document Tampered';

  await execute(
    `UPDATE documents SET status = ?, received_hash = ? WHERE document_id = ?`,
    [status, receivedHash, doc.document_id],
  );

  return {
    status,
    verdict,
    reassembly: summarise(result),
    originalHash: doc.document_hash,
    receivedHash,
    hashesMatch: equal,
    differingPositions,
    signatureValid,
  };
}

function summarise(result) {
  return {
    complete: result.complete,
    totalPackets: result.totalPackets,
    receivedCount: result.receivedCount,
    validCount: result.validCount,
    duplicates: result.duplicates,
    duplicateCount: result.duplicates.length,
    corrupted: result.corrupted,
    corruptedCount: result.corrupted.length,
    missing: result.missing,
    missingCount: result.missing.length,
  };
}

/** Rebuild the document bytes for download. Only call once verified. */
export async function rebuildDocument(doc) {
  const result = await currentReassembly(doc);
  return result.complete ? result.document : null;
}

/* ------------------------------------------------------------------ *
 * Logging
 * ------------------------------------------------------------------ */

export async function writeTransmissionLog(doc, stats, conditions, verificationStatus) {
  await execute(
    `INSERT INTO transmission_logs
       (document_id, sender_id, receiver_id, packets_sent, packets_received,
        packets_lost, packets_corrupted, packets_duplicated, packets_retransmitted,
        retransmit_rounds, conditions_json, verification_status, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      doc.document_id, doc.sender_id, doc.receiver_id,
      stats.sent, stats.delivered, stats.lost, stats.corrupted, stats.duplicated,
      stats.retransmitted ?? 0, stats.rounds ?? 0,
      JSON.stringify(conditions), verificationStatus,
    ],
  );
}
