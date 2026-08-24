/**
 * Module 8 made visible.
 *
 * Reassembly is a single API call, so without something like this it is the
 * step with the least screen presence relative to its importance. Here the
 * shuffled arrival order sits beside the sorted buffer, and the sorted side
 * fills in one slot at a time when reassembly runs - so the reordering is
 * something you watch rather than something you are told happened.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Panel, Stat } from './ui.jsx';

const STEP_MS = 12; // per slot; a 125-packet document sorts in about 1.5s

export default function ReassemblyView({ packets, totalPackets, onReassemble, busy, result }) {
  const [filled, setFilled] = useState(0);
  const [running, setRunning] = useState(false);
  const timer = useRef(null);

  /** Sequence numbers in the order they actually landed. */
  const arrivalOrder = useMemo(
    () =>
      packets
        .filter((p) => p.received_at && p.packet_status === 'delivered')
        .sort((a, b) => new Date(a.received_at) - new Date(b.received_at))
        .map((p) => p.sequence_number),
    [packets],
  );

  /** Which sequence numbers the receiver actually holds an intact copy of. */
  const held = useMemo(() => new Set(arrivalOrder), [arrivalOrder]);

  useEffect(() => () => clearInterval(timer.current), []);

  async function handleClick() {
    setFilled(0);
    setRunning(true);
    clearInterval(timer.current);

    // Fill the sorted buffer slot by slot while the request is in flight.
    timer.current = setInterval(() => {
      setFilled((n) => {
        if (n >= totalPackets) {
          clearInterval(timer.current);
          setRunning(false);
          return n;
        }
        return n + 1;
      });
    }, STEP_MS);

    await onReassemble();
  }

  const missing = result?.missing ?? [];

  return (
    <Panel
      title="Reassembly"
      subtitle="Module 8 — sort by sequence number, then merge the payloads back into one file"
      right={
        <Button onClick={handleClick} disabled={busy || running}>
          {running ? 'Sorting…' : busy ? 'Reassembling…' : 'Reassemble packets'}
        </Button>
      }
    >
      <div className="space-y-5">
        <div className="grid gap-4 md:grid-cols-2">
          {/* ---- as received ---- */}
          <div>
            <h4 className="mb-2 text-xs uppercase tracking-wide text-slate-500">
              As received — arrival order
            </h4>
            <div className="flex max-h-48 flex-wrap gap-1 overflow-y-auto rounded-lg border border-edge bg-ink p-3">
              {arrivalOrder.length === 0 ? (
                <span className="text-xs text-slate-600">nothing yet</span>
              ) : (
                arrivalOrder.map((seq, i) => (
                  <span
                    key={`${seq}-${i}`}
                    className="rounded bg-slate-700/70 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-300"
                  >
                    {seq}
                  </span>
                ))
              )}
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              Scrambled — each packet took its own path and its own delay.
            </p>
          </div>

          {/* ---- after reassembly ---- */}
          <div>
            <h4 className="mb-2 text-xs uppercase tracking-wide text-slate-500">
              After reassembly — sequence order
            </h4>
            <div className="flex max-h-48 flex-wrap gap-1 overflow-y-auto rounded-lg border border-edge bg-ink p-3">
              {Array.from({ length: totalPackets }, (_, i) => i + 1).map((seq) => {
                const shown = seq <= filled;
                const have = held.has(seq);
                return (
                  <span
                    key={seq}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums transition-all duration-200 ${
                      !shown
                        ? 'bg-slate-800/60 text-slate-700'
                        : have
                          ? 'bg-emerald-600/80 text-white'
                          : 'bg-rose-600/80 text-white'
                    }`}
                  >
                    {seq}
                  </span>
                );
              })}
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              Ordered by the sequence number in each packet header.
            </p>
          </div>
        </div>

        {result && (
          <>
            <div className="grid gap-3 sm:grid-cols-5">
              <Stat label="Expected" value={result.totalPackets} />
              <Stat label="Copies received" value={result.receivedCount} />
              <Stat label="Usable" value={result.validCount} tone="green" />
              <Stat label="Duplicates" value={result.duplicates.length} tone="blue" />
              <Stat
                label="Missing"
                value={missing.length}
                tone={missing.length ? 'red' : 'green'}
              />
            </div>

            {result.complete ? (
              <p className="rounded-lg border border-emerald-800 bg-emerald-950/50 px-4 py-3 text-sm text-emerald-200">
                Every sequence number from 1 to {result.totalPackets} is present and passed its checksum.
                The payloads have been concatenated in order — the original bytes are back.
              </p>
            ) : (
              <div className="rounded-lg border border-amber-800 bg-amber-950/50 px-4 py-3 text-sm text-amber-200">
                <strong>Waiting on {missing.length} packet{missing.length === 1 ? '' : 's'}:</strong>{' '}
                <span className="font-mono">
                  {missing.slice(0, 30).join(', ')}
                  {missing.length > 30 ? ` … and ${missing.length - 30} more` : ''}
                </span>
                <p className="mt-1.5 text-amber-300/80">
                  A packet that failed its checksum counts as missing too — a damaged copy is no more
                  usable than one that never arrived.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
