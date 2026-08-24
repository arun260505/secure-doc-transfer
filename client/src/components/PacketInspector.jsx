/**
 * Packet inspector.
 *
 * Shows the ten header fields from doc.txt plus a hex dump of the payload and
 * the byte range it occupies in the original file. This is what makes the
 * fragmentation checkable rather than merely animated: the bytes shown here
 * really are that slice of the document.
 */

import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Alert, Spinner } from './ui.jsx';

export default function PacketInspector({ documentId, packetId, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError('');

    api
      .get(`/documents/${documentId}/packets/${packetId}`)
      .then((d) => !cancelled && setData(d))
      .catch((e) => !cancelled && setError(e.message));

    return () => {
      cancelled = true;
    };
  }, [documentId, packetId]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-edge bg-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <header className="flex items-center justify-between border-b border-edge px-5 py-3">
          <h2 className="font-semibold text-slate-100">
            Packet inspector{data ? ` — sequence ${data.header.sequence_number}` : ''}
          </h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-200" aria-label="Close">
            ✕
          </button>
        </header>

        <div className="space-y-4 p-5">
          {error && <Alert>{error}</Alert>}
          {!data && !error && <Spinner label="Loading packet…" />}

          {data && (
            <>
              <div>
                <h3 className="mb-2 text-xs uppercase tracking-wide text-slate-500">Header</h3>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 font-mono text-xs">
                  <Row k="packet_number" v={data.header.packet_number} />
                  <Row k="sequence_number" v={data.header.sequence_number} />
                  <Row k="source_user_id" v={data.header.source_user_id} />
                  <Row k="dest_user_id" v={data.header.dest_user_id} />
                  <Row k="payload_length" v={`${data.header.payload_length} bytes`} />
                  <Row k="more_fragments" v={data.header.more_fragments} />
                  <Row k="end_flag" v={data.header.end_flag} />
                  <Row k="attempt" v={data.header.attempt} />
                  <Row k="packet_status" v={data.header.packet_status} />
                  <Row k="timestamp" v={new Date(data.header.timestamp).toLocaleTimeString()} />
                </dl>
              </div>

              <div>
                <h3 className="mb-1 text-xs uppercase tracking-wide text-slate-500">
                  Byte range within the original document
                </h3>
                <p className="font-mono text-sm text-sky-300">
                  {data.byteRange.from.toLocaleString()} – {data.byteRange.to.toLocaleString()}
                </p>
              </div>

              <div>
                <h3 className="mb-1 text-xs uppercase tracking-wide text-slate-500">
                  Payload — first 64 bytes
                </h3>
                <pre className="overflow-x-auto rounded-lg border border-edge bg-ink p-3 font-mono text-[11px] leading-relaxed text-slate-300">
{data.payloadHexPreview}
                </pre>
                <pre className="mt-2 overflow-x-auto rounded-lg border border-edge bg-ink p-3 font-mono text-[11px] text-slate-400">
{data.payloadAsciiPreview}
                </pre>
              </div>

              <div>
                <h3 className="mb-1 text-xs uppercase tracking-wide text-slate-500">
                  SHA-256 checksum
                </h3>
                <div className="space-y-1 font-mono text-[11px]">
                  <div className="break-all text-slate-300">
                    <span className="text-slate-500">header: </span>
                    {data.header.checksum}
                  </div>
                  <div className="break-all text-slate-300">
                    <span className="text-slate-500">recomputed: </span>
                    {data.checksumRecomputed}
                  </div>
                </div>
                <div className="mt-2">
                  {data.checksumValid ? (
                    <Alert kind="success">
                      Checksum matches — this packet&apos;s payload is exactly what the sender put in it.
                    </Alert>
                  ) : (
                    <Alert kind="warn">
                      Checksum does not match — these bytes changed in transit. The receiver discards this
                      copy and asks for it again.
                    </Alert>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ k, v }) {
  return (
    <>
      <dt className="text-slate-500">{k}</dt>
      <dd className="text-slate-200">{String(v)}</dd>
    </>
  );
}
