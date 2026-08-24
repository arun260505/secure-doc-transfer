/**
 * Demonstration hook.
 *
 * Tampering has to be triggerable on demand, otherwise the most important
 * scenario in the project cannot be shown reliably. This endpoint modifies a
 * delivered packet AND recomputes its checksum, so the packet-level integrity
 * check passes and only the RSA signature catches the change.
 *
 * That is the point being made: a checksum protects against accidents, a
 * signature protects against an adversary.
 */

import express from 'express';
import { query, queryOne, execute } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { sha256 } from '../core/crypto.js';

const router = express.Router();
router.use(requireAuth);

router.post('/tamper/:documentId', async (req, res, next) => {
  try {
    const doc = await queryOne(
      'SELECT document_id, sender_id, receiver_id, total_packets FROM documents WHERE document_id = ?',
      [req.params.documentId],
    );
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const allowed = req.user.role === 'admin' || doc.sender_id === req.user.id || doc.receiver_id === req.user.id;
    if (!allowed) return res.status(403).json({ error: 'This document was not sent by or to you' });

    // Pick the middle delivered packet. The offset is chosen in JS rather
    // than with `LIMIT 1 OFFSET ?` - MySQL prepared statements reject a bound
    // parameter there.
    const delivered = await query(
      `SELECT packet_id, sequence_number, packet_data FROM packets
       WHERE document_id = ? AND packet_status = 'delivered'
       ORDER BY sequence_number`,
      [doc.document_id],
    );
    if (delivered.length === 0) {
      return res.status(409).json({ error: 'No delivered packet to tamper with yet' });
    }
    const target = delivered[Math.floor((delivered.length - 1) / 2)];

    const raw = Buffer.from(target.packet_data, 'base64');
    const forged = Buffer.from(raw);
    const injected = Buffer.from(req.body?.text ?? 'TAMPERED BY ATTACKER', 'utf8');
    injected.copy(forged, 0, 0, Math.min(injected.length, forged.length));

    // The attacker also fixes the checksum, defeating the packet-level check.
    await execute(
      'UPDATE packets SET packet_data = ?, checksum = ? WHERE packet_id = ?',
      [forged.toString('base64'), sha256(forged), target.packet_id],
    );

    return res.json({
      tamperedPacket: target.sequence_number,
      packetId: target.packet_id,
      checksumRecomputedByAttacker: true,
      note:
        'The packet checksum still passes - the attacker recomputed it. ' +
        'Reassemble and verify: the digital signature is what will catch this.',
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
