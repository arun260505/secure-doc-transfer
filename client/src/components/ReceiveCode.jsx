/**
 * The recipient's receive code.
 *
 * A sender cannot pick you from a list — they have to type the code you read
 * out to them. It changes every time you log in, and you can throw it away
 * and take a new one at any moment.
 *
 * This is addressing, not authentication: holding your code lets someone send
 * a document TO you, never read anything FROM you. What it prevents is the
 * mistake that cannot be undone — a document going to the wrong person.
 */

import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Alert, Button, Panel, Spinner } from './ui.jsx';

export default function ReceiveCode() {
  const [code, setCode] = useState(null);
  const [issuedAt, setIssuedAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api
      .get('/auth/receive-code')
      .then((d) => {
        setCode(d.receiveCode);
        setIssuedAt(d.issuedAt);
      })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function refresh() {
    setBusy(true);
    setError('');
    try {
      const d = await api.post('/auth/receive-code/refresh');
      setCode(d.receiveCode);
      setIssuedAt(d.issuedAt);
      setCopied(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not reach the clipboard — read the code out instead.');
    }
  }

  return (
    <Panel
      title="Your receive code"
      subtitle="Read this out to whoever is sending you a document"
      right={
        <Button variant="ghost" onClick={refresh} disabled={busy}>
          {busy ? 'Generating…' : 'Generate new code'}
        </Button>
      }
    >
      <div className="space-y-4">
        <Alert>{error}</Alert>

        {!code && !error ? (
          <Spinner label="Loading your code…" />
        ) : (
          <div className="flex flex-wrap items-center gap-4">
            <div className="rounded-xl border border-sky-800 bg-sky-950/40 px-6 py-4">
              <div className="font-mono text-3xl font-semibold tracking-[0.25em] text-sky-300">
                {code}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <Button variant="ghost" onClick={copy}>
                {copied ? 'Copied' : 'Copy'}
              </Button>
              {issuedAt && (
                <span className="text-xs text-slate-500">
                  issued {new Date(issuedAt).toLocaleTimeString()}
                </span>
              )}
            </div>
          </div>
        )}

        <Alert kind="info">
          This code changes <strong>every time you log in</strong>, and generating a new one kills the old
          one immediately. A sender who has an out-of-date code simply cannot address a document to you —
          which is what stops a file going to the wrong person.
        </Alert>

        <p className="text-sm text-slate-400">
          Anyone holding this code can send you a document. Nobody holding it can read anything of
          yours — it is an address, not a password.
        </p>
      </div>
    </Panel>
  );
}
