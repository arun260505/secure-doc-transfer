/**
 * Modules 3-9 of doc.txt: upload, hash, sign, fragment, transmit, reassemble,
 * verify, download.
 */

import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { query, queryOne, execute } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { recallPassword } from '../keyvault.js';
import { sha256, signDocument, unsealPrivateKey } from '../core/crypto.js';
import { countPackets, fragment } from '../core/fragmenter.js';
import { normaliseReceiveCode } from '../core/receivecode.js';
import {
  fragmentDocument,
  transmitDocument,
  retransmitMissing,
  currentReassembly,
  reassembleAndVerify,
  rebuildDocument,
  writeTransmissionLog,
} from '../services/transfer.js';

const router = express.Router();
router.use(requireAuth);

/* ------------------------------------------------------------------ *
 * Module 3 - upload
 * ------------------------------------------------------------------ */

fs.mkdirSync(config.uploadDir, { recursive: true });

const ALLOWED_EXT = new Set(['.pdf', '.docx', '.doc', '.txt', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp']);

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, config.uploadDir),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname);
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: config.maxUploadBytes },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_EXT.has(ext)) return cb(null, true);
    return cb(new Error(`File type ${ext || '(none)'} is not allowed. Accepted: PDF, DOCX, images, text.`));
  },
});

/**
 * Turn a receive code into a recipient.
 *
 * Used by the send form to show who the code belongs to before anything is
 * uploaded, and reused by the upload route itself so the resolution is done
 * in exactly one place.
 */
async function resolveReceiveCode(rawCode, senderId) {
  const code = normaliseReceiveCode(rawCode);
  if (!code) {
    return { error: { code: 400, message: 'That is not a valid receive code. It is 8 characters, like K7P2-9WQF.' } };
  }

  const user = await queryOne(
    'SELECT id, name, email, key_fingerprint, receive_code_at FROM users WHERE receive_code = ?',
    [code],
  );
  if (!user) {
    return {
      error: {
        code: 404,
        message: 'No one holds that code. Codes change every time a user logs in — ask them to read out their current one.',
      },
    };
  }
  if (user.id === senderId) {
    return { error: { code: 400, message: 'That is your own receive code. You cannot send a document to yourself.' } };
  }

  return { user };
}

/** Look up a code without committing to anything. */
router.post('/resolve-code', async (req, res, next) => {
  try {
    const { user, error } = await resolveReceiveCode(req.body?.code, req.user.id);
    if (error) return res.status(error.code).json({ error: error.message });

    return res.json({
      id: user.id,
      name: user.name,
      email: user.email,
      keyFingerprint: user.key_fingerprint,
      codeIssuedAt: user.receive_code_at,
    });
  } catch (err) {
    return next(err);
  }
});

/** Settings the UI needs to build the send form. */
router.get('/settings', (req, res) => {
  res.json({
    packetSizes: config.packetSizes,
    defaultPacketSize: config.defaultPacketSize,
    maxUploadBytes: config.maxUploadBytes,
    maxFragmentBytes: config.maxFragmentBytes,
    maxRetransmitRounds: config.maxRetransmitRounds,
  });
});

/**
 * Modules 3, 4 and 5 in one request: store the file, hash it, sign the hash
 * with the sender's private key.
 */
router.post('/upload', upload.single('document'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No document was uploaded' });

    const packetSize = Number.parseInt(req.body.packetSize ?? config.defaultPacketSize, 10);

    // The recipient is addressed by the code they read out, not chosen from a
    // list. Resolving it here - after the upload but before anything is
    // hashed or signed - means a stale or mistyped code costs nothing.
    const { user: receiver, error: codeError } = await resolveReceiveCode(req.body.receiverCode, req.user.id);
    if (codeError) {
      await fsp.unlink(req.file.path).catch(() => {});
      return res.status(codeError.code).json({ error: codeError.message });
    }
    const receiverId = receiver.id;

    if (!config.packetSizes.includes(packetSize)) {
      await fsp.unlink(req.file.path).catch(() => {});
      return res.status(400).json({ error: `Packet size must be one of ${config.packetSizes.join(', ')}` });
    }

    if (req.file.size > config.maxFragmentBytes) {
      await fsp.unlink(req.file.path).catch(() => {});
      return res.status(413).json({
        error:
          `This build fragments files up to ${(config.maxFragmentBytes / 1048576).toFixed(1)} MB. ` +
          `A ${(req.file.size / 1048576).toFixed(1)} MB file at ${packetSize} bytes per packet would produce ` +
          `${countPackets(req.file.size, packetSize).toLocaleString()} packets, which is not usable to watch. ` +
          `Raise MAX_FRAGMENT_BYTES in server/.env to override.`,
      });
    }

    const fileBuffer = await fsp.readFile(req.file.path);

    // Module 4: SHA-256 fingerprint of the document.
    const documentHash = sha256(fileBuffer);

    // Module 5: sign it with the sender's private key.
    const password = recallPassword(req.user.id);
    if (!password) {
      await fsp.unlink(req.file.path).catch(() => {});
      return res.status(401).json({ error: 'Signing session expired - please log in again' });
    }

    const sender = await queryOne('SELECT private_key_encrypted FROM users WHERE id = ?', [req.user.id]);
    let signature;
    try {
      const privateKey = unsealPrivateKey(sender.private_key_encrypted, password);
      signature = signDocument(fileBuffer, privateKey);
    } catch {
      await fsp.unlink(req.file.path).catch(() => {});
      return res.status(500).json({ error: 'Could not unlock your private key to sign this document' });
    }

    const result = await execute(
      `INSERT INTO documents
         (sender_id, receiver_id, document_name, mime_type, file_size, stored_path,
          document_hash, digital_signature, packet_size, total_packets, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'signed')`,
      [
        req.user.id, receiverId, req.file.originalname, req.file.mimetype,
        req.file.size, req.file.path, documentHash, signature,
        packetSize, countPackets(req.file.size, packetSize),
      ],
    );

    return res.status(201).json({
      documentId: result.insertId,
      documentName: req.file.originalname,
      fileSize: req.file.size,
      mimeType: req.file.mimetype,
      receiver: {
        id: receiver.id,
        name: receiver.name,
        email: receiver.email,
        keyFingerprint: receiver.key_fingerprint,
      },
      documentHash, // the 64 hex characters, shown on screen
      digitalSignature: signature, // base64, shown on screen
      signatureAlgorithm: 'RSA-2048 PSS with SHA-256',
      packetSize,
      expectedPackets: countPackets(req.file.size, packetSize),
      status: 'signed',
    });
  } catch (err) {
    if (req.file) await fsp.unlink(req.file.path).catch(() => {});
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 * Shared loader
 * ------------------------------------------------------------------ */

async function loadDocument(documentId, user, { as = 'any' } = {}) {
  const doc = await queryOne(
    `SELECT d.*, s.name AS sender_name, s.email AS sender_email, s.public_key AS sender_public_key,
            s.key_fingerprint AS sender_fingerprint,
            r.name AS receiver_name, r.email AS receiver_email
     FROM documents d
     JOIN users s ON s.id = d.sender_id
     JOIN users r ON r.id = d.receiver_id
     WHERE d.document_id = ?`,
    [documentId],
  );

  if (!doc) return { error: { code: 404, message: 'Document not found' } };

  const isSender = doc.sender_id === user.id;
  const isReceiver = doc.receiver_id === user.id;
  const isAdmin = user.role === 'admin';

  if (!isSender && !isReceiver && !isAdmin) {
    return { error: { code: 403, message: 'This document was not sent by or to you' } };
  }
  if (as === 'sender' && !isSender && !isAdmin) {
    return { error: { code: 403, message: 'Only the sender can do that' } };
  }
  if (as === 'receiver' && !isReceiver && !isAdmin) {
    return { error: { code: 403, message: 'Only the recipient can do that' } };
  }

  return { doc };
}

/* ------------------------------------------------------------------ *
 * Module 6 - fragmentation
 * ------------------------------------------------------------------ */

router.post('/:id/fragment', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user, { as: 'sender' });
    if (error) return res.status(error.code).json({ error: error.message });

    const info = await fragmentDocument(doc, doc.packet_size);

    return res.json({
      ...info,
      fileSize: doc.file_size,
      // Displayed side by side in the UI: the split is verifiable, not just animated.
      bytesReconcile: info.totalPayloadBytes === Number(doc.file_size),
      status: 'fragmented',
    });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 * Module 7 - transmission
 * ------------------------------------------------------------------ */

router.post('/:id/transmit', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user, { as: 'sender' });
    if (error) return res.status(error.code).json({ error: error.message });

    if (!doc.total_packets) {
      return res.status(400).json({ error: 'Fragment the document before transmitting it' });
    }

    const c = req.body?.conditions ?? {};
    const clamp = (v, lo, hi, dflt) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
    };

    const conditions = {
      lossRate: clamp(c.lossRate, 0, 0.5, 0),
      corruptionRate: clamp(c.corruptionRate, 0, 0.5, 0),
      duplicationRate: clamp(c.duplicationRate, 0, 0.5, 0),
      baseDelayMs: clamp(c.baseDelayMs, 0, 2000, 20),
      maxJitterMs: clamp(c.maxJitterMs, 0, 5000, 800),
      reorder: c.reorder !== false,
      speed: clamp(c.speed, 0.05, 4, 1),
    };
    const useRetransmission = req.body?.retransmission !== false;

    // Kick the transmission off and answer immediately, so the client can
    // poll /stream and animate while packets are still in flight.
    res.status(202).json({
      documentId: doc.document_id,
      totalPackets: doc.total_packets,
      conditions,
      retransmission: useRetransmission,
      status: 'transmitting',
    });

    runTransmission(doc, conditions, useRetransmission).catch((err) => {
      console.error('Transmission failed for document %s:', doc.document_id, err);
      void execute(`UPDATE documents SET status = 'failed' WHERE document_id = ?`, [doc.document_id]);
    });
  } catch (err) {
    return next(err);
  }
});

/** The full send: first pass, then NACK rounds, then the log entry. */
async function runTransmission(doc, conditions, useRetransmission) {
  let stats = await transmitDocument(doc, conditions);

  if (useRetransmission) {
    const extra = await retransmitMissing(doc, conditions);
    stats = {
      sent: stats.sent + extra.sent,
      delivered: stats.delivered + extra.delivered,
      lost: stats.lost + extra.lost,
      corrupted: stats.corrupted + extra.corrupted,
      duplicated: stats.duplicated + extra.duplicated,
      retransmitted: extra.retransmitted,
      rounds: extra.rounds,
    };
  }

  const result = await currentReassembly(doc);
  await execute(
    `UPDATE documents SET status = ? WHERE document_id = ?`,
    [result.complete ? 'reassembled' : 'incomplete', doc.document_id],
  );
  await writeTransmissionLog(doc, stats, conditions, result.complete ? 'awaiting verification' : 'incomplete');
}

/**
 * Polled by the transmission canvas. Returns per-packet status only - never
 * the payloads, which would make the response enormous.
 */
router.get('/:id/stream', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user);
    if (error) return res.status(error.code).json({ error: error.message });

    const packets = await query(
      `SELECT packet_id, packet_number, sequence_number, payload_length,
              packet_status, attempt, more_fragments, end_flag, received_at
       FROM packets WHERE document_id = ? ORDER BY attempt, sequence_number`,
      [doc.document_id],
    );

    const counts = packets.reduce((acc, p) => {
      acc[p.packet_status] = (acc[p.packet_status] ?? 0) + 1;
      return acc;
    }, {});

    const settled = packets.every((p) => p.packet_status !== 'sent' && p.packet_status !== 'created');

    return res.json({
      documentId: doc.document_id,
      status: doc.status,
      totalPackets: doc.total_packets,
      settled,
      counts,
      packets,
    });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 * Sender-side packet export
 * ------------------------------------------------------------------ *
 *
 * Lets the sender download the packets themselves, so the fragmentation can
 * be shown rather than asserted. Each exported packet carries its full header
 * - including the More-Fragments flag and which packet follows it - and its
 * payload in base64.
 *
 * Payloads here are re-derived from the stored file with fragment(), which is
 * deterministic. That deliberately gives the packets AS SENT, not as they
 * arrived: a packet corrupted in transit would otherwise show its damaged
 * payload, which is the receiver's view, not the sender's.
 */

/** Build the human-readable text form of one packet. */
function renderPacket(packet, doc, index, total) {
  const bar = '='.repeat(72);
  const dash = '-'.repeat(72);
  const from = packet.byte_offset;
  const to = packet.byte_offset + packet.payload_length - 1;

  const lines = [
    bar,
    `  PACKET ${packet.packet_number} OF ${total}`,
    `  ${doc.document_name}`,
    bar,
    '  HEADER',
    `    packet_number    : ${packet.packet_number}`,
    `    sequence_number  : ${packet.sequence_number}`,
    `    source_user_id   : ${packet.source_user_id}`,
    `    dest_user_id     : ${packet.dest_user_id}`,
    `    payload_length   : ${packet.payload_length} bytes`,
    `    byte_range       : ${from} - ${to} of the original file`,
    `    checksum         : ${packet.checksum}`,
    `    (SHA-256 over the raw payload bytes, before base64 encoding)`,
    `    more_fragments   : ${packet.more_fragments}`,
    `    end_flag         : ${packet.end_flag}`,
    '',
  ];

  if (packet.end_flag === 1) {
    lines.push(
      '    >>> END OF FILE - this is the final packet.',
      '    >>> more_fragments = 0 tells the receiver nothing follows,',
      '    >>> so reassembly can begin once every earlier packet is present.',
    );
  } else {
    lines.push(
      `    >>> MORE PACKETS FOLLOW - next is packet ${packet.packet_number + 1} of ${total}.`,
      '    >>> more_fragments = 1 tells the receiver the document is incomplete.',
    );
  }

  lines.push(
    '',
    dash,
    `  PAYLOAD - base64 encoded, ${packet.packet_data.length} characters`,
    '  NOTE: base64 is an ENCODING, not encryption. It makes the bytes safe',
    '  to store and print; it provides no confidentiality. Anyone can decode it.',
    dash,
    packet.packet_data,
    dash,
    packet.end_flag === 1
      ? '  NEXT: none - end of transmission.'
      : `  NEXT: packet ${packet.packet_number + 1}`,
    bar,
    '',
  );

  return lines.join('\n');
}

/** Re-derive the pristine packets for a document from the file on disk. */
async function pristinePackets(doc) {
  const fileBuffer = await fsp.readFile(doc.stored_path);
  return fragment(fileBuffer, {
    sourceUserId: doc.sender_id,
    destUserId: doc.receiver_id,
    packetSize: doc.packet_size,
  });
}

/** Every packet in one text file - the whole fragmented document. */
router.get('/:id/packets/bundle', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user, { as: 'sender' });
    if (error) return res.status(error.code).json({ error: error.message });

    const packets = await pristinePackets(doc);
    const total = packets.length;

    const header = [
      '#'.repeat(72),
      '#  FRAGMENTED DOCUMENT - PACKET BUNDLE',
      `#  Document      : ${doc.document_name}`,
      `#  File size     : ${doc.file_size} bytes`,
      `#  SHA-256       : ${doc.document_hash}`,
      `#  Signature     : ${doc.digital_signature}`,
      `#  Signed with   : RSA-2048 PSS + SHA-256, ${doc.sender_name}'s private key`,
      `#  Sender key    : ${doc.sender_fingerprint}`,
      `#  Recipient     : ${doc.receiver_name} <${doc.receiver_email}>`,
      `#  Packet size   : ${doc.packet_size} bytes`,
      `#  Total packets : ${total}`,
      '#',
      '#  The signature covers the WHOLE document, not the individual packets.',
      '#  Each packet carries its own SHA-256 checksum for transit integrity.',
      '#'.repeat(72),
      '',
      '',
    ].join('\n');

    const body = packets.map((p, i) => renderPacket(p, doc, i, total)).join('\n');

    const footer = [
      '#'.repeat(72),
      `#  ${total} packets, ${packets.reduce((s, p) => s + p.payload_length, 0)} payload bytes total`,
      `#  which is exactly the original file size of ${doc.file_size} bytes.`,
      '#'.repeat(72),
      '',
    ].join('\n');

    const name = doc.document_name.replace(/\.[^.]+$/, '');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}-packets.txt"`);
    return res.send(header + body + footer);
  } catch (err) {
    return next(err);
  }
});

/** A single packet as its own file. */
router.get('/:id/packets/:sequence/file', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user, { as: 'sender' });
    if (error) return res.status(error.code).json({ error: error.message });

    const packets = await pristinePackets(doc);
    const sequence = Number.parseInt(req.params.sequence, 10);
    const packet = packets.find((p) => p.sequence_number === sequence);
    if (!packet) return res.status(404).json({ error: `No packet ${req.params.sequence}` });

    const name = doc.document_name.replace(/\.[^.]+$/, '');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${name}-packet-${String(sequence).padStart(4, '0')}.txt"`,
    );
    return res.send(renderPacket(packet, doc, sequence - 1, packets.length));
  } catch (err) {
    return next(err);
  }
});

/**
 * One packet as sent, in both forms: the base64 payload the packet actually
 * carries, and that payload decoded back to readable bytes.
 *
 * Showing the two side by side is the clearest way to make the point that
 * base64 is reversible encoding, not encryption.
 */
router.get('/:id/packets/:sequence/content', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user, { as: 'sender' });
    if (error) return res.status(error.code).json({ error: error.message });

    const packets = await pristinePackets(doc);
    const sequence = Number.parseInt(req.params.sequence, 10);
    const packet = packets.find((p) => p.sequence_number === sequence);
    if (!packet) return res.status(404).json({ error: `No packet ${req.params.sequence}` });

    const raw = Buffer.from(packet.packet_data, 'base64');

    return res.json({
      totalPackets: packets.length,
      header: {
        packet_number: packet.packet_number,
        sequence_number: packet.sequence_number,
        source_user_id: packet.source_user_id,
        dest_user_id: packet.dest_user_id,
        payload_length: packet.payload_length,
        checksum: packet.checksum,
        more_fragments: packet.more_fragments,
        end_flag: packet.end_flag,
      },
      byteRange: {
        from: packet.byte_offset,
        to: packet.byte_offset + packet.payload_length - 1,
      },
      next: packet.end_flag === 1 ? null : packet.packet_number + 1,
      encodedBase64: packet.packet_data,
      decodedText: raw.toString('utf8'),
      decodedHex: raw.toString('hex').match(/.{1,2}/g)?.join(' ') ?? '',
      checksumRecomputed: sha256(raw),
    });
  } catch (err) {
    return next(err);
  }
});

/** Packet inspector: one packet's full header plus a hex preview of its payload. */
router.get('/:id/packets/:packetId', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user);
    if (error) return res.status(error.code).json({ error: error.message });

    const packet = await queryOne(
      'SELECT * FROM packets WHERE packet_id = ? AND document_id = ?',
      [req.params.packetId, doc.document_id],
    );
    if (!packet) return res.status(404).json({ error: 'Packet not found' });

    const raw = Buffer.from(packet.packet_data, 'base64');
    const actualChecksum = sha256(raw);

    return res.json({
      header: {
        packet_number: packet.packet_number,
        sequence_number: packet.sequence_number,
        source_user_id: packet.source_user_id,
        dest_user_id: packet.dest_user_id,
        payload_length: packet.payload_length,
        checksum: packet.checksum,
        more_fragments: packet.more_fragments,
        end_flag: packet.end_flag,
        timestamp: packet.timestamp,
        packet_status: packet.packet_status,
        attempt: packet.attempt,
      },
      byteRange: {
        from: (packet.sequence_number - 1) * doc.packet_size,
        to: (packet.sequence_number - 1) * doc.packet_size + packet.payload_length - 1,
      },
      // Proof the packet carries real document bytes, and proof the checksum
      // is really computed over them.
      payloadHexPreview: raw.subarray(0, 64).toString('hex').match(/.{1,2}/g)?.join(' ') ?? '',
      payloadAsciiPreview: raw.subarray(0, 64).toString('latin1').replace(/[^\x20-\x7e]/g, '.'),
      checksumRecomputed: actualChecksum,
      checksumValid: actualChecksum === packet.checksum,
    });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 * Modules 8 and 9 - reassembly and verification
 * ------------------------------------------------------------------ */

router.post('/:id/reassemble', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user, { as: 'receiver' });
    if (error) return res.status(error.code).json({ error: error.message });

    const result = await currentReassembly(doc);
    return res.json({
      complete: result.complete,
      totalPackets: result.totalPackets,
      receivedCount: result.receivedCount,
      validCount: result.validCount,
      duplicates: result.duplicates,
      corrupted: result.corrupted,
      missing: result.missing,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/verify', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user, { as: 'receiver' });
    if (error) return res.status(error.code).json({ error: error.message });

    const outcome = await reassembleAndVerify(doc, doc.sender_public_key);

    await execute(
      `UPDATE transmission_logs SET verification_status = ?
       WHERE document_id = ? ORDER BY log_id DESC LIMIT 1`,
      [outcome.verdict, doc.document_id],
    );

    return res.json({
      ...outcome,
      sender: { name: doc.sender_name, email: doc.sender_email, keyFingerprint: doc.sender_fingerprint },
      documentName: doc.document_name,
      signatureAlgorithm: 'RSA-2048 PSS with SHA-256',
    });
  } catch (err) {
    return next(err);
  }
});

/** Download is gated on verification - a tampered document is never served. */
router.get('/:id/download', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user, { as: 'receiver' });
    if (error) return res.status(error.code).json({ error: error.message });

    if (doc.status !== 'verified') {
      return res.status(409).json({
        error: `This document is "${doc.status}". Only a verified document can be downloaded.`,
      });
    }

    const buffer = await rebuildDocument(doc);
    if (!buffer) return res.status(409).json({ error: 'The document could not be reassembled' });

    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.document_name)}"`);
    return res.send(buffer);
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 * History
 * ------------------------------------------------------------------ */

const LIST_COLUMNS = `d.document_id, d.document_name, d.file_size, d.document_hash,
  d.status, d.packet_size, d.total_packets, d.created_at`;

router.get('/sent', async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT ${LIST_COLUMNS}, r.name AS receiver_name, r.email AS receiver_email
       FROM documents d JOIN users r ON r.id = d.receiver_id
       WHERE d.sender_id = ? AND d.document_name LIKE ?
       ORDER BY d.created_at DESC`,
      [req.user.id, `%${req.query.search ?? ''}%`],
    );
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.get('/inbox', async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT ${LIST_COLUMNS}, s.name AS sender_name, s.email AS sender_email,
              s.key_fingerprint AS sender_fingerprint
       FROM documents d JOIN users s ON s.id = d.sender_id
       WHERE d.receiver_id = ? AND d.document_name LIKE ?
       ORDER BY d.created_at DESC`,
      [req.user.id, `%${req.query.search ?? ''}%`],
    );
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const { doc, error } = await loadDocument(req.params.id, req.user);
    if (error) return res.status(error.code).json({ error: error.message });

    return res.json({
      documentId: doc.document_id,
      documentName: doc.document_name,
      mimeType: doc.mime_type,
      fileSize: doc.file_size,
      documentHash: doc.document_hash,
      receivedHash: doc.received_hash,
      digitalSignature: doc.digital_signature,
      packetSize: doc.packet_size,
      totalPackets: doc.total_packets,
      status: doc.status,
      createdAt: doc.created_at,
      sender: { id: doc.sender_id, name: doc.sender_name, email: doc.sender_email, keyFingerprint: doc.sender_fingerprint },
      receiver: { id: doc.receiver_id, name: doc.receiver_name, email: doc.receiver_email },
      role: doc.sender_id === req.user.id ? 'sender' : doc.receiver_id === req.user.id ? 'receiver' : 'admin',
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
