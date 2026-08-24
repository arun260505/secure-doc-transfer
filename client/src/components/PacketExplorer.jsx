/**
 * Sender-side view of the fragmented document.
 *
 * Lets the sender open any packet, read its header, see the More-Fragments
 * flag and which packet comes next, and download either that one packet or
 * the whole bundle as text files.
 *
 * The encoded / decoded toggle exists to make one point precisely: the
 * payload a packet carries is base64, which looks unreadable but is plain
 * ENCODING. One click turns it back into the document's text. Nothing in this
 * project encrypts the payload - integrity and authenticity are provided by
 * the checksum and the signature, not confidentiality.
 */

import { useEffect, useState } from 'react';
import { api, tokenStore } from '../api.js';
import { Alert, Button, Panel, Spinner } from './ui.jsx';

export default function PacketExplorer({ documentId, totalPackets, packetSize }) {
  const [sequence, setSequence] = useState(1);
  const [packet, setPacket] = useState(null);
  const [view, setView] = useState('encoded');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setPacket(null);
    setError('');

    api
      .get(`/documents/${documentId}/packets/${sequence}/content`)
      .then((d) => !cancelled && setPacket(d))
      .catch((e) => !cancelled && setError(e.message));

    return () => {
      cancelled = true;
    };
  }, [documentId, sequence]);

  /**
   * Downloads go through fetch rather than a plain link so the Authorization
   * header is sent - these routes are sender-only.
   */
  async function downloadFile(path, fallbackName) {
    setError('');
    try {
      const res = await fetch(`/api${path}`, {
        headers: { Authorization: `Bearer ${tokenStore.get()}` },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `Download failed (${res.status})`);
      }

      const disposition = res.headers.get('content-disposition') ?? '';
      const match = disposition.match(/filename="([^"]+)"/);

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = match?.[1] ?? fallbackName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <Panel
      title="The fragmented document"
      subtitle="Open any packet, or download the packets as files to show the split"
      right={
        <Button
          variant="ghost"
          onClick={() => downloadFile(`/documents/${documentId}/packets/bundle`, 'packets.txt')}
        >
          Download all {totalPackets} packets
        </Button>
      }
    >
      <div className="space-y-4">
        <Alert>{error}</Alert>

        {/* packet picker */}
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-slate-300">Packet</span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                onClick={() => setSequence((s) => Math.max(1, s - 1))}
                disabled={sequence <= 1}
                className="px-3"
              >
                ‹
              </Button>
              <input
                type="number"
                min={1}
                max={totalPackets}
                value={sequence}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (n >= 1 && n <= totalPackets) setSequence(n);
                }}
                className="w-24 rounded-lg border border-edge bg-ink px-3 py-2 text-center text-sm text-slate-100"
              />
              <Button
                variant="ghost"
                onClick={() => setSequence((s) => Math.min(totalPackets, s + 1))}
                disabled={sequence >= totalPackets}
                className="px-3"
              >
                ›
              </Button>
            </div>
          </label>

          <div className="flex gap-1">
            <Button variant="ghost" onClick={() => setSequence(1)} className="text-xs">
              First
            </Button>
            <Button variant="ghost" onClick={() => setSequence(totalPackets)} className="text-xs">
              Last (end of file)
            </Button>
          </div>

          <Button
            variant="ghost"
            className="ml-auto"
            onClick={() =>
              downloadFile(`/documents/${documentId}/packets/${sequence}/file`, `packet-${sequence}.txt`)
            }
          >
            Download packet {sequence}
          </Button>
        </div>

        {!packet && !error && <Spinner label="Loading packet…" />}

        {packet && (
          <>
            {/* header fields */}
            <div className="rounded-lg border border-edge bg-ink p-4">
              <h4 className="mb-2 text-xs uppercase tracking-wide text-slate-500">Packet header</h4>
              <dl className="grid grid-cols-2 gap-x-8 gap-y-1.5 font-mono text-xs sm:grid-cols-3">
                <Row k="packet_number" v={packet.header.packet_number} />
                <Row k="sequence_number" v={packet.header.sequence_number} />
                <Row k="payload_length" v={`${packet.header.payload_length} B`} />
                <Row k="source_user_id" v={packet.header.source_user_id} />
                <Row k="dest_user_id" v={packet.header.dest_user_id} />
                <Row
                  k="byte_range"
                  v={`${packet.byteRange.from}–${packet.byteRange.to}`}
                />
                <Row k="more_fragments" v={packet.header.more_fragments} />
                <Row k="end_flag" v={packet.header.end_flag} />
                <Row k="next packet" v={packet.next ?? 'none'} />
              </dl>
              <div className="mt-2 break-all font-mono text-[10px] text-slate-500">
                checksum {packet.header.checksum}
              </div>
            </div>

            {/* the MF / end-of-file explanation */}
            {packet.header.end_flag === 1 ? (
              <Alert kind="success">
                <strong>End of file.</strong> more_fragments = 0 and end_flag = 1, so the receiver knows
                nothing follows this packet. Once every earlier sequence number is also present, reassembly
                can begin.
              </Alert>
            ) : (
              <Alert kind="info">
                <strong>More packets follow.</strong> more_fragments = 1, so the receiver knows the document
                is still incomplete. The next one is packet {packet.next} of {packet.totalPackets}.
              </Alert>
            )}

            {/* encoded / decoded */}
            <div>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setView('encoded')}
                  className={`rounded-lg px-3 py-1.5 text-sm transition ${
                    view === 'encoded' ? 'bg-sky-600 text-white' : 'border border-edge text-slate-300 hover:bg-panel'
                  }`}
                >
                  Encoded payload (base64)
                </button>
                <button
                  onClick={() => setView('decoded')}
                  className={`rounded-lg px-3 py-1.5 text-sm transition ${
                    view === 'decoded' ? 'bg-sky-600 text-white' : 'border border-edge text-slate-300 hover:bg-panel'
                  }`}
                >
                  Decoded content
                </button>
                <button
                  onClick={() => setView('hex')}
                  className={`rounded-lg px-3 py-1.5 text-sm transition ${
                    view === 'hex' ? 'bg-sky-600 text-white' : 'border border-edge text-slate-300 hover:bg-panel'
                  }`}
                >
                  Raw bytes (hex)
                </button>
              </div>

              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-edge bg-ink p-3 font-mono text-[11px] leading-relaxed text-slate-300">
{view === 'encoded' ? packet.encodedBase64 : view === 'decoded' ? packet.decodedText : packet.decodedHex}
              </pre>

              <p className="mt-2 text-sm text-slate-400">
                {view === 'encoded' ? (
                  <>
                    This is what packet {sequence} actually carries. It looks unreadable, but base64 is an{' '}
                    <strong className="text-slate-200">encoding, not encryption</strong> — switch to
                    &ldquo;Decoded content&rdquo; and it turns straight back into the document. This project
                    provides integrity and authenticity, not confidentiality.
                  </>
                ) : view === 'decoded' ? (
                  <>
                    Bytes {packet.byteRange.from.toLocaleString()}–{packet.byteRange.to.toLocaleString()} of
                    the original file — this one packet holds {packet.header.payload_length} bytes of it, and
                    on its own it is not a usable document.
                  </>
                ) : (
                  <>The raw payload bytes. The checksum in the header is the SHA-256 of exactly these.</>
                )}
              </p>
            </div>
          </>
        )}
      </div>
    </Panel>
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
