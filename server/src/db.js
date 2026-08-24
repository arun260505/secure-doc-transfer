/**
 * MySQL connection pool + small query helpers.
 */

import mysql from 'mysql2/promise';
import { config } from './config.js';

export const pool = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 10,
  // Packet payloads are base64 LONGTEXT; keep the client-side limit generous.
  maxPreparedStatements: 200,
});

/** Run a query, return the rows. */
export async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

/** Run a query, return the first row or null. */
export async function queryOne(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] ?? null;
}

/** Run an INSERT/UPDATE/DELETE, return the result metadata. */
export async function execute(sql, params = []) {
  const [result] = await pool.execute(sql, params);
  return result;
}

/**
 * Bulk insert. mysql2's execute() does not accept nested arrays, so this uses
 * query() with the `?` placeholder form - required for inserting hundreds of
 * packet rows in one statement.
 */
export async function bulkInsert(sql, rows) {
  const [result] = await pool.query(sql, [rows]);
  return result;
}

export async function healthcheck() {
  const row = await queryOne('SELECT 1 AS ok');
  return row?.ok === 1;
}
