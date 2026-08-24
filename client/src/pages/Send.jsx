/**
 * Modules 3-7 from the sender's side: upload, hash, sign, fragment, transmit.
 *
 * The hash and the signature are printed in full as soon as they exist. That
 * is deliberate - it is the only part of the cryptography a viewer can read
 * directly, and it makes the rest of the demo credible.
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import PacketExplorer from '../components/PacketExplorer.jsx';
import {
  Alert, Button, Field, HashBlock, Panel, Spinner, Stat, formatBytes, inputClass,
} from '../components/ui.jsx';

const PRESETS = {
  clean: { label: 'Clean network', lossRate: 0, corruptionRate: 0, duplicationRate: 0 },
  lossy: { label: 'Lossy (15% loss)', lossRate: 0.15, corruptionRate: 0, duplicationRate: 0 },
  noisy: { label: 'Noisy (loss + corruption + duplicates)', lossRate: 0.1, corruptionRate: 0.12, duplicationRate: 0.15 },
};

export default function Send() {
  const navigate = useNavigate();

  const [settings, setSettings] = useState(null);
  const [error, setError] = useState('');

  const [file, setFile] = useState(null);
  const [packetSize, setPacketSize] = useState(1024);

  // The recipient is addressed by the code they read out, not picked from a list.
  const [codeInput, setCodeInput] = useState('');
  const [recipient, setRecipient] = useState(null);
  const [codeError, setCodeError] = useState('');
  const [checking, setChecking] = useState(false);

  const [uploaded, setUploaded] = useState(null);
  const [fragmented, setFragmented] = useState(null);
  const [busy, setBusy] = useState('');

  const [conditions, setConditions] = useState({
    lossRate: 0, corruptionRate: 0, duplicationRate: 0,
    baseDelayMs: 20, maxJitterMs: 800, reorder: true, speed: 1,
  });
  const [retransmission, setRetransmission] = useState(true);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    api
      .get('/documents/settings')
      .then((cfg) => {
        setSettings(cfg);
        setPacketSize(cfg.defaultPacketSize);
      })
      .catch((e) => setError(e.message));
  }, []);

  /**
   * Resolve the code as it is typed, so the sender sees who they are about to
   * send to before committing anything. Debounced, and only once the code is
   * the full 8 characters — there is nothing to look up before that.
   */
  useEffect(() => {
    const cleaned = codeInput.toUpperCase().replace(/[^0-9A-Z]/g, '');
    setRecipient(null);
    setCodeError('');

    if (cleaned.length < 8) return undefined;
    if (cleaned.length > 8) {
      setCodeError('A receive code is exactly 8 characters.');
      return undefined;
    }

    setChecking(true);
    const handle = setTimeout(() => {
      api
        .post('/documents/resolve-code', { code: cleaned })
        .then(setRecipient)
        .catch((e) => setCodeError(e.message))
        .finally(() => setChecking(false));
    }, 250);

    return () => {
      clearTimeout(handle);
      setChecking(false);
    };
  }, [codeInput]);

  async function handleUpload(e) {
    e.preventDefault();
    if (!file) return setError('Choose a document first');
    if (!recipient) return setError('Enter the recipient’s receive code first');

    setBusy('upload');
    setError('');
    try {
      const form = new FormData();
      form.append('document', file);
      form.append('receiverCode', codeInput.toUpperCase().replace(/[^0-9A-Z]/g, ''));
      form.append('packetSize', String(packetSize));

      const result = await api.upload('/documents/upload', form);
      setUploaded(result);
      setFragmented(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function handleFragment() {
    setBusy('fragment');
    setError('');
    try {
      setFragmented(await api.post(`/documents/${uploaded.documentId}/fragment`));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function handleTransmit() {
    setBusy('transmit');
    setError('');
    try {
      await api.post(`/documents/${uploaded.documentId}/transmit`, { conditions, retransmission });
      navigate(`/document/${uploaded.documentId}`);
    } catch (err) {
      setError(err.message);
      setBusy('');
      setConfirming(false);
    }
  }

  const setCond = (k) => (e) => {
    const value = e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value);
    setConditions((c) => ({ ...c, [k]: value }));
  };

  const applyPreset = (key) => {
    const p = PRESETS[key];
    setConditions((c) => ({ ...c, lossRate: p.lossRate, corruptionRate: p.corruptionRate, duplicationRate: p.duplicationRate }));
  };

  if (!settings) return <Spinner label="Loading…" />;

  return (
    <div className="space-y-6">
      <Alert>{error}</Alert>

      {/* ---------- Step 1: upload, hash, sign ---------- */}
      <Panel title="1 · Upload and sign" subtitle="Modules 3, 4 and 5 — upload, SHA-256, digital signature">
        <form onSubmit={handleUpload} className="grid gap-4 md:grid-cols-3">
          <div className="md:col-span-3">
            <Field label="Document" hint="PDF, DOCX, images or text. Around 50–200 KB works best for the demo.">
              <input
                type="file"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="w-full rounded-lg border border-edge bg-ink px-3 py-2 text-sm text-slate-300 file:mr-3 file:rounded file:border-0 file:bg-slate-700 file:px-3 file:py-1 file:text-slate-200"
              />
            </Field>
          </div>

          <div className="md:col-span-2">
            <Field
              label="Recipient’s receive code"
              hint="Ask them to read out the code on their Inbox screen. It changes every time they log in."
            >
              <input
                className={`${inputClass} font-mono text-lg uppercase tracking-[0.3em]`}
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                placeholder="K7P2-9WQF"
                maxLength={9}
                autoComplete="off"
                spellCheck="false"
              />
            </Field>
          </div>

          <Field label="Packet size" hint={file ? `≈ ${Math.ceil(file.size / packetSize)} packets` : ' '}>
            <select className={inputClass} value={packetSize} onChange={(e) => setPacketSize(Number(e.target.value))}>
              {settings.packetSizes.map((s) => (
                <option key={s} value={s}>
                  {s} bytes
                </option>
              ))}
            </select>
          </Field>

          {/* who that code belongs to */}
          <div className="md:col-span-3">
            {checking && <Spinner label="Looking up that code…" />}
            {codeError && <Alert>{codeError}</Alert>}
            {recipient && (
              <div className="rounded-lg border border-emerald-800 bg-emerald-950/40 px-4 py-3">
                <div className="text-xs uppercase tracking-wide text-emerald-300/70">
                  That code belongs to
                </div>
                <div className="mt-0.5 font-semibold text-slate-100">{recipient.name}</div>
                <div className="text-sm text-slate-300">{recipient.email}</div>
                <div className="mt-1 break-all font-mono text-xs text-emerald-300">
                  key {recipient.keyFingerprint}
                </div>
              </div>
            )}
          </div>

          <div className="md:col-span-3">
            <Button type="submit" disabled={busy === 'upload' || !file || !recipient} className="w-full">
              {busy === 'upload' ? 'Hashing and signing…' : 'Upload, hash and sign'}
            </Button>
          </div>
        </form>

        {uploaded && (
          <div className="mt-6 space-y-4 border-t border-edge pt-5">
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label="File" value={uploaded.documentName} />
              <Stat label="Size" value={formatBytes(uploaded.fileSize)} />
              <Stat label="Expected packets" value={uploaded.expectedPackets} />
            </div>

            <HashBlock label="SHA-256 of the document (Module 4)" value={uploaded.documentHash} tone="blue" />
            <HashBlock
              label={`Digital signature — ${uploaded.signatureAlgorithm} (Module 5)`}
              value={uploaded.digitalSignature}
              tone="green"
            />

            <p className="text-sm text-slate-400">
              Only someone holding your private key could produce that signature for this exact file.
              {' '}{uploaded.receiver.name} will check it with your public key.
            </p>
          </div>
        )}
      </Panel>

      {/* ---------- Step 2: fragment ---------- */}
      {uploaded && (
        <Panel
          title="2 · Fragment"
          subtitle="Module 6 — split the document into packets"
          right={
            <Button onClick={handleFragment} disabled={busy === 'fragment'} variant="ghost">
              {busy === 'fragment' ? 'Splitting…' : fragmented ? 'Re-fragment' : 'Split into packets'}
            </Button>
          }
        >
          {!fragmented ? (
            <p className="text-sm text-slate-400">
              The file will be cut into {uploaded.expectedPackets} packets of {packetSize} bytes, each carrying
              its own SHA-256 checksum.
            </p>
          ) : (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <Stat label="Packets created" value={fragmented.totalPackets} />
                <Stat label="Packet size" value={`${fragmented.packetSize} B`} />
                <Stat
                  label="Payload bytes"
                  value={fragmented.totalPayloadBytes.toLocaleString()}
                  tone={fragmented.bytesReconcile ? 'green' : 'red'}
                />
              </div>
              <Alert kind={fragmented.bytesReconcile ? 'success' : 'error'}>
                {fragmented.bytesReconcile
                  ? `The payload bytes sum to ${fragmented.totalPayloadBytes.toLocaleString()}, exactly the original
                     file size — nothing was added or lost in the split.`
                  : 'Payload bytes do not reconcile with the file size.'}
              </Alert>
            </div>
          )}
        </Panel>
      )}

      {/* ---------- The packets themselves ---------- */}
      {fragmented && (
        <PacketExplorer
          documentId={uploaded.documentId}
          totalPackets={fragmented.totalPackets}
          packetSize={fragmented.packetSize}
        />
      )}

      {/* ---------- Step 3: network conditions and transmit ---------- */}
      {fragmented && (
        <Panel title="3 · Transmit" subtitle="Module 7 — simulated network transmission">
          <div className="space-y-5">
            <div className="flex flex-wrap gap-2">
              {Object.entries(PRESETS).map(([key, p]) => (
                <Button key={key} variant="ghost" onClick={() => applyPreset(key)} className="text-xs">
                  {p.label}
                </Button>
              ))}
            </div>

            <div className="grid gap-5 md:grid-cols-2">
              <Slider label="Packet loss" value={conditions.lossRate} onChange={setCond('lossRate')} max={0.5} percent />
              <Slider label="Corruption" value={conditions.corruptionRate} onChange={setCond('corruptionRate')} max={0.5} percent />
              <Slider label="Duplication" value={conditions.duplicationRate} onChange={setCond('duplicationRate')} max={0.5} percent />
              <Slider label="Max jitter" value={conditions.maxJitterMs} onChange={setCond('maxJitterMs')} max={3000} step={50} unit="ms" />
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <Field
                label={`Playback speed — ${conditions.speed}×`}
                hint="Lower is slower. 0.25× makes the packets easy to follow during a demo."
              >
                <select className={inputClass} value={conditions.speed} onChange={setCond('speed')}>
                  <option value={1}>1× — real time</option>
                  <option value={0.5}>0.5× — half speed</option>
                  <option value={0.25}>0.25× — quarter speed</option>
                  <option value={0.1}>0.1× — very slow</option>
                  <option value={2}>2× — fast</option>
                </select>
              </Field>

              <div className="flex flex-col justify-end gap-2 text-sm">
                <label className="flex items-center gap-2 text-slate-300">
                  <input type="checkbox" checked={conditions.reorder} onChange={setCond('reorder')} />
                  Random delays, so packets arrive out of order
                </label>
                <label className="flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={retransmission}
                    onChange={(e) => setRetransmission(e.target.checked)}
                  />
                  Retransmit missing packets (up to {settings.maxRetransmitRounds} rounds)
                </label>
              </div>
            </div>

            {!retransmission && (conditions.lossRate > 0 || conditions.corruptionRate > 0) && (
              <Alert kind="warn">
                With retransmission off, any lost or corrupted packet leaves the transfer incomplete — the
                receiver will not be able to reassemble the document at all.
              </Alert>
            )}

            <Button onClick={() => setConfirming(true)} disabled={busy === 'transmit'} className="w-full">
              {busy === 'transmit' ? 'Starting…' : `Transmit ${fragmented.totalPackets} packets`}
            </Button>
          </div>
        </Panel>
      )}

      {confirming && (
        <ConfirmRecipient
          /* The recipient recorded at upload time, not whatever is currently
             typed in the code box — this is who the document was signed for. */
          recipient={uploaded.receiver}
          document={uploaded}
          packets={fragmented}
          busy={busy === 'transmit'}
          onCancel={() => setConfirming(false)}
          onConfirm={handleTransmit}
        />
      )}
    </div>
  );
}

/**
 * Last check before the packets leave.
 *
 * Sending to the wrong person cannot be undone: the recipient can reassemble,
 * verify and download, and the signature confirms it genuinely came from you.
 * Encryption would not help either - it would be encrypted to whoever was
 * selected. Confirming the recipient is the mitigation that actually works,
 * so the recipient's name, address and key fingerprint are all shown here.
 */
function ConfirmRecipient({ recipient, document, packets, busy, onCancel, onConfirm }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onCancel}
      role="presentation"
    >
      <div
        className="w-full max-w-lg rounded-xl border border-edge bg-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <header className="border-b border-edge px-5 py-3">
          <h2 className="font-semibold text-slate-100">Confirm the recipient</h2>
          <p className="mt-0.5 text-sm text-slate-400">This cannot be undone once the packets are sent.</p>
        </header>

        <div className="space-y-4 p-5">
          <div className="rounded-lg border border-sky-800 bg-sky-950/40 p-4">
            <div className="text-xs uppercase tracking-wide text-sky-300/70">Sending to</div>
            <div className="mt-1 text-lg font-semibold text-slate-100">{recipient?.name ?? '—'}</div>
            <div className="text-sm text-slate-300">{recipient?.email}</div>
            <div className="mt-2 text-xs uppercase tracking-wide text-sky-300/70">
              Their public key fingerprint
            </div>
            <div className="break-all font-mono text-xs text-sky-300">{recipient?.keyFingerprint}</div>
          </div>

          <dl className="grid grid-cols-3 gap-y-2 text-sm">
            <dt className="text-slate-500">Document</dt>
            <dd className="col-span-2 text-slate-200">{document.documentName}</dd>
            <dt className="text-slate-500">Size</dt>
            <dd className="col-span-2 text-slate-300">{formatBytes(document.fileSize)}</dd>
            <dt className="text-slate-500">Packets</dt>
            <dd className="col-span-2 text-slate-300">
              {packets.totalPackets} × {packets.packetSize} bytes
            </dd>
            <dt className="text-slate-500">SHA-256</dt>
            <dd className="col-span-2 break-all font-mono text-[11px] text-slate-400">
              {document.documentHash}
            </dd>
          </dl>

          <Alert kind="warn">
            The recipient will be able to reassemble, verify and download this document. Your signature
            proves it came from you, so a mistake cannot be denied afterwards.
          </Alert>

          <div className="flex gap-2">
            <Button variant="ghost" onClick={onCancel} className="flex-1">
              Cancel
            </Button>
            <Button onClick={onConfirm} disabled={busy} className="flex-1">
              {busy ? 'Sending…' : `Send to ${recipient?.name?.split(' ')[0] ?? 'recipient'}`}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Slider({ label, value, onChange, max, step, percent, unit }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-sm">
        <span className="font-medium text-slate-300">{label}</span>
        <span className="font-mono text-slate-400">
          {percent ? `${Math.round(value * 100)}%` : `${value}${unit ?? ''}`}
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={max}
        step={step ?? 0.01}
        value={value}
        onChange={onChange}
        className="w-full accent-sky-500"
      />
    </div>
  );
}
