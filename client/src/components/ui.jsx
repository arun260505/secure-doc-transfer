/**
 * Shared presentation pieces.
 *
 * HashBlock and HashComparison matter more than they look: printing the real
 * 64-character digest, and highlighting exactly which characters differ, is
 * what turns "the system verified it" into something a viewer can check.
 */

export function Panel({ title, subtitle, right, children, className = '' }) {
  return (
    <section className={`rounded-xl border border-edge bg-panel/60 ${className}`}>
      {(title || right) && (
        <header className="flex items-start justify-between gap-4 border-b border-edge px-5 py-3">
          <div>
            {title && <h2 className="font-semibold text-slate-100">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-sm text-slate-400">{subtitle}</p>}
          </div>
          {right}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Button({ variant = 'primary', className = '', ...props }) {
  const styles = {
    primary: 'bg-sky-600 hover:bg-sky-500 text-white disabled:bg-slate-700 disabled:text-slate-500',
    ghost: 'border border-edge text-slate-300 hover:bg-panel disabled:text-slate-600',
    danger: 'bg-rose-600 hover:bg-rose-500 text-white disabled:bg-slate-700 disabled:text-slate-500',
    success: 'bg-emerald-600 hover:bg-emerald-500 text-white disabled:bg-slate-700 disabled:text-slate-500',
  };
  return (
    <button
      {...props}
      className={`rounded-lg px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed ${styles[variant]} ${className}`}
    />
  );
}

export function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-slate-300">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export const inputClass =
  'w-full rounded-lg border border-edge bg-ink px-3 py-2 text-sm text-slate-100 ' +
  'placeholder:text-slate-600 focus:border-sky-500 focus:outline-none';

export function Alert({ kind = 'error', children }) {
  if (!children) return null;
  const styles = {
    error: 'border-rose-800 bg-rose-950/60 text-rose-200',
    warn: 'border-amber-800 bg-amber-950/50 text-amber-200',
    info: 'border-sky-800 bg-sky-950/50 text-sky-200',
    success: 'border-emerald-800 bg-emerald-950/50 text-emerald-200',
  };
  return <div className={`rounded-lg border px-4 py-3 text-sm ${styles[kind]}`}>{children}</div>;
}

export function Stat({ label, value, tone = 'slate' }) {
  const tones = {
    slate: 'text-slate-100',
    green: 'text-emerald-400',
    red: 'text-rose-400',
    amber: 'text-amber-400',
    blue: 'text-sky-400',
  };
  return (
    <div className="rounded-lg border border-edge bg-ink/60 px-3 py-2">
      <div className="text-xs uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-0.5 text-xl font-semibold tabular-nums ${tones[tone]}`}>{value}</div>
    </div>
  );
}

/** A cryptographic value, printed in full so it can be read and compared. */
export function HashBlock({ label, value, tone = 'slate' }) {
  const tones = {
    slate: 'text-slate-200',
    green: 'text-emerald-300',
    red: 'text-rose-300',
    blue: 'text-sky-300',
  };
  return (
    <div>
      <div className="mb-1 text-xs uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`break-all rounded-lg border border-edge bg-ink px-3 py-2 font-mono text-xs leading-relaxed ${tones[tone]}`}>
        {value ?? <span className="text-slate-600">not computed yet</span>}
      </div>
    </div>
  );
}

/**
 * The two hashes side by side, with every differing character marked.
 * This is the visual argument that the document did or did not change.
 */
export function HashComparison({ originalHash, receivedHash, differingPositions = [] }) {
  const diff = new Set(differingPositions);

  const render = (hash, isReceived) =>
    hash.split('').map((ch, i) => (
      <span
        key={i}
        className={
          diff.has(i)
            ? isReceived
              ? 'bg-rose-600/40 text-rose-200'
              : 'bg-slate-700/60 text-slate-300'
            : ''
        }
      >
        {ch}
      </span>
    ));

  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1 text-xs uppercase tracking-wide text-slate-500">
          Original hash — computed by the sender before signing
        </div>
        <div className="break-all rounded-lg border border-edge bg-ink px-3 py-2 font-mono text-xs leading-relaxed">
          {render(originalHash, false)}
        </div>
      </div>
      <div>
        <div className="mb-1 text-xs uppercase tracking-wide text-slate-500">
          Received hash — recomputed from the reassembled packets
        </div>
        <div className="break-all rounded-lg border border-edge bg-ink px-3 py-2 font-mono text-xs leading-relaxed">
          {receivedHash ? render(receivedHash, true) : <span className="text-slate-600">not computed yet</span>}
        </div>
      </div>
      {receivedHash && (
        <p className="text-sm text-slate-400">
          {diff.size === 0
            ? 'Every one of the 64 characters matches — the bytes are identical.'
            : `${diff.size} of 64 characters differ. A single changed bit rewrites most of the digest.`}
        </p>
      )}
    </div>
  );
}

export function StatusBadge({ status }) {
  const map = {
    pending: ['bg-slate-700', 'Pending'],
    signed: ['bg-sky-700', 'Signed'],
    fragmented: ['bg-indigo-700', 'Fragmented'],
    transmitting: ['bg-amber-700', 'Transmitting'],
    reassembled: ['bg-cyan-700', 'Reassembled'],
    verified: ['bg-emerald-700', 'Verified'],
    tampered: ['bg-rose-700', 'Tampered'],
    incomplete: ['bg-amber-700', 'Incomplete'],
    failed: ['bg-rose-800', 'Failed'],
  };
  const [colour, text] = map[status] ?? ['bg-slate-700', status];
  return <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium text-white ${colour}`}>{text}</span>;
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(2)} MB`;
}

export function Spinner({ label = 'Working…' }) {
  return (
    <div className="flex items-center gap-2 text-sm text-slate-400">
      <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-600 border-t-sky-400" />
      {label}
    </div>
  );
}
