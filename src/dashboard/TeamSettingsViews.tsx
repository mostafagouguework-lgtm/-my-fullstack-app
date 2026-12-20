import React, { useEffect, useState } from 'react';
import { CheckCircle2, Mail, Trash2, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch, formatBytes, formatDateTime, formatPrice } from '../lib/api.ts';
import type { PlanRecord, TeamMember } from '../types.ts';

export function TeamView({
  onNotify,
}: {
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const { user } = useAuth();
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [plan, setPlan] = useState<PlanRecord | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'viewer' | 'developer' | 'admin'>('developer');
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await apiFetch<{ members: TeamMember[]; plan: PlanRecord }>('/api/team');
      setMembers(res.members);
      setPlan(res.plan);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/team', {
        method: 'POST',
        body: JSON.stringify({ email, role }),
      });
      setEmail('');
      onNotify('success', `Invitation recorded for ${email}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to invite collaborator.');
    }
  };

  const handleRemove = async (id: string) => {
    try {
      await apiFetch(`/api/team/${id}`, { method: 'DELETE' });
      onNotify('success', 'Collaborator removed.');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to remove member.');
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-[28px] font-normal tracking-[-0.03em] text-[#141123]">Team</h1>
        <p className="text-[14px] text-[#5D5B66]">
          {plan ? `${members.length + 1} / ${plan.teamMemberLimit} seats used on ${plan.name} plan` : 'Manage collaborators in your workspace'}
        </p>
      </div>

      <form
        onSubmit={handleInvite}
        className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
      >
        <div className="sm:col-span-6">
          <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1.5">
            Collaborator email
          </label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="teammate@company.com"
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none"
          />
        </div>
        <div className="sm:col-span-3">
          <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1.5">Role</label>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as 'viewer' | 'developer' | 'admin')}
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none"
          >
            <option value="viewer">Viewer</option>
            <option value="developer">Developer</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <div className="sm:col-span-3">
          <button
            type="submit"
            className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13.5px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Invite</span>
          </button>
        </div>
        {error && <div className="sm:col-span-12 text-[13px] text-[#B91C1C]">{error}</div>}
      </form>

      <div className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 divide-y divide-[#141123]/8">
        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <div className="text-[14.5px] font-medium text-[#141123]">{user?.displayName}</div>
            <div className="text-[12.5px] text-[#5D5B66]">{user?.email} · Owner</div>
          </div>
          <span className="text-[12.5px] text-[#166534] font-medium">Active</span>
        </div>

        {members.map((m) => (
          <div key={m.id} className="p-5 flex items-center justify-between gap-4">
            <div>
              <div className="text-[14.5px] font-medium text-[#141123]">{m.email}</div>
              <div className="text-[12.5px] text-[#5D5B66]">
                {m.role} · {m.status} · Invited {formatDateTime(m.invitedAt)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleRemove(m.id)}
              className="p-2 rounded-lg text-[#5D5B66] hover:bg-red-50 hover:text-[#B91C1C] cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SettingsView({
  onNotify,
}: {
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const { user, plan, config, storageUsedBytes, refreshAuth, setUser, claimAdmin } = useAuth();
  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [bio, setBio] = useState(user?.bio || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [verifyPreview, setVerifyPreview] = useState<string | null>(null);
  const [verifyTokenInput, setVerifyTokenInput] = useState('');
  const [adminPasscode, setAdminPasscode] = useState('');

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await claimAdmin(adminPasscode);
      setAdminPasscode('');
      onNotify('success', 'This account is now the GOG Deploy administrator.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Administrator claim failed.');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ user: typeof user }>('/api/settings/profile', {
        method: 'PATCH',
        body: JSON.stringify({ displayName, bio }),
      });
      if (res.user) setUser(res.user);
      onNotify('success', 'Profile updated.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update profile.');
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ message: string }>('/api/settings/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      onNotify('success', res.message);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to change password.');
    }
  };

  const handleRequestVerify = async () => {
    try {
      const res = await apiFetch<{ message: string; verificationTokenPreview?: string }>(
        '/api/auth/request-verification',
        { method: 'POST' }
      );
      if (res.verificationTokenPreview) {
        setVerifyPreview(res.verificationTokenPreview);
        setVerifyTokenInput(res.verificationTokenPreview);
      }
      onNotify('info', res.message);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Could not request verification.');
    }
  };

  const handleConfirmVerify = async () => {
    try {
      await apiFetch('/api/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: verifyTokenInput }),
      });
      setVerifyPreview(null);
      setVerifyTokenInput('');
      await refreshAuth();
      onNotify('success', 'Email verified successfully.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Invalid verification token.');
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-[28px] font-normal tracking-[-0.03em] text-[#141123]">
          Account Settings
        </h1>
        <p className="text-[14px] text-[#5D5B66]">
          Manage your profile, email verification, password, and plan quotas.
        </p>
      </div>

      {/* Plan Summary */}
      {plan && (
        <div className="rounded-[26px] bg-[#100C20] text-[#FCFCFC] p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="text-[12px] text-[#B7B5C6]">Active Plan</div>
            <div className="text-[22px] font-normal tracking-[-0.02em] mt-0.5">
              {plan.name} · {formatPrice(plan.priceMonthlyCents, plan.currency)}/mo
            </div>
            <div className="text-[13px] text-[#B7B5C6] mt-1 tabular-nums">
              {formatBytes(storageUsedBytes)} / {formatBytes(plan.storageLimitBytes)} used · {plan.projectLimit} projects max
            </div>
          </div>
          <span className="text-[12.5px] text-[#F8EC9E] whitespace-nowrap">
            Role: {user?.role}
          </span>
        </div>
      )}

      {config && !config.hasAdminUser && (
        <div className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6 space-y-3">
          <div>
            <h2 className="text-[16px] font-medium text-[#141123]">First Administrator Setup</h2>
            <p className="mt-1 text-[13px] text-[#5D5B66]">
              The first administrator can only be claimed once, from a signed-in account with a verified email.
            </p>
          </div>
          {!config?.hasEnvAdminPasscode ? (
            <p className="text-[13px] text-[#B91C1C]">Administrator bootstrap is not configured by the platform operator yet.</p>
          ) : !user?.emailVerified ? (
            <p className="text-[13px] text-[#5D5B66]">Verify your email address below first, then return here to claim administrator access.</p>
          ) : (
            <form onSubmit={handleClaimAdmin} className="space-y-3">
              <div>
                <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1">One-time administrator passcode</label>
                <input
                  type="password"
                  required
                  minLength={12}
                  value={adminPasscode}
                  onChange={(e) => setAdminPasscode(e.target.value)}
                  autoComplete="off"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none"
                  placeholder="Enter the platform bootstrap passcode"
                />
              </div>
              <button type="submit" className="px-5 py-2.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13.5px] font-medium cursor-pointer">
                Claim first administrator
              </button>
            </form>
          )}
        </div>
      )}

      {/* Email Verification */}
      <div className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[15px] font-medium text-[#141123]">Email Verification</div>
            <div className="text-[13px] text-[#5D5B66]">{user?.email}</div>
          </div>
          {user?.emailVerified ? (
            <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#166534]">
              <CheckCircle2 className="w-4 h-4" />
              Verified
            </span>
          ) : (
            <button
              type="button"
              onClick={() => void handleRequestVerify()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#E8E8E8] text-[#141123] text-[13px] font-medium hover:bg-[#100C20] hover:text-[#FCFCFC] transition-colors cursor-pointer"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Verify email</span>
            </button>
          )}
        </div>

        {verifyPreview && (
          <div className="p-4 rounded-2xl bg-[#E8E8E8] space-y-3">
            <div className="text-[12.5px] text-[#5D5B66]">
              SMTP is not configured on this server. Confirm with the preview token:
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={verifyTokenInput}
                onChange={(e) => setVerifyTokenInput(e.target.value)}
                className="flex-1 px-3 py-2 rounded-xl bg-[#FCFCFC] font-mono-data text-[12.5px] outline-none"
              />
              <button
                type="button"
                onClick={() => void handleConfirmVerify()}
                className="px-4 py-2 rounded-full bg-[#100C20] text-[#FCFCFC] text-[12.5px] font-medium cursor-pointer"
              >
                Confirm
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Profile Form */}
      <form
        onSubmit={handleSaveProfile}
        className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6 space-y-4"
      >
        <h2 className="text-[16px] font-medium text-[#141123]">Profile</h2>
        <div>
          <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1">Display name</label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none"
          />
        </div>
        <div>
          <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1">Bio</label>
          <input
            type="text"
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            placeholder="Frontend developer, designer, studio..."
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none"
          />
        </div>
        <button
          type="submit"
          className="px-5 py-2.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13.5px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors cursor-pointer"
        >
          Save profile
        </button>
      </form>

      {/* Password Form */}
      <form
        onSubmit={handleChangePassword}
        className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6 space-y-4"
      >
        <h2 className="text-[16px] font-medium text-[#141123]">Change Password</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1">
              Current password
            </label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none"
            />
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1">
              New password
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none"
            />
          </div>
        </div>
        <button
          type="submit"
          className="px-5 py-2.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13.5px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors cursor-pointer"
        >
          Update password
        </button>
      </form>
    </div>
  );
}
