/**
 * Thin fetch wrapper. The Vite dev server proxies /api to the Express server,
 * so everything here is same-origin.
 */

const TOKEN_KEY = 'sdt.token';
const USER_KEY = 'sdt.user';

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (token) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  },
};

export const userStore = {
  get: () => {
    try {
      return JSON.parse(localStorage.getItem(USER_KEY) ?? 'null');
    } catch {
      return null;
    }
  },
  set: (user) => localStorage.setItem(USER_KEY, JSON.stringify(user)),
};

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(method, path, { body, form, raw } = {}) {
  const headers = {};
  const token = tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';

  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: form ?? (body ? JSON.stringify(body) : undefined),
  });

  if (raw) {
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new ApiError(err.error ?? `Request failed (${res.status})`, res.status);
    }
    return res.blob();
  }

  const type = res.headers.get('content-type') ?? '';
  const payload = type.includes('application/json') ? await res.json() : null;

  if (!res.ok) throw new ApiError(payload?.error ?? `Request failed (${res.status})`, res.status);
  return payload;
}

export const api = {
  get: (path, opts) => request('GET', path, opts),
  post: (path, body) => request('POST', path, { body }),
  patch: (path, body) => request('PATCH', path, { body }),
  upload: (path, form) => request('POST', path, { form }),
  download: (path) => request('GET', path, { raw: true }),
};
