/**
 * core/simulator.js
 *
 * Models an unreliable network. Each packet is scheduled on its own timer,
 * so out-of-order arrival is an emergent consequence of independent delays
 * rather than an array being shuffled - which is the same reason real
 * packets arrive out of order.
 *
 * doc.txt asks for: independent travel, out-of-order arrival, delay, loss,
 * duplication and corruption. All six are here.
 *
 * Honest labelling: this is a simulated network layer inside one process.
 * No IP packets are involved.
 */

export const DEFAULT_CONDITIONS = {
  lossRate: 0, // 0..1  packet never arrives
  corruptionRate: 0, // 0..1  one payload byte is flipped
  duplicationRate: 0, // 0..1  packet arrives twice
  reorder: true, // random jitter, so arrival order varies
  baseDelayMs: 20, // fixed per-packet transmission time
  maxJitterMs: 800, // upper bound on the random component
  speed: 1, // 1 = real time, 0.25 = quarter speed (easier to watch)
};

export const PACKET_STATUS = {
  CREATED: 'created',
  SENT: 'sent',
  IN_TRANSIT: 'in_transit',
  DELIVERED: 'delivered',
  LOST: 'lost',
  CORRUPTED: 'corrupted',
  DUPLICATE: 'duplicate',
  RETRANSMITTED: 'retransmitted',
};

/**
 * Flip one bit in a random byte of the payload.
 *
 * Applied to the raw bytes then re-encoded, so the packet still decodes
 * cleanly as base64 and the checksum - not the decoder - is what catches it.
 */
function corruptPayload(base64Payload) {
  const raw = Buffer.from(base64Payload, 'base64');
  if (raw.length === 0) return base64Payload;
  const copy = Buffer.from(raw);
  const index = Math.floor(Math.random() * copy.length);
  copy[index] ^= 0b0000_0001;
  return copy.toString('base64');
}

/**
 * Decide the fate of a single packet.
 *
 * Corruption is evaluated BEFORE duplication so that a duplicated corrupt
 * packet stays corrupt in both copies - which is what would actually happen.
 */
function rollFate(packet, cond) {
  if (Math.random() < cond.lossRate) {
    return { outcome: 'lost', deliveries: [] };
  }

  const corrupt = Math.random() < cond.corruptionRate;
  const payload = corrupt ? corruptPayload(packet.packet_data) : packet.packet_data;
  const deliveries = [{ payload, corrupt, isDuplicate: false }];

  if (Math.random() < cond.duplicationRate) {
    deliveries.push({ payload, corrupt, isDuplicate: true });
  }

  return { outcome: corrupt ? 'corrupted' : 'delivered', deliveries };
}

function arrivalDelay(cond) {
  const jitter = cond.reorder ? Math.random() * cond.maxJitterMs : 0;
  return (cond.baseDelayMs + jitter) / Math.max(cond.speed, 0.01);
}

/**
 * Transmit a set of packets.
 *
 * @param {Array<object>} packets   packets to send (all, or a retransmit subset)
 * @param {object} conditions       partial DEFAULT_CONDITIONS override
 * @param {object} hooks
 *        onSend(packet)                       - packet leaves the sender
 *        onArrive(packet, delivery, atMs)     - a copy reaches the receiver
 *        onLost(packet)                       - dropped in transit
 *
 * onArrive and onLost may return a promise; the returned promise does not
 * settle until every one of them has. Callers persist arrivals from inside
 * these hooks, so resolving early would let a caller read the database before
 * the last few writes had landed.
 *
 * @returns {Promise<object>} statistics for the transmission log
 */
export function transmit(packets, conditions = {}, hooks = {}) {
  const cond = { ...DEFAULT_CONDITIONS, ...conditions };
  const { onSend = () => {}, onArrive = () => {}, onLost = () => {} } = hooks;

  const stats = { sent: 0, delivered: 0, lost: 0, corrupted: 0, duplicated: 0 };
  const pending = [];

  for (const packet of packets) {
    stats.sent += 1;
    onSend(packet);

    const { outcome, deliveries } = rollFate(packet, cond);

    if (outcome === 'lost') {
      stats.lost += 1;
      const delay = arrivalDelay(cond);
      pending.push(
        new Promise((resolve, reject) =>
          setTimeout(() => Promise.resolve(onLost(packet)).then(resolve, reject), delay),
        ),
      );
      continue;
    }

    if (outcome === 'corrupted') stats.corrupted += 1;

    for (const delivery of deliveries) {
      if (delivery.isDuplicate) stats.duplicated += 1;
      else stats.delivered += 1;

      // Each copy gets its own delay - duplicates do not arrive together.
      const delay = arrivalDelay(cond);
      pending.push(
        new Promise((resolve, reject) =>
          setTimeout(() => Promise.resolve(onArrive(packet, delivery, delay)).then(resolve, reject), delay),
        ),
      );
    }
  }

  return Promise.all(pending).then(() => stats);
}

/** Merge two transmission stat objects (used across retransmission rounds). */
export function mergeStats(a, b) {
  return {
    sent: a.sent + b.sent,
    delivered: a.delivered + b.delivered,
    lost: a.lost + b.lost,
    corrupted: a.corrupted + b.corrupted,
    duplicated: a.duplicated + b.duplicated,
  };
}
