/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { DocsPage } from './pages/DocsPage.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { DashboardShell } from './dashboard/DashboardShell.tsx';
import { ToastNotice } from './components/Brand.tsx';
import type { AppRoute } from './types.ts';

function AppRouter() {
  const { user, loading } = useAuth();
  const [route, setRoute] = useState<AppRoute>('landing');
  const [notice, setNotice] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const notify = useCallback((type: 'success' | 'error' | 'info', message: string) => {
    setNotice({ type, message });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [notice]);

  // Redirect unauthenticated users away from protected dashboard view once auth resolves
  useEffect(() => {
    if (!loading && route === 'dashboard' && !user) {
      setRoute('login');
    }
  }, [loading, route, user]);

  return (
    <>
      {route === 'landing' && (
        <LandingPage
          isAuthenticated={Boolean(user)}
          onNavigate={setRoute}
          onOpenDocs={() => setRoute('docs')}
        />
      )}

      {route === 'docs' && (
        <DocsPage
          onBack={() => setRoute(user ? 'dashboard' : 'landing')}
          onStartDeploying={() => setRoute(user ? 'dashboard' : 'register')}
        />
      )}

      {(route === 'login' ||
        route === 'register' ||
        route === 'forgot-password' ||
        route === 'reset-password' ||
        route === 'verify-email') && (
        <AuthPage
          mode={route}
          onNavigate={setRoute}
          onSuccess={() => setRoute('dashboard')}
          onNotify={notify}
        />
      )}

      {route === 'dashboard' && (
        loading ? (
          <div className="min-h-screen bg-[#100C20] flex items-center justify-center text-[#FCFCFC] text-sm">
            Loading workspace...
          </div>
        ) : user ? (
          <DashboardShell onGoHome={() => setRoute('landing')} onNotify={notify} />
        ) : null
      )}

      <ToastNotice notice={notice} onClose={() => setNotice(null)} />
    </>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppRouter />
    </AuthProvider>
  );
}
