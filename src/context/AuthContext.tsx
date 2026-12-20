import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, setMemorySessionToken } from '../lib/api.ts';
import type { PlanRecord, PublicConfig, PublicUser } from '../types.ts';

interface AuthContextValue {
  user: PublicUser | null;
  plan: PlanRecord | null;
  config: PublicConfig | null;
  storageUsedBytes: number;
  loading: boolean;
  refreshAuth: () => Promise<void>;
  refreshConfig: () => Promise<void>;
  login: (email: string, password: string) => Promise<PublicUser>;
  register: (
    displayName: string,
    email: string,
    password: string
  ) => Promise<{ user: PublicUser; verificationTokenPreview?: string }>;
  claimAdmin: (displayName: string, email: string, password: string) => Promise<PublicUser>;
  loginWithAdminPasscode: (passcode: string, email?: string) => Promise<PublicUser>;
  logout: () => Promise<void>;
  setUser: (user: PublicUser) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [plan, setPlan] = useState<PlanRecord | null>(null);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [storageUsedBytes, setStorageUsedBytes] = useState(0);
  const [loading, setLoading] = useState(true);

  const refreshConfig = useCallback(async () => {
    try {
      const cfg = await apiFetch<PublicConfig>('/api/config/public');
      setConfig(cfg);
    } catch {
      // ignore transient network errors
    }
  }, []);

  const refreshAuth = useCallback(async () => {
    try {
      const data = await apiFetch<{
        user: PublicUser;
        plan: PlanRecord;
        storageUsedBytes: number;
      }>('/api/auth/me');
      setUser(data.user);
      setPlan(data.plan);
      setStorageUsedBytes(data.storageUsedBytes || 0);
    } catch {
      setUser(null);
      setPlan(null);
      setStorageUsedBytes(0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.all([refreshConfig(), refreshAuth()]);
  }, [refreshConfig, refreshAuth]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiFetch<{
      user: PublicUser;
      plan: PlanRecord;
      sessionToken: string;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setMemorySessionToken(res.sessionToken);
    setUser(res.user);
    setPlan(res.plan);
    return res.user;
  }, []);

  const register = useCallback(
    async (displayName: string, email: string, password: string) => {
      const res = await apiFetch<{
        user: PublicUser;
        plan: PlanRecord;
        sessionToken: string;
        verificationTokenPreview?: string;
      }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ displayName, email, password }),
      });
      setMemorySessionToken(res.sessionToken);
      setUser(res.user);
      setPlan(res.plan);
      void refreshConfig();
      return { user: res.user, verificationTokenPreview: res.verificationTokenPreview };
    },
    [refreshConfig]
  );

  const claimAdmin = useCallback(
    async (displayName: string, email: string, password: string) => {
      const res = await apiFetch<{
        user: PublicUser;
        plan: PlanRecord;
        sessionToken: string;
      }>('/api/auth/claim-admin', {
        method: 'POST',
        body: JSON.stringify({ displayName, email, password }),
      });
      setMemorySessionToken(res.sessionToken);
      setUser(res.user);
      setPlan(res.plan);
      void refreshConfig();
      return res.user;
    },
    [refreshConfig]
  );

  const loginWithAdminPasscode = useCallback(
    async (passcode: string, email?: string) => {
      const res = await apiFetch<{
        user: PublicUser;
        plan: PlanRecord;
        sessionToken: string;
      }>('/api/auth/admin-passcode', {
        method: 'POST',
        body: JSON.stringify({ passcode, email }),
      });
      setMemorySessionToken(res.sessionToken);
      setUser(res.user);
      setPlan(res.plan);
      return res.user;
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // clear locally regardless
    }
    setMemorySessionToken(null);
    setUser(null);
    setPlan(null);
    setStorageUsedBytes(0);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        plan,
        config,
        storageUsedBytes,
        loading,
        refreshAuth,
        refreshConfig,
        login,
        register,
        claimAdmin,
        loginWithAdminPasscode,
        logout,
        setUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
