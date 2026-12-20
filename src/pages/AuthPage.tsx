import React, { useState } from 'react';
import { ArrowLeft, KeyRound, ShieldCheck } from 'lucide-react';
import { BrandMark, SculptureImage } from '../components/Brand.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';
import type { AppRoute } from '../types.ts';

const AUTH_IMAGE = '/src/assets/images/auth_portal_sculpture_1797796228060.jpg';

export function AuthPage({
  mode,
  onNavigate,
  onSuccess,
  onNotify,
}: {
  mode: 'login' | 'register' | 'forgot-password' | 'reset-password' | 'verify-email';
  onNavigate: (route: AppRoute) => void;
  onSuccess: () => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const { config, login, register, claimAdmin, loginWithAdminPasscode } = useAuth();

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [previewToken, setPreviewToken] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [showAdminPanel, setShowAdminPanel] = useState(false);
  const [adminPasscode, setAdminPasscode] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setSubmitting(true);

    try {
      if (mode === 'login') {
        await login(email, password);
        onNotify('success', 'Signed in to GOG Deploy.');
        onSuccess();
      } else if (mode === 'register') {
        const res = await register(displayName, email, password);
        if (res.verificationTokenPreview) {
          setPreviewToken(res.verificationTokenPreview);
          setInfo(
            'Account created. SMTP email is not configured on this server, so you can verify your email right away with the preview token below.'
          );
          onNotify('success', 'Account created! Opening your dashboard.');
          onSuccess();
        } else {
          onNotify('success', 'Account created! Welcome to GOG Deploy.');
          onSuccess();
        }
      } else if (mode === 'forgot-password') {
        const res = await apiFetch<{ message: string; resetTokenPreview?: string }>(
          '/api/auth/forgot-password',
          {
            method: 'POST',
            body: JSON.stringify({ email }),
          }
        );
        setInfo(res.message);
        if (res.resetTokenPreview) {
          setPreviewToken(res.resetTokenPreview);
          setToken(res.resetTokenPreview);
        }
      } else if (mode === 'reset-password') {
        const res = await apiFetch<{ message: string }>('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ token, newPassword: password }),
        });
        onNotify('success', res.message);
        onNavigate('login');
      } else if (mode === 'verify-email') {
        await apiFetch('/api/auth/verify-email', {
          method: 'POST',
          body: JSON.stringify({ token }),
        });
        onNotify('success', 'Your email address has been verified.');
        onSuccess();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdminSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (config?.hasEnvAdminPasscode) {
        await loginWithAdminPasscode(adminPasscode, email || undefined);
        onNotify('success', 'Signed in with administrator passcode.');
      } else {
        await claimAdmin(displayName || 'Platform Admin', email, password);
        onNotify('success', 'Administrator account claimed and ready.');
      }
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Administrator setup failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#E8E8E8] p-4 sm:p-6 flex items-center justify-center">
      <div className="max-w-[1060px] w-full bg-[#100C20] rounded-[36px] p-3 sm:p-4 shadow-[0_32px_90px_rgba(16,12,32,0.22)] grid grid-cols-1 lg:grid-cols-12 items-stretch">
        {/* Left Form Surface */}
        <div className="lg:col-span-7 bg-[#FCFCFC] rounded-[24px] p-7 sm:p-11 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-10">
              <button
                type="button"
                onClick={() => onNavigate('landing')}
                className="inline-flex items-center gap-2 text-[14px] font-medium text-[#141123] cursor-pointer"
              >
                <BrandMark className="w-6 h-6" />
                <span>GOG Deploy</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('landing')}
                className="inline-flex items-center gap-1.5 text-[13px] text-[#5D5B66] hover:text-[#141123] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Home</span>
              </button>
            </div>

            {!showAdminPanel ? (
              <>
                <h1 className="text-[28px] sm:text-[32px] font-normal tracking-[-0.035em] text-[#141123]">
                  {mode === 'login' && 'Welcome back.'}
                  {mode === 'register' && 'Create your account.'}
                  {mode === 'forgot-password' && 'Reset your password.'}
                  {mode === 'reset-password' && 'Choose a new password.'}
                  {mode === 'verify-email' && 'Verify your email.'}
                </h1>
                <p className="mt-2 text-[14.5px] text-[#5D5B66]">
                  {mode === 'login' && 'Sign in to manage projects, deployments, and domains.'}
                  {mode === 'register' && 'Start uploading and hosting static websites with isolated storage.'}
                  {mode === 'forgot-password' && 'Enter your account email to generate a reset token.'}
                  {mode === 'reset-password' && 'Paste your reset token and set a strong new password.'}
                  {mode === 'verify-email' && 'Enter your verification token to confirm your email address.'}
                </p>

                {error && (
                  <div className="mt-5 p-3.5 rounded-2xl bg-red-50 text-[#B91C1C] text-[13.5px] border border-red-200">
                    {error}
                  </div>
                )}

                {info && (
                  <div className="mt-5 p-3.5 rounded-2xl bg-[#100C20] text-[#FCFCFC] text-[13.5px]">
                    <p>{info}</p>
                    {previewToken && (
                      <div className="mt-2.5 p-2.5 rounded-xl bg-white/10 font-mono-data text-[12px] break-all text-[#F8EC9E]">
                        {previewToken}
                      </div>
                    )}
                    {mode === 'forgot-password' && previewToken && (
                      <button
                        type="button"
                        onClick={() => onNavigate('reset-password')}
                        className="mt-3 text-[12.5px] font-medium text-[#F8EC9E] underline cursor-pointer"
                      >
                        Proceed to Reset Password
                      </button>
                    )}
                  </div>
                )}

                <form onSubmit={handleSubmit} className="mt-7 space-y-4">
                  {mode === 'register' && (
                    <div>
                      <label className="block text-[13px] font-medium text-[#141123] mb-1.5">
                        Display name
                      </label>
                      <input
                        type="text"
                        required
                        minLength={2}
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Alex Rivera"
                        className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 border border-transparent focus:border-[#9898EA] focus:bg-[#FCFCFC] text-[14.5px] outline-none transition-colors"
                      />
                    </div>
                  )}

                  {(mode === 'login' || mode === 'register' || mode === 'forgot-password') && (
                    <div>
                      <label className="block text-[13px] font-medium text-[#141123] mb-1.5">
                        Email address
                      </label>
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 border border-transparent focus:border-[#9898EA] focus:bg-[#FCFCFC] text-[14.5px] outline-none transition-colors"
                      />
                    </div>
                  )}

                  {(mode === 'reset-password' || mode === 'verify-email') && (
                    <div>
                      <label className="block text-[13px] font-medium text-[#141123] mb-1.5">
                        Verification / Reset token
                      </label>
                      <input
                        type="text"
                        required
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        placeholder="Paste token"
                        className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 border border-transparent focus:border-[#9898EA] focus:bg-[#FCFCFC] font-mono-data text-[13.5px] outline-none transition-colors"
                      />
                    </div>
                  )}

                  {(mode === 'login' || mode === 'register' || mode === 'reset-password') && (
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="text-[13px] font-medium text-[#141123]">
                          {mode === 'reset-password' ? 'New password' : 'Password'}
                        </label>
                        {mode === 'login' && (
                          <button
                            type="button"
                            onClick={() => onNavigate('forgot-password')}
                            className="text-[12.5px] text-[#5D5B66] hover:text-[#141123] cursor-pointer"
                          >
                            Forgot password?
                          </button>
                        )}
                      </div>
                      <input
                        type="password"
                        required
                        minLength={mode === 'login' ? 1 : 8}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={mode === 'login' ? 'Enter password' : 'Minimum 8 characters'}
                        className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 border border-transparent focus:border-[#9898EA] focus:bg-[#FCFCFC] text-[14.5px] outline-none transition-colors"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[14px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors disabled:opacity-60 cursor-pointer"
                  >
                    {submitting
                      ? 'Working...'
                      : mode === 'login'
                      ? 'Sign in'
                      : mode === 'register'
                      ? 'Create account'
                      : mode === 'forgot-password'
                      ? 'Request reset token'
                      : mode === 'reset-password'
                      ? 'Update password'
                      : 'Verify email'}
                  </button>
                </form>
              </>
            ) : (
              /* Inline First-Run Admin Claim or Env Passcode Sign-In */
              <div>
                <div className="inline-flex items-center gap-2 text-[12.5px] text-[#5D5B66] mb-3">
                  <ShieldCheck className="w-4 h-4 text-[#100C20]" />
                  <span>
                    {config?.hasEnvAdminPasscode
                      ? 'Administrator Passcode Sign-In'
                      : 'First-Run Administrator Setup'}
                  </span>
                </div>
                <h1 className="text-[28px] font-normal tracking-[-0.03em] text-[#141123]">
                  {config?.hasEnvAdminPasscode ? 'Admin Console Access' : 'Claim Administrator Account'}
                </h1>
                <p className="mt-2 text-[14px] text-[#5D5B66] leading-relaxed">
                  {config?.hasEnvAdminPasscode
                    ? 'Enter the server ADMIN_PASSCODE configured in your environment secrets to access the platform admin console.'
                    : 'No administrator exists yet on this server. Create the initial admin account below — this one-time setup locks automatically once claimed.'}
                </p>

                {error && (
                  <div className="mt-4 p-3.5 rounded-2xl bg-red-50 text-[#B91C1C] text-[13.5px] border border-red-200">
                    {error}
                  </div>
                )}

                <form onSubmit={handleAdminSetup} className="mt-6 space-y-4">
                  {config?.hasEnvAdminPasscode ? (
                    <>
                      <div>
                        <label className="block text-[13px] font-medium mb-1.5">Admin passcode</label>
                        <input
                          type="password"
                          required
                          value={adminPasscode}
                          onChange={(e) => setAdminPasscode(e.target.value)}
                          placeholder="Enter ADMIN_PASSCODE"
                          className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 text-[14.5px] outline-none focus:border-[#9898EA] border border-transparent"
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <label className="block text-[13px] font-medium mb-1.5">Display name</label>
                        <input
                          type="text"
                          required
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder="Platform Admin"
                          className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 text-[14.5px] outline-none focus:border-[#9898EA] border border-transparent"
                        />
                      </div>
                      <div>
                        <label className="block text-[13px] font-medium mb-1.5">Email address</label>
                        <input
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="admin@yourdomain.com"
                          className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 text-[14.5px] outline-none focus:border-[#9898EA] border border-transparent"
                        />
                      </div>
                      <div>
                        <label className="block text-[13px] font-medium mb-1.5">
                          Password (min 10 characters)
                        </label>
                        <input
                          type="password"
                          required
                          minLength={10}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Choose a strong admin password"
                          className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 text-[14.5px] outline-none focus:border-[#9898EA] border border-transparent"
                        />
                      </div>
                    </>
                  )}
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[14px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors cursor-pointer"
                  >
                    {submitting
                      ? 'Saving...'
                      : config?.hasEnvAdminPasscode
                      ? 'Verify & enter console'
                      : 'Create administrator account'}
                  </button>
                </form>
              </div>
            )}
          </div>

          <div className="mt-8 pt-6 border-t border-[#141123]/8 flex flex-wrap items-center justify-between gap-3 text-[13px] text-[#5D5B66]">
            {showAdminPanel ? (
              <button
                type="button"
                onClick={() => {
                  setShowAdminPanel(false);
                  setError(null);
                }}
                className="text-[#141123] font-medium hover:underline cursor-pointer"
              >
                Back to standard sign in
              </button>
            ) : mode === 'login' ? (
              <>
                <span>
                  New to GOG Deploy?{' '}
                  <button
                    type="button"
                    onClick={() => onNavigate('register')}
                    className="text-[#141123] font-medium hover:underline cursor-pointer"
                  >
                    Create an account
                  </button>
                </span>
                {(config?.hasEnvAdminPasscode || !config?.hasAdminUser) && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowAdminPanel(true);
                      setError(null);
                    }}
                    className="inline-flex items-center gap-1.5 text-[12.5px] text-[#5D5B66] hover:text-[#141123] cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>
                      {config?.hasEnvAdminPasscode ? 'Admin passcode' : 'First-run admin setup'}
                    </span>
                  </button>
                )}
              </>
            ) : (
              <span>
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => onNavigate('login')}
                  className="text-[#141123] font-medium hover:underline cursor-pointer"
                >
                  Sign in
                </button>
              </span>
            )}
          </div>
        </div>

        {/* Right Sculptural Visual Panel */}
        <div className="hidden lg:flex lg:col-span-5 relative rounded-[24px] overflow-hidden ml-3">
          <SculptureImage
            src={AUTH_IMAGE}
            alt="Layered periwinkle and lilac architectural arches illuminated by soft butter light"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#100C20]/85 via-[#100C20]/15 to-transparent p-8 flex flex-col justify-end text-[#FCFCFC]">
            <p className="text-[20px] font-normal leading-[1.3] tracking-[-0.025em]">
              Isolated accounts. Validated archives. Live URLs in seconds.
            </p>
            <p className="mt-2 text-[13px] text-[#B7B5C6]">
              Every deployed site runs in a sandboxed origin with full version history.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
