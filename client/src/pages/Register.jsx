import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { Alert, Button, Field, inputClass, Panel } from '../components/ui.jsx';

export default function Register() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [keyInfo, setKeyInfo] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const data = await register(form.name, form.email, form.password);
      // Show the generated key before moving on - registration is Module 1,
      // and the key pair is the thing worth seeing.
      setKeyInfo(data.keyGeneration);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (keyInfo) {
    return (
      <div className="mx-auto mt-16 w-full max-w-lg px-4">
        <Panel title="Your key pair has been generated" subtitle="Module 1 — user registration">
          <div className="space-y-4">
            <dl className="grid grid-cols-3 gap-y-2 text-sm">
              <dt className="text-slate-500">Algorithm</dt>
              <dd className="col-span-2 text-slate-200">
                {keyInfo.algorithm}-{keyInfo.modulusBits}
              </dd>
              <dt className="text-slate-500">Fingerprint</dt>
              <dd className="col-span-2 break-all font-mono text-xs text-sky-300">{keyInfo.fingerprint}</dd>
              <dt className="text-slate-500">Private key</dt>
              <dd className="col-span-2 text-slate-300">{keyInfo.privateKeyProtection}</dd>
            </dl>

            <pre className="overflow-x-auto rounded-lg border border-edge bg-ink p-3 font-mono text-[11px] text-slate-400">
{keyInfo.publicKeyPreview}
            </pre>

            <p className="text-sm text-slate-400">
              Your public key is stored in the clear so others can verify what you sign. Your private key is
              encrypted with a key derived from your password and never leaves the database in readable form.
            </p>

            <Button onClick={() => navigate('/send')} className="w-full">
              Continue
            </Button>
          </div>
        </Panel>
      </div>
    );
  }

  return (
    <div className="mx-auto mt-16 w-full max-w-md px-4">
      <h1 className="mb-6 text-center text-2xl font-semibold text-slate-100">Create an account</h1>

      <form onSubmit={submit} className="space-y-4 rounded-xl border border-edge bg-panel/60 p-6">
        <Alert>{error}</Alert>

        <Field label="Name">
          <input className={inputClass} value={form.name} onChange={set('name')} required />
        </Field>

        <Field label="Email">
          <input className={inputClass} type="email" value={form.email} onChange={set('email')} required />
        </Field>

        <Field
          label="Password"
          hint="Also used to encrypt your RSA private key, so it is needed whenever you sign a document."
        >
          <input
            className={inputClass}
            type="password"
            value={form.password}
            onChange={set('password')}
            minLength={6}
            required
          />
        </Field>

        <Button type="submit" disabled={busy} className="w-full">
          {busy ? 'Generating RSA-2048 key pair…' : 'Register'}
        </Button>

        <p className="text-center text-sm text-slate-400">
          Already registered?{' '}
          <Link to="/login" className="text-sky-400 hover:underline">
            Log in
          </Link>
        </p>
      </form>
    </div>
  );
}
