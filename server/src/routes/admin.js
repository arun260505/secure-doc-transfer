/**
 * Admin role from doc.txt: manage users, view transmission and packet logs,
 * view verification reports, monitor failed verifications.
 */

import express from 'express';
import { query, queryOne, execute } from '../db.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = express.Router();
router.use(requireAuth, requireAdmin);

router.get('/users', async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT u.id, u.name, u.email, u.role, u.key_fingerprint, u.created_at,
              (SELECT COUNT(*) FROM documents WHERE sender_id = u.id)   AS documents_sent,
              (SELECT COUNT(*) FROM documents WHERE receiver_id = u.id) AS documents_received
       FROM users u ORDER BY u.id`,
    );
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

router.patch('/users/:id/role', async (req, res, next) => {
  try {
    const { role } = req.body ?? {};
    if (!['user', 'admin'].includes(role)) {
      return res.status(400).json({ error: 'Role must be "user" or "admin"' });
    }
    if (Number(req.params.id) === req.user.id) {
      return res.status(400).json({ error: 'You cannot change your own role' });
    }

    const user = await queryOne('SELECT id FROM users WHERE id = ?', [req.params.id]);
    if (!user) return res.status(404).json({ error: 'User not found' });

    await execute('UPDATE users SET role = ? WHERE id = ?', [role, req.params.id]);
    return res.json({ id: Number(req.params.id), role });
  } catch (err) {
    return next(err);
  }
});

/** Every document in the system, whoever sent it. */
router.get('/documents', async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT d.document_id, d.document_name, d.file_size, d.status, d.total_packets,
              d.packet_size, d.document_hash, d.received_hash, d.created_at,
              s.name AS sender_name, r.name AS receiver_name
       FROM documents d
       JOIN users s ON s.id = d.sender_id
       JOIN users r ON r.id = d.receiver_id
       ORDER BY d.document_id DESC`,
    );
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/** Failed verifications - the ones worth investigating. */
router.get('/failed-verifications', async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT d.document_id, d.document_name, d.status, d.document_hash, d.received_hash,
              d.total_packets, d.created_at,
              s.name AS sender_name, s.email AS sender_email,
              r.name AS receiver_name, r.email AS receiver_email
       FROM documents d
       JOIN users s ON s.id = d.sender_id
       JOIN users r ON r.id = d.receiver_id
       WHERE d.status IN ('tampered','incomplete','failed')
       ORDER BY d.document_id DESC`,
    );
    return res.json(rows);
  } catch (err) {
    return next(err);
  }
});

/** Headline numbers for the dashboard. */
router.get('/stats', async (req, res, next) => {
  try {
    const [users] = await query('SELECT COUNT(*) AS n FROM users');
    const [documents] = await query('SELECT COUNT(*) AS n FROM documents');
    const byStatus = await query('SELECT status, COUNT(*) AS n FROM documents GROUP BY status');
    const [packets] = await query('SELECT COUNT(*) AS n FROM packets');
    const [totals] = await query(
      `SELECT COALESCE(SUM(packets_sent),0) AS sent, COALESCE(SUM(packets_lost),0) AS lost,
              COALESCE(SUM(packets_corrupted),0) AS corrupted,
              COALESCE(SUM(packets_duplicated),0) AS duplicated,
              COALESCE(SUM(packets_retransmitted),0) AS retransmitted
       FROM transmission_logs`,
    );

    return res.json({
      users: users.n,
      documents: documents.n,
      packets: packets.n,
      documentsByStatus: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
      packetTotals: totals,
      lossPercent: totals.sent ? +((totals.lost / totals.sent) * 100).toFixed(1) : 0,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
