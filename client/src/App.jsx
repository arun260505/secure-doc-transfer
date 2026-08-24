import { Navigate, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import { useAuth } from './auth.jsx';
import Login from './pages/Login.jsx';
import Register from './pages/Register.jsx';
import Send from './pages/Send.jsx';
import DocumentList from './pages/DocumentList.jsx';
import DocumentView from './pages/DocumentView.jsx';
import Reports from './pages/Reports.jsx';
import Admin from './pages/Admin.jsx';

export default function App() {
  const { user } = useAuth();

  if (!user) {
    return (
      <Routes>
        <Route path="/register" element={<Register />} />
        <Route path="*" element={<Login />} />
      </Routes>
    );
  }

  return (
    <div className="min-h-full">
      <Header />
      <main className="mx-auto w-full max-w-6xl px-4 py-6">
        <Routes>
          <Route path="/send" element={<Send />} />
          <Route path="/inbox" element={<DocumentList mode="inbox" />} />
          <Route path="/sent" element={<DocumentList mode="sent" />} />
          <Route path="/document/:id" element={<DocumentView />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/admin" element={user.role === 'admin' ? <Admin /> : <Navigate to="/send" />} />
          <Route path="*" element={<Navigate to="/send" />} />
        </Routes>
      </main>
    </div>
  );
}

function Header() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const links = [
    ['/send', 'Send'],
    ['/inbox', 'Inbox'],
    ['/sent', 'Sent'],
    ['/reports', 'Reports'],
    ...(user.role === 'admin' ? [['/admin', 'Admin']] : []),
  ];

  return (
    <header className="border-b border-edge bg-panel/50">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-4 px-4 py-3">
        <div className="mr-2">
          <div className="text-sm font-semibold text-slate-100">Secure Document Transfer</div>
          <div className="text-[11px] text-slate-500">Digital signature · packet-based transmission</div>
        </div>

        <nav className="flex flex-wrap gap-1">
          {links.map(([to, label]) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `rounded-lg px-3 py-1.5 text-sm transition ${
                  isActive ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-panel'
                }`
              }
            >
              {label}
            </NavLink>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-3">
          <div className="text-right">
            <div className="text-sm text-slate-200">{user.name}</div>
            <div className="font-mono text-[10px] text-slate-500">{user.keyFingerprint}</div>
          </div>
          <button
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
            className="rounded-lg border border-edge px-3 py-1.5 text-sm text-slate-300 hover:bg-panel"
          >
            Log out
          </button>
        </div>
      </div>
    </header>
  );
}
