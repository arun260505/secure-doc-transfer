/**
 * The whole receiving half of the workflow on one screen:
 * watch the transmission, reassemble, verify, then download.
 *
 * Polls /stream every 500 ms while packets are still in flight.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, tokenStore } from '../api.js';
import { useAuth } from '../auth.jsx';
import TransmissionCanvas from '../components/TransmissionCanvas.jsx';
import PacketInspector from '../components/PacketInspector.jsx';
import PacketExplorer from '../components/PacketExplorer.jsx';
import ArrivalLog from '../components/ArrivalLog.jsx';
import ReassemblyView from '../components/ReassemblyView.jsx';
import {
  Alert, Button, HashBlock, HashComparison, Panel, Spinner, StatusBadge, formatBytes,
} from '../components/ui.jsx';

const POLL_MS = 500;

export default function DocumentView() {
  const { id } = useParams();
  const { user } = useAuth();

  const [doc, setDoc] = useState(null);
  const [stream, setStream] = useState(null);
  const [reassembly, setReassembly] = useState(null);
  const [verification, setVerification] = useState(null);
  const [inspecting, setInspecting] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const polling = useRef(true);

  const loadDoc = useCallback(() => api.get(`/documents/${id}`).then(setDoc).catch((e) => setError(e.message)), [id]);

  useEffect(() => {
    loadDoc();
  }, [loadDoc]);

  // Poll the packet stream until everything has settled.
  useEffect(() => {
    let timer;
    polling.current = true;

    async function tick() {
      try {
        const data = await api.get(`/documents/${id}/stream`);
        setStream(data);
        if (data.settled && ['reassembled', 'incomplete', 'failed', 'verified', 'tampered'].includes(data.status)) {
          polling.current = false;
          loadDoc();
          return;
        }
      } catch (e) {
        setError(e.message);
        polling.current = false;
        return;
      }
      if (polling.current) timer = setTimeout(tick, POLL_MS);
    }

    tick();
    return () => {
      polling.current = false;
      clearTimeout(timer);
    };
  }, [id, loadDoc]);

  const isReceiver = doc?.role === 'receiver';
  const isSender = doc?.role === 'sender';

  async function run(action, fn) {
    setBusy(action);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  const handleReassemble = () =>
    run('reassemble', async () => setReassembly(await api.post(`/documents/${id}/reassemble`)));

  const handleVerify = () =>
    run('verify', async () => {
      const result = await api.post(`/documents/${id}/verify`);
      setVerification(result);
      await loadDoc();
    });

  const handleTamper = () =>
    run('tamper', async () => {
      const result = await api.post(`/dev/tamper/${id}`, { text: 'PAYMENT TO ATTACKER' });
      setVerification(null);
      setReassembly(null);
      setError('');
      alert(
        `Packet ${result.tamperedPacket} has been modified and its checksum recomputed.\n\n` +
        'Reassemble and verify again — the packet checks will pass, and only the digital signature will catch it.',
      );
    });

  async function handleDownload() {
    await run('download', async () => {
      const blob = await api.download(`/documents/${id}/download`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.documentName;
      a.click();
      URL.revokeObjectURL(url);
    });
  }

  if (!doc) return <Spinner label="Loading document…" />;

  return (
    <div className="space-y-6">
      <Alert>{error}</Alert>

      {/* ---------- header ---------- */}
      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-lg font-semibold text-slate-100">{doc.documentName}</h1>
              <StatusBadge status={doc.status} />
            </div>
            <p className="mt-1 text-sm text-slate-400">
              {doc.sender.name} → {doc.receiver.name} · {formatBytes(doc.fileSize)} ·{' '}
              {doc.totalPackets} packets of {doc.packetSize} bytes
            </p>
            <p className="mt-0.5 font-mono text-xs text-slate-500">
              sender key {doc.sender.keyFingerprint}
            </p>
          </div>
          <Link to={isSender ? '/sent' : '/inbox'} className="text-sm text-sky-400 hover:underline">
            ← back to {isSender ? 'sent' : 'inbox'}
          </Link>
        </div>
      </Panel>

      {/* ---------- transmission ---------- */}
      <Panel
        title="Transmission"
        subtitle="Module 7 — packets travel independently across the simulated network"
        right={
          stream && !stream.settled ? <Spinner label="in flight…" /> : null
        }
      >
        {stream ? (
          <TransmissionCanvas
            packets={stream.packets}
            totalPackets={stream.totalPackets}
            counts={stream.counts}
            onInspect={(seq) => {
              const match =
                stream.packets.find((p) => p.sequence_number === seq && p.packet_status === 'delivered') ??
                stream.packets.find((p) => p.sequence_number === seq);
              if (match) setInspecting(match.packet_id);
            }}
          />
        ) : (
          <Spinner label="Waiting for packets…" />
        )}
      </Panel>

      {/* ---------- signature on the sender's side ---------- */}
      <Panel title="What was signed" subtitle="Modules 4 and 5">
        <div className="space-y-4">
          <HashBlock label="SHA-256 of the original document" value={doc.documentHash} tone="blue" />
          <HashBlock label="Digital signature — RSA-2048 PSS with SHA-256" value={doc.digitalSignature} tone="green" />
        </div>
      </Panel>

      {/* ---------- sender: the packets as sent ---------- */}
      {isSender && doc.totalPackets > 0 && (
        <PacketExplorer
          documentId={doc.documentId}
          totalPackets={doc.totalPackets}
          packetSize={doc.packetSize}
        />
      )}

      {/* ---------- receiver: what arrived, and in what order ---------- */}
      {isReceiver && stream && (
        <ArrivalLog packets={stream.packets} totalPackets={stream.totalPackets} />
      )}

      {/* ---------- receiver: Module 8 ---------- */}
      {isReceiver && stream && (
        <ReassemblyView
          packets={stream.packets}
          totalPackets={stream.totalPackets}
          onReassemble={handleReassemble}
          busy={busy === 'reassemble'}
          result={reassembly}
        />
      )}

      {/* ---------- receiver: Module 9 ---------- */}
      {isReceiver && (
        <Panel
          title="Verification"
          subtitle="Module 9 — re-hash the rebuilt document and check the sender's signature"
        >
          <div className="space-y-5">
            <div className="flex flex-wrap gap-2">
              <Button onClick={handleVerify} disabled={busy === 'verify'}>
                {busy === 'verify' ? 'Verifying…' : 'Verify signature'}
              </Button>
              <Button onClick={handleTamper} disabled={busy === 'tamper'} variant="danger" className="ml-auto">
                Tamper with a packet
              </Button>
            </div>

            {!verification && (
              <Alert kind="info">
                Reassemble first, then verify. Verification recomputes the SHA-256 of the rebuilt bytes and
                checks the signature against {doc.sender.name}&apos;s public key.
              </Alert>
            )}

            {verification && <VerificationResult result={verification} onDownload={handleDownload} busy={busy} />}
          </div>
        </Panel>
      )}

      {isSender && doc.status === 'verified' && (
        <Alert kind="success">
          {doc.receiver.name} verified this document — the signature checked out against your public key.
        </Alert>
      )}
      {isSender && doc.status === 'tampered' && (
        <Alert kind="error">
          {doc.receiver.name}&apos;s verification failed: the document that arrived is not the one you signed.
        </Alert>
      )}

      {inspecting && (
        <PacketInspector documentId={id} packetId={inspecting} onClose={() => setInspecting(null)} />
      )}
    </div>
  );
}

/** Module 9's output: the two hashes, the signature check, and the verdict. */
function VerificationResult({ result, onDownload, busy }) {
  const tone =
    result.status === 'verified' ? 'success' : result.status === 'tampered' ? 'error' : 'warn';

  const banner = {
    verified: 'border-emerald-700 bg-emerald-950/60 text-emerald-200',
    tampered: 'border-rose-700 bg-rose-950/60 text-rose-200',
    incomplete: 'border-amber-700 bg-amber-950/60 text-amber-200',
  }[result.status];

  return (
    <div className="space-y-4 border-t border-edge pt-5">
      <div className={`rounded-xl border px-5 py-4 text-center ${banner}`}>
        <div className="text-xl font-semibold">{result.verdict}</div>
        <div className="mt-1 text-sm opacity-90">
          {result.status === 'verified' &&
            `Signed by ${result.sender.name} and unchanged since. Both checks passed.`}
          {result.status === 'tampered' &&
            'The bytes that arrived are not the bytes that were signed. Retransmission cannot fix this.'}
          {result.status === 'incomplete' &&
            'Packets are still missing, so there is nothing to verify yet.'}
        </div>
      </div>

      <HashComparison
        originalHash={result.originalHash}
        receivedHash={result.receivedHash}
        differingPositions={result.differingPositions}
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-edge bg-ink px-4 py-3">
          <div className="text-xs uppercase tracking-wide text-slate-500">Integrity — do the hashes match?</div>
          <div className={`mt-1 font-medium ${result.hashesMatch ? 'text-emerald-400' : 'text-rose-400'}`}>
            {result.hashesMatch === null ? 'Not checked' : result.hashesMatch ? 'Yes' : 'No'}
          </div>
        </div>
        <div className="rounded-lg border border-edge bg-ink px-4 py-3">
          <div className="text-xs uppercase tracking-wide text-slate-500">
            Authenticity — does the signature verify?
          </div>
          <div className={`mt-1 font-medium ${result.signatureValid ? 'text-emerald-400' : 'text-rose-400'}`}>
            {result.signatureValid === null
              ? 'Not checked'
              : result.signatureValid
                ? `Yes — ${result.sender.name}'s public key`
                : 'No'}
          </div>
        </div>
      </div>

      {result.status === 'verified' ? (
        <Button onClick={onDownload} disabled={busy === 'download'} variant="success" className="w-full">
          {busy === 'download' ? 'Preparing…' : 'Download verified document'}
        </Button>
      ) : (
        <Alert kind={tone}>Download stays locked until a document verifies.</Alert>
      )}
    </div>
  );
}
