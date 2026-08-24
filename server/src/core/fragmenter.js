/**
 * core/fragmenter.js
 *
 * Splits a document into packets. This is application-layer fragmentation
 * that mirrors IPv4 semantics (a More-Fragments flag, an ordering key, a
 * per-fragment integrity check) - it is not IP-layer fragmentation, which
 * happens in the kernel and is out of reach from Node.
 *
 * Header fields are exactly the ones listed in doc.txt.
 */

import { packetChecksum } from './crypto.js';

export const DEFAULT_PACKET_SIZE = 1024;

/**
 * @param {Buffer} fileBuffer     the whole document
 * @param {object} meta           { sourceUserId, destUserId, packetSize }
 * @returns {Array<object>}       packets in original order
 */
export function fragment(fileBuffer, { sourceUserId, destUserId, packetSize = DEFAULT_PACKET_SIZE } = {}) {
  if (!Buffer.isBuffer(fileBuffer)) throw new TypeError('fragment() expects a Buffer');
  if (fileBuffer.length === 0) throw new Error('Cannot fragment an empty document');
  if (packetSize < 64) throw new Error('Packet size must be at least 64 bytes');

  const totalPackets = Math.ceil(fileBuffer.length / packetSize);
  const packets = [];

  for (let i = 0; i < totalPackets; i += 1) {
    const start = i * packetSize;
    const chunk = fileBuffer.subarray(start, Math.min(start + packetSize, fileBuffer.length));
    const isLast = i === totalPackets - 1;

    packets.push({
      packet_number: i + 1,
      sequence_number: i + 1, // ordering key used at reassembly
      source_user_id: sourceUserId,
      dest_user_id: destUserId,
      payload_length: chunk.length, // bytes BEFORE base64 encoding
      packet_data: chunk.toString('base64'),
      checksum: packetChecksum(chunk), // over the RAW bytes
      more_fragments: isLast ? 0 : 1, // mirrors the IPv4 MF flag
      end_flag: isLast ? 1 : 0,
      byte_offset: start, // not stored; useful for the packet inspector
    });
  }

  return packets;
}

/** Total packet count for a given file size, without building the packets. */
export function countPackets(fileSize, packetSize = DEFAULT_PACKET_SIZE) {
  return Math.ceil(fileSize / packetSize);
}

/**
 * Sum of payload_length across packets. Displayed next to the original file
 * size in the UI so the split is verifiable rather than merely animated.
 */
export function totalPayloadBytes(packets) {
  return packets.reduce((sum, p) => sum + p.payload_length, 0);
}
