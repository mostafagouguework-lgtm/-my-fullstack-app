import React, { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { StatusText } from '../components/Brand.tsx';
import { apiFetch, formatBytes, formatDateTime } from '../lib/api.ts';
import type { DeploymentSummary } from '../types.ts';

export function DeploymentsListView({
  onOpenDeployment,
}: {
  onOpenDeployment: (id: string) => void;
}) {
  const [deployments, setDeployments] = useState<DeploymentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'published' | 'failed' | 'queued'>('all');

  useEffect(() => {
    apiFetch<{ deployments: DeploymentSummary[] }>('/api/deployments')
      .then((res) => setDeployments(res.deployments))
      .finally(() => setLoading(false));
  }, []);

  const filtered = deployments.filter((d) => {
    if (filter === 'all') return true;
    if (filter === 'queued') {
      return d.status === 'queued' || d.status === 'uploading' || d.status === 'processing';
    }
    return d.status === filter;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-normal tracking-[-0.03em] text-[#141123]">
            Deployments
          </h1>
          <p className="text-[14px] text-[#5D5B66]">
            Complete archive history across all your websites
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-full bg-[#E8E8E8] w-fit">
          {(
            [
              ['all', 'All'],
              ['published', 'Published'],
              ['queued', 'In progress'],
              ['failed', 'Failed'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setFilter(val)}
              className={`px-3.5 py-1.5 rounded-full text-[12.5px] transition-colors cursor-pointer whitespace-nowrap ${
                filter === val ? 'bg-[#100C20] text-[#FCFCFC] font-medium' : 'text-[#5D5B66]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 overflow-x-auto">
        {loading ? (
          <div className="p-10 text-center text-[14px] text-[#5D5B66]">Loading deployments...</div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-[14px] text-[#5D5B66]">
            No deployments match the selected filter.
          </div>
        ) : (
          <table className="w-full text-left text-[13.5px] min-w-[680px]">
            <thead className="text-[#5D5B66] border-b border-[#141123]/8">
              <tr>
                <th className="px-6 py-3.5 font-medium">Project</th>
                <th className="px-4 py-3.5 font-medium">Version</th>
                <th className="px-4 py-3.5 font-medium">Status</th>
                <th className="px-4 py-3.5 font-medium">Assets</th>
                <th className="px-4 py-3.5 font-medium">Created</th>
                <th className="px-6 py-3.5 font-medium text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#141123]/6">
              {filtered.map((dep) => (
                <tr
                  key={dep.id}
                  onClick={() => onOpenDeployment(dep.id)}
                  className="hover:bg-[#E8E8E8]/45 cursor-pointer transition-colors"
                >
                  <td className="px-6 py-3.5 font-medium text-[#141123]">
                    {dep.projectName}
                    {dep.isProduction && (
                      <span className="ml-2 text-[11.5px] font-normal text-[#166534]">
                        · Live
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3.5 font-mono-data text-[#5D5B66]">v{dep.version}</td>
                  <td className="px-4 py-3.5">
                    <StatusText status={dep.status} />
                  </td>
                  <td className="px-4 py-3.5 tabular-nums text-[#5D5B66]">
                    {dep.fileCount} files · {formatBytes(dep.storageSize)}
                  </td>
                  <td className="px-4 py-3.5 tabular-nums text-[#5D5B66]">
                    {formatDateTime(dep.createdAt)}
                  </td>
                  <td className="px-6 py-3.5 text-right">
                    <ArrowUpRight className="w-4 h-4 text-[#5D5B66] inline-block" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
