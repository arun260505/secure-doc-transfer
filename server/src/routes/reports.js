/**
 * Module 10 - the four reports doc.txt asks for:
 *   transmission report, verification report, packet log, failed packet report.
 */

import express from 'express';
import { query, queryOne } from '../db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();
router.use(requireAuth);

/** Restrict non-admins to documents they sent or received. */
function scope(user) {
  return user.role === 'admin'
    ? { clause: '1 = 1', params: [] }
    : { clause: '(d.sender_id = ? OR d.receiver_id = ?)', params: [user.id, user.id] };
}

/** Transmission report - one row per transmission, with the packet statistics. */
router.get('/transmission', async (req, res, next) => {
  try {
    const { clause, params } = scope(req.user);
    const rows = await query(
      `SELECT t.*, d.document_name, d.total_packets, d.packet_size, d.status AS document_status,
              s.name AS sender_name, r.name AS receiver_name
       FROM transmission_logs t
       JOIN documents d ON d.document_id = t.document_id
       JOIN users s ON s.id = t.sender_id
       JOIN users r ON r.id = t.receiver_id
       WHERE ${clause}
       ORDER BY t.log_id DESC`,
      params,
    );

    return res.json(rows.map((r) => ({
      ...r,
      conditions: r.conditions_json ? JSON.parse(r.conditions_json) : null,
      lossPercent: r.packets_sent ? +((r.packets_lost / r.packets_sent) * 100).toFixed(1) : 0,
    })));
  } catch (err) {
    return next(err);
  }
});

/** Verification report - the cryptographic outcome per document. */
router.get('/verification', async (req, res, next) => {
  try {
    const { clause, params } = scope(req.user);
    const rows = await query(
      `SELECT d.document_id, d.document_name, d.document_hash, d.received_hash, d.status,
              d.total_packets, d.created_at,
              s.name AS sender_name, s.key_fingerprint AS sender_fingerprint,
              r.name AS receiver_name
       FROM documents d
       JOIN users s ON s.id = d.sender_id
       JOIN users r ON r.id = d.receiver_id
       WHERE ${clause} AND d.status IN ('verified','tampered','incomplete','failed')
       ORDER BY d.document_id DESC`,
      params,
    );

    return res.json(rows.map((r) => ({
      ...r,
      hashesMatch: r.received_hash ? r.received_hash === r.document_hash : null,
      verdict:
        r.status === 'verified' ? 'Document Verified'
        : r.status === 'tampered' ? 'Document Tampered'
        : r.status === 'incomplete' ? 'Incomplete Transmission'
        : 'Failed',
    })));
  } catch (err) {
    return next(err);
  }
});

/** Packet log - every transmitted copy of every packet for one document. */
router.get('/packets/:documentId', async (req, res, next) => {
  try {
    const doc = await queryOne(
      'SELECT document_id, sender_id, receiver_id, document_name, packet_size FROM documents WHERE document_id = ?',
      [req.params.documentId],
    );
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const allowed = req.user.role === 'admin' || doc.sender_id === req.user.id || doc.receiver_id === req.user.id;
    if (!allowed) return res.status(403).json({ error: 'This document was not sent by or to you' });

    const rows = await query(
      `SELECT packet_id, packet_number, sequence_number, source_user_id, dest_user_id,
              payload_length, checksum, more_fragments, end_flag, packet_status, attempt, timestamp
       FROM packets WHERE document_id = ?
       ORDER BY attempt, sequence_number`,
      [doc.document_id],
    );

    return res.json({ document: doc, packets: rows });
  } catch (err) {
    return next(err);
  }
});

/** Failed packet report - everything that was lost, corrupted or duplicated. */
router.get('/failed-packets', async (req, res, next) => {
  try {
    const { clause, params } = scope(req.user);
    const rows = await query(
      `SELECT p.packet_id, p.document_id, p.sequence_number, p.packet_status, p.attempt,
              p.payload_length, p.timestamp, d.document_name,
              s.name AS sender_name, r.name AS receiver_name
       FROM packets p
       JOIN documents d ON d.document_id = p.document_id
       JOIN users s ON s.id = d.sender_id
       JOIN users r ON r.id = d.receiver_id
       WHERE ${clause} AND p.packet_status IN ('lost','corrupted','duplicate')
       ORDER BY p.packet_id DESC
       LIMIT 500`,
      params,
    );
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

export default router;
