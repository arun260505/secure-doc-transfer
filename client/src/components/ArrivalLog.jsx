/**
 * Receiver-side arrival log.
 *
 * Every copy that reached the receiver, in the order it actually landed,
 * timed to the millisecond. The sequence numbers running non-monotonically
 * down the column is the plainest possible evidence that packets travelled
 * independently and arrived out of order.
 *
 * Ordering comes from packets.received_at, which is written at the moment an
 * arrival is recorded. Sorting by database id or by sequence number would
 * show poll batches rather than true arrival order.
 */

import { useEffect, useMemo, useRef } from 'react';
import { Panel } from './ui.jsx';

const OUTCOME = {
  delivered: { dot: 'bg-emerald-500', text: 'text-emerald-300', note: 'checksum ok' },
  corrupted: { dot: 'bg-amber-500', text: 'text-amber-300', note: 'checksum FAILED — discarded' },
  duplicate: { dot: 'bg-sky-500', text: 'text-sky-300', note: 'duplicate — already held' },
};

export default function ArrivalLog({ packets, totalPackets }) {
  const bottom = useRef(null);

  const arrivals = useMemo(
    () =>
      packets
        .filter((p) => p.received_at)
        .sort((a, b) => new Date(a.received_at) - new Date(b.received_at)),
    [packets],
  );

  // Follow the tail while packets are still landing.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [arrivals.length]);

  const first = arrivals[0] ? new Date(arrivals[0].received_at).getTime() : 0;

  /** Is this sequence number lower than one that already arrived? */
  const outOfOrder = useMemo(() => {
    const flags = new Set();
    let highest = 0;
    for (const p of arrivals) {
      if (p.sequence_number < highest) flags.add(p.packet_id);
      else highest = p.sequence_number;
    }
    return flags;
  }, [arrivals]);

  return (
    <Panel
      title="Arrival log"
      subtitle="Every packet that reached the receiver, in the order it actually landed"
      right={
        <span className="text-sm text-slate-400">
          {arrivals.length} arrival{arrivals.length === 1 ? '' : 's'}
          {outOfOrder.size > 0 && (
            <span className="ml-2 text-amber-400">· {outOfOrder.size} out of order</span>
          )}
        </span>
      }
    >
      {arrivals.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">Nothing has arrived yet.</p>
      ) : (
        <>
          <div className="max-h-80 overflow-y-auto rounded-lg border border-edge bg-ink">
            <table className="w-full font-mono text-xs">
              <thead className="sticky top-0 bg-ink">
                <tr className="text-left text-[10px] uppercase tracking-wide text-slate-600">
                  <th className="px-3 py-2 font-medium">t+</th>
                  <th className="px-3 py-2 font-medium">clock</th>
                  <th className="px-3 py-2 font-medium">packet</th>
                  <th className="px-3 py-2 font-medium">try</th>
                  <th className="px-3 py-2 font-medium">outcome</th>
                </tr>
              </thead>
              <tbody>
                {arrivals.map((p) => {
                  const style = OUTCOME[p.packet_status] ?? OUTCOME.delivered;
                  const at = new Date(p.received_at);
                  return (
                    <tr key={p.packet_id} className="border-t border-edge/50">
                      <td className="px-3 py-1.5 tabular-nums text-slate-500">
                        {((at.getTime() - first) / 1000).toFixed(3)}s
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-slate-500">
                        {at.toLocaleTimeString([], { hour12: false })}.
                        {String(at.getMilliseconds()).padStart(3, '0')}
                      </td>
                      <td className="px-3 py-1.5">
                        <span className="tabular-nums text-slate-200">
                          {String(p.sequence_number).padStart(3, ' ')}
                        </span>
                        {outOfOrder.has(p.packet_id) && (
                          <span className="ml-2 text-[10px] text-amber-400">↓ out of order</span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-slate-500">{p.attempt}</td>
                      <td className={`px-3 py-1.5 ${style.text}`}>
                        <span className={`mr-2 inline-block h-2 w-2 rounded-sm ${style.dot}`} />
                        {style.note}
                      </td>
                    </tr>
                  );
                })}
                <tr ref={bottom} />
              </tbody>
            </table>
          </div>

          <p className="mt-3 text-sm text-slate-400">
            Sequence numbers do not run 1, 2, 3… because each packet was given its own delay and
            travelled independently — exactly as packets do on a real network. The receiver puts them back
            in order using the sequence number in each header, not the order they turned up in.
          </p>
        </>
      )}
    </Panel>
  );
}
