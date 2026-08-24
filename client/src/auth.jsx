import { createContext, useContext, useMemo, useState } from 'react';
import { api, tokenStore, userStore } from './api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => userStore.get());

  const value = useMemo(
    () => ({
      user,

      async login(email, password) {
        const data = await api.post('/auth/login', { email, password });
        tokenStore.set(data.token);
        userStore.set(data.user);
        setUser(data.user);
        return data;
      },

      async register(name, email, password) {
        const data = await api.post('/auth/register', { name, email, password });
        tokenStore.set(data.token);
        userStore.set(data.user);
        setUser(data.user);
        return data;
      },

      async logout() {
        await api.post('/auth/logout').catch(() => {});
        tokenStore.clear();
        setUser(null);
      },
    }),
    [user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
