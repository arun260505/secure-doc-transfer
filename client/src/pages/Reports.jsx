/**
 * Module 10 — the four reports.
 */

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Alert, Panel, Spinner, StatusBadge } from '../components/ui.jsx';

const TABS = [
  ['transmission', 'Transmission report'],
  ['verification', 'Verification report'],
  ['packets', 'Packet log'],
  ['failed', 'Failed packets'],
];

export default function Reports() {
  const [tab, setTab] = useState('transmission');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`rounded-lg px-3 py-1.5 text-sm transition ${
              tab === key ? 'bg-sky-600 text-white' : 'border border-edge text-slate-300 hover:bg-panel'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'transmission' && <TransmissionReport />}
      {tab === 'verification' && <VerificationReport />}
      {tab === 'packets' && <PacketLog />}
      {tab === 'failed' && <FailedPackets />}
    </div>
  );
}

function useReport(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setData(null);
    api.get(path).then(setData).catch((e) => setError(e.message));
  }, [path]);
  return { data, error };
}

function Table({ head, children }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-edge text-left text-xs uppercase tracking-wide text-slate-500">
            {head.map((h) => (
              <th key={h} className="py-2 pr-4 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const cell = 'py-2.5 pr-4 tabular-nums';

function TransmissionReport() {
  const { data, error } = useReport('/reports/transmission');

  return (
    <Panel title="Transmission report" subtitle="One row per transmission, with what happened to the packets">
      <Alert>{error}</Alert>
      {!data && !error && <Spinner />}
      {data?.length === 0 && <p className="py-6 text-center text-sm text-slate-500">No transmissions yet.</p>}
      {data?.length > 0 && (
        <Table head={['Document', 'From → To', 'Sent', 'Received', 'Lost', 'Corrupted', 'Duplicated', 'Retransmitted', 'Rounds', 'Loss %', 'Outcome']}>
          {data.map((r) => (
            <tr key={r.log_id} className="border-b border-edge/60 last:border-0">
              <td className="py-2.5 pr-4">
                <Link to={`/document/${r.document_id}`} className="text-sky-400 hover:underline">
                  {r.document_name}
                </Link>
              </td>
              <td className="py-2.5 pr-4 whitespace-nowrap text-slate-300">
                {r.sender_name} → {r.receiver_name}
              </td>
              <td className={cell}>{r.packets_sent}</td>
              <td className={`${cell} text-emerald-400`}>{r.packets_received}</td>
              <td className={`${cell} text-rose-400`}>{r.packets_lost}</td>
              <td className={`${cell} text-amber-400`}>{r.packets_corrupted}</td>
              <td className={`${cell} text-sky-400`}>{r.packets_duplicated}</td>
              <td className={cell}>{r.packets_retransmitted}</td>
              <td className={cell}>{r.retransmit_rounds}</td>
              <td className={cell}>{r.lossPercent}%</td>
              <td className="py-2.5 text-slate-300">{r.verification_status}</td>
            </tr>
          ))}
        </Table>
      )}
    </Panel>
  );
}

function VerificationReport() {
  const { data, error } = useReport('/reports/verification');

  return (
    <Panel title="Verification report" subtitle="The cryptographic outcome for each document">
      <Alert>{error}</Alert>
      {!data && !error && <Spinner />}
      {data?.length === 0 && <p className="py-6 text-center text-sm text-slate-500">Nothing verified yet.</p>}
      {data?.length > 0 && (
        <div className="space-y-3">
          {data.map((r) => (
            <div key={r.document_id} className="rounded-lg border border-edge bg-ink p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <Link to={`/document/${r.document_id}`} className="font-medium text-sky-400 hover:underline">
                  {r.document_name}
                </Link>
                <StatusBadge status={r.status} />
              </div>
              <p className="mb-2 text-sm text-slate-400">
                {r.sender_name} → {r.receiver_name} · {r.total_packets} packets ·{' '}
                <span className="font-mono text-xs">key {r.sender_fingerprint}</span>
              </p>
              <div className="space-y-1 font-mono text-[11px]">
                <div className="break-all text-slate-400">
                  <span className="text-slate-600">original: </span>
                  {r.document_hash}
                </div>
                <div className={`break-all ${r.hashesMatch ? 'text-emerald-400' : 'text-rose-400'}`}>
                  <span className="text-slate-600">received: </span>
                  {r.received_hash ?? '— never reassembled —'}
                </div>
              </div>
              <p className="mt-2 text-sm font-medium text-slate-200">{r.verdict}</p>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function PacketLog() {
  const [documentId, setDocumentId] = useState('');
  const [docs, setDocs] = useState([]);
  const [log, setLog] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([api.get('/documents/sent'), api.get('/documents/inbox')])
      .then(([sent, inbox]) => {
        const all = [...sent, ...inbox].filter((d) => d.total_packets > 0);
        setDocs(all);
        if (all.length) setDocumentId(String(all[0].document_id));
      })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!documentId) return;
    setLog(null);
    api.get(`/reports/packets/${documentId}`).then(setLog).catch((e) => setError(e.message));
  }, [documentId]);

  return (
    <Panel
      title="Packet log"
      subtitle="Every transmitted copy of every packet, including retransmission attempts"
      right={
        <select
          className="rounded-lg border border-edge bg-ink px-3 py-2 text-sm text-slate-100"
          value={documentId}
          onChange={(e) => setDocumentId(e.target.value)}
        >
          {docs.map((d) => (
            <option key={d.document_id} value={d.document_id}>
              {d.document_name} (#{d.document_id})
            </option>
          ))}
        </select>
      }
    >
      <Alert>{error}</Alert>
      {docs.length === 0 && !error && <p className="py-6 text-center text-sm text-slate-500">No fragmented documents yet.</p>}
      {documentId && !log && <Spinner />}
      {log && (
        <Table head={['Seq', '#', 'Src', 'Dst', 'Length', 'MF', 'End', 'Attempt', 'Status', 'Checksum', 'Time']}>
          {log.packets.map((p) => (
            <tr key={p.packet_id} className="border-b border-edge/60 last:border-0">
              <td className={cell}>{p.sequence_number}</td>
              <td className={cell}>{p.packet_number}</td>
              <td className={cell}>{p.source_user_id}</td>
              <td className={cell}>{p.dest_user_id}</td>
              <td className={cell}>{p.payload_length}</td>
              <td className={cell}>{p.more_fragments}</td>
              <td className={cell}>{p.end_flag}</td>
              <td className={cell}>{p.attempt}</td>
              <td className="py-2.5 pr-4">
                <StatusBadge status={p.packet_status === 'delivered' ? 'verified' : p.packet_status === 'lost' ? 'failed' : p.packet_status === 'corrupted' ? 'incomplete' : 'pending'} />
                <span className="ml-2 text-xs text-slate-400">{p.packet_status}</span>
              </td>
              <td className="py-2.5 pr-4 font-mono text-[10px] text-slate-500">{p.checksum.slice(0, 16)}…</td>
              <td className="py-2.5 text-xs text-slate-500">
                {new Date(p.timestamp).toLocaleTimeString()}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Panel>
  );
}

function FailedPackets() {
  const { data, error } = useReport('/reports/failed-packets');

  return (
    <Panel title="Failed packet report" subtitle="Everything that was lost, corrupted or arrived twice">
      <Alert>{error}</Alert>
      {!data && !error && <Spinner />}
      {data?.length === 0 && (
        <p className="py-6 text-center text-sm text-slate-500">
          No failed packets — every transmission so far has been clean.
        </p>
      )}
      {data?.length > 0 && (
        <Table head={['Document', 'Seq', 'Status', 'Attempt', 'Length', 'From → To', 'Time']}>
          {data.map((p) => (
            <tr key={p.packet_id} className="border-b border-edge/60 last:border-0">
              <td className="py-2.5 pr-4">
                <Link to={`/document/${p.document_id}`} className="text-sky-400 hover:underline">
                  {p.document_name}
                </Link>
              </td>
              <td className={cell}>{p.sequence_number}</td>
              <td className={`py-2.5 pr-4 font-medium ${
                p.packet_status === 'lost' ? 'text-rose-400'
                : p.packet_status === 'corrupted' ? 'text-amber-400' : 'text-sky-400'
              }`}>
                {p.packet_status}
              </td>
              <td className={cell}>{p.attempt}</td>
              <td className={cell}>{p.payload_length}</td>
              <td className="py-2.5 pr-4 whitespace-nowrap text-slate-400">
                {p.sender_name} → {p.receiver_name}
              </td>
              <td className="py-2.5 text-xs text-slate-500">{new Date(p.timestamp).toLocaleTimeString()}</td>
            </tr>
          ))}
        </Table>
      )}
    </Panel>
  );
}
