/**
 * Sent and received history, with search.
 */

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import ReceiveCode from '../components/ReceiveCode.jsx';
import { Alert, Panel, Spinner, StatusBadge, formatBytes, inputClass } from '../components/ui.jsx';

export default function DocumentList({ mode }) {
  const [rows, setRows] = useState(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

  const isInbox = mode === 'inbox';

  useEffect(() => {
    const handle = setTimeout(() => {
      api
        .get(`/documents/${isInbox ? 'inbox' : 'sent'}?search=${encodeURIComponent(search)}`)
        .then(setRows)
        .catch((e) => setError(e.message));
    }, 200);
    return () => clearTimeout(handle);
  }, [isInbox, search]);

  return (
    <div className="space-y-6">
      {isInbox && <ReceiveCode />}

    <Panel
      title={isInbox ? 'Received documents' : 'Sent documents'}
      subtitle={isInbox ? 'Documents other users have sent to you' : 'Documents you have signed and transmitted'}
      right={
        <input
          className={`${inputClass} w-56`}
          placeholder="Search by name…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      }
    >
      <Alert>{error}</Alert>

      {!rows && <Spinner label="Loading…" />}

      {rows?.length === 0 && (
        <p className="py-8 text-center text-sm text-slate-500">
          {isInbox ? 'Nothing has been sent to you yet.' : 'You have not sent a document yet.'}
        </p>
      )}

      {rows?.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-edge text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-4 font-medium">Document</th>
                <th className="py-2 pr-4 font-medium">{isInbox ? 'From' : 'To'}</th>
                <th className="py-2 pr-4 font-medium">Size</th>
                <th className="py-2 pr-4 font-medium">Packets</th>
                <th className="py-2 pr-4 font-medium">Status</th>
                <th className="py-2 font-medium">When</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.document_id} className="border-b border-edge/60 last:border-0 hover:bg-panel/60">
                  <td className="py-2.5 pr-4">
                    <Link to={`/document/${r.document_id}`} className="text-sky-400 hover:underline">
                      {r.document_name}
                    </Link>
                    <div className="font-mono text-[10px] text-slate-600">
                      {r.document_hash.slice(0, 32)}…
                    </div>
                  </td>
                  <td className="py-2.5 pr-4 text-slate-300">
                    {isInbox ? r.sender_name : r.receiver_name}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-400">{formatBytes(r.file_size)}</td>
                  <td className="py-2.5 pr-4 tabular-nums text-slate-400">{r.total_packets}</td>
                  <td className="py-2.5 pr-4">
                    <StatusBadge status={r.status} />
                  </td>
                  <td className="py-2.5 text-slate-500">{new Date(r.created_at).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
    </div>
  );
}
