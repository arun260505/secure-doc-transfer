import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Alert, Panel, Spinner, Stat, StatusBadge, formatBytes } from '../components/ui.jsx';


export default function Admin() {
  const [stats, setStats] = useState(null);
  const [users, setUsers] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [failed, setFailed] = useState([]);
  const [error, setError] = useState('');

  const load = () =>
    Promise.all([
      api.get('/admin/stats'),
      api.get('/admin/users'),
      api.get('/admin/documents'),
      api.get('/admin/failed-verifications'),
    ])
      .then(([s, u, d, f]) => {
        setStats(s);
        setUsers(u);
        setDocuments(d);
        setFailed(f);
      })
      .catch((e) => setError(e.message));

  useEffect(() => {
    load();
  }, []);

  async function changeRole(id, role) {
    try {
      await api.patch(`/admin/users/${id}/role`, { role });
      await load();
    } catch (e) {
      setError(e.message);
    }
  }

  if (error) return <Alert>{error}</Alert>;
  if (!stats) return <Spinner label="Loading dashboard…" />;

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Users" value={stats.users} />
        <Stat label="Documents" value={stats.documents} />
        <Stat label="Packet rows" value={stats.packets.toLocaleString()} />
        <Stat label="Verified" value={stats.documentsByStatus.verified ?? 0} tone="green" />
        <Stat label="Tampered" value={stats.documentsByStatus.tampered ?? 0} tone="red" />
        <Stat label="Overall loss" value={`${stats.lossPercent}%`} tone="amber" />
      </div>

      <Panel title="Packet totals across all transmissions">
        <div className="grid gap-3 sm:grid-cols-5">
          <Stat label="Sent" value={stats.packetTotals.sent} />
          <Stat label="Lost" value={stats.packetTotals.lost} tone="red" />
          <Stat label="Corrupted" value={stats.packetTotals.corrupted} tone="amber" />
          <Stat label="Duplicated" value={stats.packetTotals.duplicated} tone="blue" />
          <Stat label="Retransmitted" value={stats.packetTotals.retransmitted} />
        </div>
      </Panel>

      <Panel title="Users" subtitle="Every account, with its public key fingerprint">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-edge text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-4 font-medium">Name</th>
                <th className="py-2 pr-4 font-medium">Email</th>
                <th className="py-2 pr-4 font-medium">Key fingerprint</th>
                <th className="py-2 pr-4 font-medium">Sent</th>
                <th className="py-2 pr-4 font-medium">Received</th>
                <th className="py-2 font-medium">Role</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-b border-edge/60 last:border-0">
                  <td className="py-2.5 pr-4 text-slate-200">{u.name}</td>
                  <td className="py-2.5 pr-4 text-slate-400">{u.email}</td>
                  <td className="py-2.5 pr-4 font-mono text-[10px] text-slate-500">{u.key_fingerprint}</td>
                  <td className="py-2.5 pr-4 tabular-nums text-slate-300">{u.documents_sent}</td>
                  <td className="py-2.5 pr-4 tabular-nums text-slate-300">{u.documents_received}</td>
                  <td className="py-2.5">
                    <select
                      value={u.role}
                      onChange={(e) => changeRole(u.id, e.target.value)}
                      className="rounded border border-edge bg-ink px-2 py-1 text-xs text-slate-200"
                    >
                      <option value="user">user</option>
                      <option value="admin">admin</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel
        title="Failed verifications"
        subtitle="Tampered, incomplete or failed transfers — the ones worth investigating"
      >
        {failed.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">No failed verifications.</p>
        ) : (
          <div className="space-y-3">
            {failed.map((f) => (
              <div key={f.document_id} className="rounded-lg border border-edge bg-ink p-4">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <Link to={`/document/${f.document_id}`} className="font-medium text-sky-400 hover:underline">
                    {f.document_name}
                  </Link>
                  <StatusBadge status={f.status} />
                </div>
                <p className="text-sm text-slate-400">
                  {f.sender_name} ({f.sender_email}) → {f.receiver_name} ({f.receiver_email})
                </p>
                {f.received_hash && (
                  <p className="mt-1 font-mono text-[10px] text-rose-400">
                    received {f.received_hash.slice(0, 40)}… ≠ original {f.document_hash.slice(0, 40)}…
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="All documents">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-edge text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-4 font-medium">Document</th>
                <th className="py-2 pr-4 font-medium">From → To</th>
                <th className="py-2 pr-4 font-medium">Size</th>
                <th className="py-2 pr-4 font-medium">Packets</th>
                <th className="py-2 pr-4 font-medium">Status</th>
                <th className="py-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody>
              {documents.map((d) => (
                <tr key={d.document_id} className="border-b border-edge/60 last:border-0">
                  <td className="py-2.5 pr-4">
                    <Link to={`/document/${d.document_id}`} className="text-sky-400 hover:underline">
                      {d.document_name}
                    </Link>
                  </td>
                  <td className="py-2.5 pr-4 whitespace-nowrap text-slate-400">
                    {d.sender_name} → {d.receiver_name}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-400">{formatBytes(d.file_size)}</td>
                  <td className="py-2.5 pr-4 tabular-nums text-slate-400">{d.total_packets}</td>
                  <td className="py-2.5 pr-4">
                    <StatusBadge status={d.status} />
                  </td>
                  <td className="py-2.5 text-xs text-slate-500">{new Date(d.created_at).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
