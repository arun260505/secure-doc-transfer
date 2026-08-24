/**
 * The transmission visualisation.
 *
 * Packets are polled from /stream. Whenever a packet moves from "sent" to a
 * settled outcome, a square is launched across the wire so the viewer sees
 * that packet's fate. Squares are colour-coded:
 *
 *   green  delivered      red  lost
 *   amber  corrupted      blue duplicate
 *
 * The receiver grid fills in as sequence numbers land - visibly out of order,
 * which is the whole point of packet switching.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Stat } from './ui.jsx';

const OUTCOME = {
  delivered: { colour: 'bg-emerald-500', label: 'Delivered' },
  corrupted: { colour: 'bg-amber-500', label: 'Corrupted' },
  duplicate: { colour: 'bg-sky-500', label: 'Duplicate' },
  lost: { colour: 'bg-rose-500', label: 'Lost' },
  sent: { colour: 'bg-slate-500', label: 'In flight' },
  created: { colour: 'bg-slate-700', label: 'Not sent' },
};

const FLIGHT_MS = 900;

export default function TransmissionCanvas({ packets, totalPackets, counts, onInspect }) {
  const [flights, setFlights] = useState([]);
  const previous = useRef(new Map());
  const flightId = useRef(0);

  // Launch a square for every packet that has just settled.
  useEffect(() => {
    const launched = [];

    for (const p of packets) {
      const before = previous.current.get(p.packet_id);
      const settledNow = p.packet_status !== 'sent' && p.packet_status !== 'created';
      const wasInFlight = before === 'sent' || before === undefined;

      if (settledNow && wasInFlight && before !== p.packet_status) {
        launched.push({
          key: `f${flightId.current++}`,
          seq: p.sequence_number,
          outcome: p.packet_status,
          lane: p.sequence_number % 12,
        });
      }
      previous.current.set(p.packet_id, p.packet_status);
    }

    if (launched.length === 0) return undefined;

    setFlights((current) => [...current, ...launched]);
    const keys = new Set(launched.map((f) => f.key));
    const timer = setTimeout(
      () => setFlights((current) => current.filter((f) => !keys.has(f.key))),
      FLIGHT_MS + 150,
    );
    return () => clearTimeout(timer);
  }, [packets]);

  /**
   * Receiver grid state per sequence number. A sequence is "arrived" as soon
   * as one intact copy of it has landed, whichever attempt it came from.
   */
  const grid = useMemo(() => {
    const state = new Map();
    for (let seq = 1; seq <= totalPackets; seq += 1) state.set(seq, 'created');

    for (const p of packets) {
      const seq = p.sequence_number;
      const current = state.get(seq);
      if (current === 'delivered') continue; // already have a good copy
      if (p.packet_status === 'delivered') state.set(seq, 'delivered');
      else if (p.packet_status === 'corrupted') state.set(seq, 'corrupted');
      else if (p.packet_status === 'lost' && current !== 'corrupted') state.set(seq, 'lost');
      else if (p.packet_status === 'sent' && current === 'created') state.set(seq, 'sent');
    }
    return state;
  }, [packets, totalPackets]);

  const arrived = [...grid.values()].filter((s) => s === 'delivered').length;

  /**
   * True arrival order, taken from received_at rather than row order - the
   * database returns packets sorted by sequence number, which would hide the
   * very thing this line exists to show.
   */
  const arrivalOrder = useMemo(
    () =>
      packets
        .filter((p) => p.packet_status === 'delivered' && p.received_at)
        .sort((a, b) => new Date(a.received_at) - new Date(b.received_at))
        .map((p) => p.sequence_number),
    [packets],
  );

  /** Sequence numbers the receiver is still waiting on. */
  const gaps = useMemo(
    () => [...grid.entries()].filter(([, status]) => status !== 'delivered').map(([seq]) => seq),
    [grid],
  );

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Stat label="Delivered" value={counts.delivered ?? 0} tone="green" />
        <Stat label="Lost" value={counts.lost ?? 0} tone="red" />
        <Stat label="Corrupted" value={counts.corrupted ?? 0} tone="amber" />
        <Stat label="Duplicates" value={counts.duplicate ?? 0} tone="blue" />
        <Stat label="Reassembled" value={`${arrived}/${totalPackets}`} />
      </div>

      {/* ---------------- the wire ---------------- */}
      <div className="relative overflow-hidden rounded-xl border border-edge bg-ink p-4">
        <div className="flex items-stretch gap-3">
          <Node label="Sender" sub="fragments + signs" />

          <div className="relative min-h-[170px] flex-1 rounded-lg border border-dashed border-edge/80 bg-panel/30">
            <div className="pointer-events-none absolute inset-x-3 top-1/2 h-px -translate-y-1/2 bg-edge" />
            <div className="absolute left-1/2 top-2 -translate-x-1/2 text-[10px] uppercase tracking-widest text-slate-600">
              simulated network
            </div>

            {flights.map((f) => (
              <div
                key={f.key}
                className={`absolute h-3.5 w-3.5 rounded-sm ${OUTCOME[f.outcome]?.colour ?? 'bg-slate-500'} ${
                  f.outcome === 'lost' ? 'animate-vanish' : 'animate-travel'
                }`}
                style={{
                  top: `${18 + f.lane * 11}px`,
                  animationDuration: `${FLIGHT_MS}ms`,
                }}
                title={`Packet ${f.seq} — ${OUTCOME[f.outcome]?.label}`}
              />
            ))}
          </div>

          <Node label="Receiver" sub="checks + reassembles" />
        </div>
      </div>

      {/* ---------------- receiver grid ---------------- */}
      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-slate-300">
            Receiver buffer — one square per sequence number
          </h3>
          <Legend />
        </div>

        <div className="flex flex-wrap gap-1 rounded-xl border border-edge bg-ink p-3">
          {[...grid.entries()].map(([seq, status]) => (
            <button
              key={seq}
              type="button"
              onClick={() => onInspect?.(seq)}
              title={`Packet ${seq} — ${OUTCOME[status]?.label ?? status}`}
              className={`h-5 w-5 rounded-sm text-[9px] font-medium text-black/70 transition hover:ring-2 hover:ring-sky-400 ${
                OUTCOME[status]?.colour ?? 'bg-slate-700'
              } ${status === 'lost' || status === 'corrupted' ? 'animate-gap' : ''}`}
            >
              {totalPackets <= 64 ? seq : ''}
            </button>
          ))}
        </div>

        {arrivalOrder.length > 0 && (
          <p className="mt-2 font-mono text-xs text-slate-500">
            arrival order: {arrivalOrder.slice(0, 24).join(', ')}
            {arrivalOrder.length > 24 ? ' …' : ''}
          </p>
        )}

        {gaps.length > 0 && (
          <p className="mt-1 text-xs text-amber-400">
            waiting on {gaps.length} packet{gaps.length === 1 ? '' : 's'}:{' '}
            <span className="font-mono">
              {gaps.slice(0, 24).join(', ')}
              {gaps.length > 24 ? ` … and ${gaps.length - 24} more` : ''}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}

function Node({ label, sub }) {
  return (
    <div className="flex w-28 shrink-0 flex-col items-center justify-center rounded-lg border border-edge bg-panel px-2 py-4 text-center">
      <div className="mb-1 h-8 w-8 rounded-full border-2 border-sky-500/70 bg-sky-500/10" />
      <div className="text-sm font-medium text-slate-200">{label}</div>
      <div className="text-[10px] leading-tight text-slate-500">{sub}</div>
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-3 text-xs text-slate-400">
      {['delivered', 'lost', 'corrupted', 'duplicate', 'created'].map((k) => (
        <span key={k} className="flex items-center gap-1.5">
          <span className={`h-2.5 w-2.5 rounded-sm ${OUTCOME[k].colour}`} />
          {OUTCOME[k].label}
        </span>
      ))}
    </div>
  );
}
