import React, { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { apiFetch, formatBytes, formatDateTime, formatPrice } from '../lib/api.ts';
import type { ActivityLog, PlanRecord, PublicUser } from '../types.ts';

interface AdminOverviewResponse {
  stats: {
    totalUsers: number;
    activeUsers: number;
    suspendedUsers: number;
    totalProjects: number;
    totalDeployments: number;
    successfulDeployments: number;
    failedDeployments: number;
    totalStorageBytes: number;
    totalDomains: number;
    queue: { queued: number; active: number; totalProcessed: number };
  };
  plans: PlanRecord[];
  platformConfig: {
    paymentsEnabled: boolean;
    smtpConfigured: boolean;
    baseDomain: string;
    registrationOpen: boolean;
    maintenanceMode: boolean;
    maxUploadBytesDefault: number;
  };
  recentActivity: ActivityLog[];
  recentFailures: {
    id: string;
    projectId: string;
    version: number;
    errorMessage: string | null;
    createdAt: string;
  }[];
}

interface AdminUserRow extends PublicUser {
  projectCount: number;
  deploymentCount: number;
  storageUsedBytes: number;
}

export function AdminView({
  onNotify,
}: {
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'overview' | 'users' | 'plans' | 'errors'>('overview');

  const load = async () => {
    try {
      const [ov, usr] = await Promise.all([
        apiFetch<AdminOverviewResponse>('/api/admin/overview'),
        apiFetch<{ users: AdminUserRow[] }>('/api/admin/users'),
      ]);
      setOverview(ov);
      setUsers(usr.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load admin console.');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const toggleUserStatus = async (u: AdminUserRow) => {
    const next = u.status === 'active' ? 'suspended' : 'active';
    try {
      await apiFetch(`/api/admin/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      onNotify('success', `${u.email} is now ${next}.`);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const changeUserPlan = async (userId: string, planId: string) => {
    try {
      await apiFetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ planId }),
      });
      onNotify('success', 'User plan updated.');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Plan update failed.');
    }
  };

  const updatePlanLimit = async (plan: PlanRecord, field: 'projectLimit' | 'priceMonthlyCents', raw: string) => {
    const val = Number(raw);
    if (!Number.isFinite(val) || val < 0) return;
    try {
      await apiFetch(`/api/admin/plans/${plan.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ [field]: val }),
      });
      onNotify('success', `Updated ${plan.name} plan.`);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Could not update plan.');
    }
  };

  const toggleConfig = async (key: 'registrationOpen' | 'maintenanceMode', value: boolean) => {
    try {
      await apiFetch('/api/admin/config', {
        method: 'PATCH',
        body: JSON.stringify({ [key]: value }),
      });
      onNotify('success', 'Platform configuration saved.');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Could not save config.');
    }
  };

  if (error) {
    return (
      <div className="p-8 rounded-[26px] bg-red-50 text-[#B91C1C] text-sm">
        {error}
      </div>
    );
  }

  if (!overview) {
    return <div className="h-64 rounded-[26px] bg-[#E8E8E8]/80 animate-pulse" />;
  }

  const { stats, plans, platformConfig, recentFailures } = overview;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[12.5px] text-[#5D5B66] mb-1">
            <ShieldCheck className="w-4 h-4 text-[#100C20]" />
            <span>Administrator Console</span>
          </div>
          <h1 className="text-[28px] font-normal tracking-[-0.03em] text-[#141123]">
            Platform Operations
          </h1>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-full bg-[#E8E8E8] w-fit">
          {(
            [
              ['overview', 'Overview'],
              ['users', 'Users'],
              ['plans', 'Plans'],
              ['errors', 'Errors'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-3.5 py-1.5 rounded-full text-[12.5px] transition-colors cursor-pointer ${
                tab === id ? 'bg-[#100C20] text-[#FCFCFC] font-medium' : 'text-[#5D5B66]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-[22px] bg-[#FCFCFC] border border-[#141123]/8 p-5">
              <div className="text-[12px] text-[#5D5B66]">Registered Users</div>
              <div className="mt-2 text-[30px] font-normal tabular-nums">{stats.totalUsers}</div>
              <div className="text-[12px] text-[#5D5B66] tabular-nums">
                {stats.activeUsers} active · {stats.suspendedUsers} suspended
              </div>
            </div>
            <div className="rounded-[22px] bg-[#FCFCFC] border border-[#141123]/8 p-5">
              <div className="text-[12px] text-[#5D5B66]">Total Projects</div>
              <div className="mt-2 text-[30px] font-normal tabular-nums">{stats.totalProjects}</div>
              <div className="text-[12px] text-[#5D5B66] tabular-nums">
                {stats.totalDomains} custom domains
              </div>
            </div>
            <div className="rounded-[22px] bg-[#FCFCFC] border border-[#141123]/8 p-5">
              <div className="text-[12px] text-[#5D5B66]">Deployments</div>
              <div className="mt-2 text-[30px] font-normal tabular-nums">{stats.totalDeployments}</div>
              <div className="text-[12px] text-[#5D5B66] tabular-nums">
                {stats.successfulDeployments} published · {stats.failedDeployments} failed
              </div>
            </div>
            <div className="rounded-[22px] bg-[#FCFCFC] border border-[#141123]/8 p-5">
              <div className="text-[12px] text-[#5D5B66]">Total Storage</div>
              <div className="mt-2 text-[30px] font-normal tabular-nums">
                {formatBytes(stats.totalStorageBytes)}
              </div>
              <div className="text-[12px] text-[#5D5B66] tabular-nums">
                Queue: {stats.queue.queued} queued / {stats.queue.active} active
              </div>
            </div>
          </div>

          <div className="rounded-[26px] bg-[#100C20] text-[#FCFCFC] p-6 grid grid-cols-1 sm:grid-cols-2 gap-6">
            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <div className="text-[14.5px] font-medium">Open Registration</div>
                <div className="text-[12.5px] text-[#B7B5C6]">
                  Allow new users to create GOG Deploy accounts
                </div>
              </div>
              <input
                type="checkbox"
                checked={platformConfig.registrationOpen}
                onChange={(e) => void toggleConfig('registrationOpen', e.target.checked)}
                className="w-5 h-5 accent-[#F8EC9E]"
              />
            </label>

            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <div className="text-[14.5px] font-medium">Maintenance Mode</div>
                <div className="text-[12.5px] text-[#B7B5C6]">
                  Flag instance for scheduled platform maintenance
                </div>
              </div>
              <input
                type="checkbox"
                checked={platformConfig.maintenanceMode}
                onChange={(e) => void toggleConfig('maintenanceMode', e.target.checked)}
                className="w-5 h-5 accent-[#F8EC9E]"
              />
            </label>
          </div>
        </div>
      )}

      {tab === 'users' && (
        <div className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 overflow-x-auto">
          <table className="w-full text-left text-[13px] min-w-[700px]">
            <thead className="text-[#5D5B66] border-b border-[#141123]/8">
              <tr>
                <th className="px-6 py-3.5 font-medium">Account</th>
                <th className="px-4 py-3.5 font-medium">Role</th>
                <th className="px-4 py-3.5 font-medium">Plan</th>
                <th className="px-4 py-3.5 font-medium">Usage</th>
                <th className="px-4 py-3.5 font-medium">Status</th>
                <th className="px-6 py-3.5 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#141123]/6">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="px-6 py-3.5">
                    <div className="font-medium text-[#141123]">{u.displayName}</div>
                    <div className="text-[12px] text-[#5D5B66]">{u.email}</div>
                  </td>
                  <td className="px-4 py-3.5 text-[#5D5B66]">{u.role}</td>
                  <td className="px-4 py-3.5">
                    <select
                      value={u.planId}
                      onChange={(e) => void changeUserPlan(u.id, e.target.value)}
                      className="px-2.5 py-1 rounded-lg bg-[#E8E8E8] text-[12.5px] outline-none"
                    >
                      {plans.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-3.5 tabular-nums text-[#5D5B66]">
                    {u.projectCount} proj · {formatBytes(u.storageUsedBytes)}
                  </td>
                  <td className="px-4 py-3.5">
                    <span
                      className={`text-[12.5px] font-medium ${
                        u.status === 'active' ? 'text-[#166534]' : 'text-[#B91C1C]'
                      }`}
                    >
                      {u.status}
                    </span>
                  </td>
                  <td className="px-6 py-3.5 text-right">
                    <button
                      type="button"
                      onClick={() => void toggleUserStatus(u)}
                      className="px-3 py-1.5 rounded-full bg-[#E8E8E8] hover:bg-[#100C20] hover:text-[#FCFCFC] text-[12px] font-medium transition-colors cursor-pointer"
                    >
                      {u.status === 'active' ? 'Suspend' : 'Restore'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'plans' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {plans.map((plan) => (
            <div
              key={plan.id}
              className="rounded-[24px] bg-[#FCFCFC] border border-[#141123]/10 p-6 space-y-4"
            >
              <div>
                <h3 className="text-[18px] font-medium text-[#141123]">{plan.name}</h3>
                <p className="text-[13px] text-[#5D5B66]">
                  {formatPrice(plan.priceMonthlyCents, plan.currency)} / month
                </p>
              </div>
              <div>
                <label className="block text-[12px] text-[#5D5B66] mb-1">
                  Price (cents / month)
                </label>
                <input
                  type="number"
                  defaultValue={plan.priceMonthlyCents}
                  onBlur={(e) => void updatePlanLimit(plan, 'priceMonthlyCents', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#E8E8E8]/70 font-mono-data text-[13px] outline-none"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#5D5B66] mb-1">Project limit</label>
                <input
                  type="number"
                  defaultValue={plan.projectLimit}
                  onBlur={(e) => void updatePlanLimit(plan, 'projectLimit', e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#E8E8E8]/70 font-mono-data text-[13px] outline-none"
                />
              </div>
              <div className="text-[12px] text-[#5D5B66] tabular-nums">
                Storage limit: {formatBytes(plan.storageLimitBytes)}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'errors' && (
        <div className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6">
          <h2 className="text-[16px] font-medium text-[#141123] mb-4">
            Recent Deployment Failures
          </h2>
          {recentFailures.length === 0 ? (
            <p className="text-[14px] text-[#5D5B66] py-8 text-center">
              No failed deployments recorded.
            </p>
          ) : (
            <div className="divide-y divide-[#141123]/8">
              {recentFailures.map((f) => (
                <div key={f.id} className="py-3.5">
                  <div className="text-[13px] font-medium text-[#B91C1C]">
                    {f.errorMessage || 'Deployment failed'}
                  </div>
                  <div className="text-[12px] text-[#5D5B66] font-mono-data mt-1">
                    {f.id} · v{f.version} · {formatDateTime(f.createdAt)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
