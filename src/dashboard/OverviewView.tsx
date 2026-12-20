import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Download,
  FolderPlus,
  Plus,
  Upload,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { StatusText } from '../components/Brand.tsx';
import { apiFetch, downloadStarterZip, formatBytes, formatRelative } from '../lib/api.ts';
import type { DashboardOverviewData } from '../types.ts';

export function OverviewView({
  onNewProject,
  onOpenProjects,
  onOpenDeployment,
  onNotify,
}: {
  onNewProject: () => void;
  onOpenProjects: () => void;
  onOpenDeployment: (id: string) => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const [data, setData] = useState<DashboardOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<DashboardOverviewData>('/api/dashboard/overview')
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load overview.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-28 rounded-[24px] bg-[#E8E8E8]/80 animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-28 rounded-[22px] bg-[#E8E8E8]/80 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="p-8 rounded-[24px] bg-red-50 text-[#B91C1C] text-sm">
        {error || 'Dashboard data unavailable.'}
      </div>
    );
  }

  const { stats, chartData, recentDeployments, recentActivity, plan } = data;
  const storagePercent =
    stats.storageLimitBytes > 0
      ? Math.min(100, Math.round((stats.storageUsedBytes / stats.storageLimitBytes) * 100))
      : 0;

  return (
    <div className="space-y-8">
      {/* Primary Overview Action Header */}
      <div className="rounded-[28px] bg-[#100C20] text-[#FCFCFC] p-7 sm:p-9 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
        <div>
          <p className="text-[12.5px] text-[#B7B5C6] mb-1.5">
            {plan.name} plan · {stats.totalProjects} / {stats.projectLimit} projects used
          </p>
          <h1 className="text-[clamp(1.6rem,2.6vw,2.15rem)] font-normal tracking-[-0.03em]">
            Deployment Workspace
          </h1>
          <p className="mt-1.5 text-[14px] text-[#B7B5C6] max-w-lg">
            Upload a ZIP archive to launch a new website or monitor your live deployments and storage.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onNewProject}
            className="inline-flex items-center gap-2 px-6 py-3.5 rounded-full bg-[#F8EC9E] text-[#100C20] text-[14px] font-medium hover:bg-[#FCFCFC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New Project</span>
          </button>
        </div>
      </div>

      {/* Real Database Statistics (Zero Fake Numbers) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-[22px] bg-[#FCFCFC] border border-[#141123]/8 p-6">
          <div className="text-[12.5px] text-[#5D5B66]">Total Projects</div>
          <div className="mt-3 text-[34px] font-normal tracking-[-0.03em] tabular-nums text-[#141123]">
            {stats.totalProjects}
          </div>
          <div className="mt-1 text-[12px] text-[#5D5B66] tabular-nums">
            Limit: {stats.projectLimit}
          </div>
        </div>

        <div className="rounded-[22px] bg-[#FCFCFC] border border-[#141123]/8 p-6">
          <div className="text-[12.5px] text-[#5D5B66]">Successful Deployments</div>
          <div className="mt-3 text-[34px] font-normal tracking-[-0.03em] tabular-nums text-[#141123]">
            {stats.successfulDeployments}
          </div>
          <div className="mt-1 text-[12px] text-[#5D5B66] tabular-nums">
            Published to storage
          </div>
        </div>

        <div className="rounded-[22px] bg-[#FCFCFC] border border-[#141123]/8 p-6">
          <div className="text-[12.5px] text-[#5D5B66]">Failed Deployments</div>
          <div className="mt-3 text-[34px] font-normal tracking-[-0.03em] tabular-nums text-[#141123]">
            {stats.failedDeployments}
          </div>
          <div className="mt-1 text-[12px] text-[#5D5B66] tabular-nums">
            Total attempts: {stats.totalDeployments}
          </div>
        </div>

        <div className="rounded-[22px] bg-[#FCFCFC] border border-[#141123]/8 p-6">
          <div className="text-[12.5px] text-[#5D5B66]">Storage Used</div>
          <div className="mt-3 text-[34px] font-normal tracking-[-0.03em] tabular-nums text-[#141123]">
            {formatBytes(stats.storageUsedBytes)}
          </div>
          <div className="mt-2 h-1.5 rounded-full bg-[#E8E8E8] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#9898EA] transition-all duration-300"
              style={{ width: `${storagePercent}%` }}
            />
          </div>
          <div className="mt-1.5 text-[12px] text-[#5D5B66] tabular-nums">
            of {formatBytes(stats.storageLimitBytes)}
          </div>
        </div>
      </div>

      {/* Onboarding Empty State when account has 0 projects */}
      {stats.totalProjects === 0 && (
        <div className="rounded-[28px] bg-[#E8E8E8] p-8 sm:p-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="max-w-xl">
            <div className="inline-flex items-center gap-2 text-[12.5px] text-[#5D5B66] mb-2">
              <FolderPlus className="w-4 h-4" />
              <span>Ready for your first deployment</span>
            </div>
            <h2 className="text-[22px] font-medium tracking-[-0.025em] text-[#141123]">
              Launch a live website in seconds.
            </h2>
            <p className="mt-2 text-[14px] text-[#5D5B66] leading-relaxed">
              Upload any ZIP containing an <span className="font-mono-data text-[#141123]">index.html</span> file. Don&apos;t have one handy? Download our starter static archive to test the complete extraction, verification, and hosting pipeline.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={async () => {
                try {
                  await downloadStarterZip();
                  onNotify('success', 'Starter website ZIP downloaded.');
                } catch {
                  onNotify('error', 'Failed to download starter archive.');
                }
              }}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-full bg-[#FCFCFC] text-[#141123] text-[13.5px] font-medium border border-[#141123]/12 hover:bg-[#141123]/5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>Download starter ZIP</span>
            </button>
            <button
              type="button"
              onClick={onNewProject}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13.5px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-4 h-4" />
              <span>Upload project</span>
            </button>
          </div>
        </div>
      )}

      {/* Real Deployment Chart (only shown when real history exists) */}
      {chartData.length > 0 && (
        <div className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/8 p-6 sm:p-7">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h2 className="text-[17px] font-medium tracking-[-0.02em] text-[#141123]">
                Deployment History
              </h2>
              <p className="text-[13px] text-[#5D5B66]">
                Actual daily published and failed deployments from your workspace
              </p>
            </div>
          </div>
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(20,17,35,0.08)" vertical={false} />
                <XAxis dataKey="date" tick={{ fill: '#5D5B66', fontSize: 12 }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fill: '#5D5B66', fontSize: 12 }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#100C20',
                    border: 'none',
                    borderRadius: '14px',
                    color: '#FCFCFC',
                    fontSize: '12.5px',
                  }}
                />
                <Bar dataKey="published" name="Published" fill="#9898EA" radius={[6, 6, 0, 0]} />
                <Bar dataKey="failed" name="Failed" fill="#100C20" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Recent Deployments + Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-[26px] bg-[#FCFCFC] border border-[#141123]/8 p-6 sm:p-7">
          <div className="flex items-center justify-between mb-5">
            <h2 className="text-[17px] font-medium tracking-[-0.02em] text-[#141123]">
              Recent Deployments
            </h2>
            {recentDeployments.length > 0 && (
              <button
                type="button"
                onClick={onOpenProjects}
                className="text-[12.5px] text-[#5D5B66] hover:text-[#141123] cursor-pointer"
              >
                View projects
              </button>
            )}
          </div>

          {recentDeployments.length === 0 ? (
            <p className="text-[14px] text-[#5D5B66] py-8 text-center">
              No deployments yet. Upload a website ZIP to see live deployment history here.
            </p>
          ) : (
            <div className="divide-y divide-[#141123]/8">
              {recentDeployments.map((dep) => (
                <button
                  key={dep.id}
                  type="button"
                  onClick={() => onOpenDeployment(dep.id)}
                  className="w-full py-3.5 flex items-center justify-between gap-4 text-left hover:bg-[#E8E8E8]/40 px-2 -mx-2 rounded-xl transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[#141123] truncate">
                      {dep.projectName}
                      <span className="ml-2 font-mono-data text-[12px] font-normal text-[#5D5B66]">
                        v{dep.version}
                      </span>
                    </div>
                    <div className="text-[12.5px] text-[#5D5B66] mt-0.5 truncate">
                      {formatRelative(dep.createdAt)} · {dep.fileCount} files · {formatBytes(dep.storageSize)}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <StatusText status={dep.status} />
                    <ArrowUpRight className="w-4 h-4 text-[#B7B5C6]" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 rounded-[26px] bg-[#FCFCFC] border border-[#141123]/8 p-6 sm:p-7">
          <h2 className="text-[17px] font-medium tracking-[-0.02em] text-[#141123] mb-5">
            Recent Activity
          </h2>
          {recentActivity.length === 0 ? (
            <p className="text-[14px] text-[#5D5B66] py-8 text-center">
              Your workspace activity will appear here as you create projects and deploy.
            </p>
          ) : (
            <div className="space-y-4">
              {recentActivity.map((act) => (
                <div key={act.id} className="pb-3.5 border-b border-[#141123]/6 last:border-0 last:pb-0">
                  <p className="text-[13.5px] text-[#141123] leading-snug">{act.summary}</p>
                  <p className="text-[12px] text-[#5D5B66] mt-1 tabular-nums">
                    {formatRelative(act.createdAt)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
