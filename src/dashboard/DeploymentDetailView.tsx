import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  Copy,
  ExternalLink,
  History,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { StatusText } from '../components/Brand.tsx';
import { apiFetch, formatBytes, formatDateTime } from '../lib/api.ts';
import type { DeploymentFile, DeploymentSummary, ProjectSummary } from '../types.ts';

interface DeploymentVersionItem {
  id: string;
  version: number;
  status: DeploymentSummary['status'];
  createdAt: string;
  publishedAt: string | null;
  fileCount: number;
  storageSize: number;
  isProduction: boolean;
}

const PIPELINE_STAGES = [
  { key: 'queued', label: 'Queued' },
  { key: 'uploading', label: 'Validating' },
  { key: 'processing', label: 'Extracting' },
  { key: 'published', label: 'Published' },
] as const;

export function DeploymentDetailView({
  deploymentId,
  onBack,
  onSelectDeployment,
  onRedeployProject,
  onNotify,
}: {
  deploymentId: string;
  onBack: () => void;
  onSelectDeployment: (id: string) => void;
  onRedeployProject: (projectId: string) => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const [deployment, setDeployment] = useState<DeploymentSummary | null>(null);
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [files, setFiles] = useState<DeploymentFile[]>([]);
  const [versions, setVersions] = useState<DeploymentVersionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const fetchDetail = useCallback(async () => {
    try {
      const res = await apiFetch<{
        deployment: DeploymentSummary;
        project: ProjectSummary | null;
        files: DeploymentFile[];
        versions: DeploymentVersionItem[];
      }>(`/api/deployments/${deploymentId}`);
      setDeployment(res.deployment);
      setProject(res.project);
      setFiles(res.files);
      setVersions(res.versions);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load deployment details.');
    } finally {
      setLoading(false);
    }
  }, [deploymentId, onNotify]);

  useEffect(() => {
    setLoading(true);
    void fetchDetail();
  }, [fetchDetail]);

  // Poll automatically while job is actively processing
  useEffect(() => {
    if (!deployment) return;
    const isActive =
      deployment.status === 'queued' ||
      deployment.status === 'uploading' ||
      deployment.status === 'processing';
    if (!isActive) return;

    const timer = window.setInterval(() => {
      void fetchDetail();
    }, 650);
    return () => window.clearInterval(timer);
  }, [deployment?.status, fetchDetail]);

  const handleRollback = async () => {
    if (!deployment) return;
    setBusy(true);
    try {
      await apiFetch(`/api/deployments/${deployment.id}/rollback`, { method: 'POST' });
      onNotify('success', `Production switched to version v${deployment.version}.`);
      await fetchDetail();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Rollback failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!deployment) return;
    setBusy(true);
    try {
      await apiFetch(`/api/deployments/${deployment.id}/cancel`, { method: 'POST' });
      onNotify('info', 'Deployment cancellation requested.');
      await fetchDetail();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Could not cancel deployment.');
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      onNotify('success', 'URL copied to clipboard.');
    } catch {
      onNotify('info', val);
    }
  };

  if (loading || !deployment) {
    return (
      <div className="space-y-6">
        <div className="h-32 rounded-[26px] bg-[#E8E8E8]/80 animate-pulse" />
        <div className="h-64 rounded-[26px] bg-[#E8E8E8]/80 animate-pulse" />
      </div>
    );
  }

  const stageOrder = ['queued', 'uploading', 'processing', 'published'];
  const currentIdx = stageOrder.indexOf(deployment.status);
  const canCancel =
    deployment.status === 'queued' ||
    deployment.status === 'uploading' ||
    deployment.status === 'processing';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-[13.5px] text-[#5D5B66] hover:text-[#141123] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {canCancel && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCancel()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-red-200 text-[#B91C1C] text-[13px] font-medium hover:bg-red-50 cursor-pointer"
            >
              <Ban className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
          )}
          {deployment.status === 'published' && !deployment.isProduction && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRollback()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#F8EC9E] text-[#100C20] text-[13px] font-medium hover:bg-[#100C20] hover:text-[#FCFCFC] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Roll back to v{deployment.version}</span>
            </button>
          )}
          {project && (
            <button
              type="button"
              onClick={() => onRedeployProject(project.id)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#E8E8E8] text-[#141123] text-[13px] font-medium hover:bg-[#141123]/10 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Redeploy</span>
            </button>
          )}
          {deployment.status === 'published' && deployment.versionUrl && (
            <a
              href={deployment.isProduction && deployment.publicUrl ? deployment.publicUrl : deployment.versionUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors"
            >
              <span>Open deployment</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>

      {/* Summary Frame */}
      <div className="rounded-[28px] bg-[#100C20] text-[#FCFCFC] p-7 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div>
            <div className="text-[12.5px] text-[#B7B5C6] flex flex-wrap items-center gap-2">
              <span className="font-mono-data">{deployment.id}</span>
              <span aria-hidden="true">·</span>
              <span>{deployment.isProduction ? 'Active production' : `Version v${deployment.version}`}</span>
            </div>
            <h1 className="mt-1.5 text-[28px] font-normal tracking-[-0.03em]">
              {project?.name || 'Project'} — v{deployment.version}
            </h1>
          </div>
          <div className="px-3.5 py-2 rounded-full bg-[#FCFCFC]">
            <StatusText status={deployment.status} />
          </div>
        </div>

        {/* Visual Deployment Timeline */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
          {PIPELINE_STAGES.map((stage, idx) => {
            const done = deployment.status === 'published' || (currentIdx > idx);
            const active = deployment.status === stage.key && deployment.status !== 'published';
            const failedHere = deployment.status === 'failed' && idx === Math.max(0, currentIdx);
            return (
              <div
                key={stage.key}
                className={`rounded-2xl p-3.5 border transition-colors ${
                  done
                    ? 'bg-[#F8EC9E]/12 border-[#F8EC9E]/35 text-[#F8EC9E]'
                    : active
                    ? 'bg-[#A9A5F3]/18 border-[#A9A5F3]/50 text-[#FCFCFC]'
                    : failedHere
                    ? 'bg-red-500/15 border-red-400/40 text-red-200'
                    : 'bg-white/5 border-white/10 text-[#B7B5C6]'
                }`}
              >
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-mono-data">0{idx + 1}</span>
                  {done && <CheckCircle2 className="w-3.5 h-3.5" />}
                </div>
                <div className="mt-1.5 text-[13.5px] font-medium">{stage.label}</div>
              </div>
            );
          })}
        </div>

        {/* Metadata Strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-4 border-t border-white/10 text-[13px]">
          <div>
            <div className="text-[#B7B5C6] text-[12px]">Created</div>
            <div className="mt-1 tabular-nums">{formatDateTime(deployment.createdAt)}</div>
          </div>
          <div>
            <div className="text-[#B7B5C6] text-[12px]">Files Uploaded</div>
            <div className="mt-1 tabular-nums">{deployment.fileCount}</div>
          </div>
          <div>
            <div className="text-[#B7B5C6] text-[12px]">Storage Used</div>
            <div className="mt-1 tabular-nums">{formatBytes(deployment.storageSize)}</div>
          </div>
          <div>
            <div className="text-[#B7B5C6] text-[12px]">Archive</div>
            <div className="mt-1 truncate">{deployment.sourceFileName}</div>
          </div>
        </div>

        {deployment.publicUrl && (
          <div className="rounded-2xl bg-white/6 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11.5px] text-[#B7B5C6] mb-0.5">Live Public URL</div>
              <a
                href={deployment.publicUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono-data text-[13px] text-[#F8EC9E] hover:underline break-all"
              >
                {deployment.publicUrl}
              </a>
            </div>
            <button
              type="button"
              onClick={() => void copyText(deployment.publicUrl!)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/10 hover:bg-white/20 text-[12.5px] shrink-0 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy URL</span>
            </button>
          </div>
        )}

        {deployment.errorMessage && (
          <div className="rounded-2xl bg-red-500/15 border border-red-400/30 p-4 text-[13.5px] text-red-100">
            <strong className="font-medium block mb-1">Deployment Error</strong>
            <span>{deployment.errorMessage}</span>
          </div>
        )}
      </div>

      {/* Deployment Logs + Version History */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 rounded-[26px] bg-[#100C20] text-[#FCFCFC] p-6">
          <div className="text-[14px] font-medium mb-4">Deployment Logs</div>
          <div className="font-mono-data text-[12px] leading-relaxed space-y-2 max-h-[360px] overflow-y-auto night-scroll pr-2">
            {(deployment.logs || []).length === 0 ? (
              <div className="text-[#B7B5C6]">Waiting for queue worker logs...</div>
            ) : (
              (deployment.logs || []).map((log, i) => (
                <div key={i} className="flex items-start gap-3">
                  <span className="text-[#B7B5C6]/65 shrink-0">
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </span>
                  <span
                    className={
                      log.level === 'error'
                        ? 'text-red-300'
                        : log.level === 'success'
                        ? 'text-[#F8EC9E]'
                        : log.level === 'warn'
                        ? 'text-amber-200'
                        : 'text-[#FCFCFC]/90'
                    }
                  >
                    {log.message}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="lg:col-span-4 rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6">
          <div className="flex items-center gap-2 text-[14px] font-medium text-[#141123] mb-4">
            <History className="w-4 h-4 text-[#5D5B66]" />
            <span>Version History</span>
          </div>
          <div className="space-y-2 max-h-[340px] overflow-y-auto night-scroll">
            {versions.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => onSelectDeployment(v.id)}
                className={`w-full text-left p-3 rounded-xl transition-colors cursor-pointer ${
                  v.id === deployment.id
                    ? 'bg-[#100C20] text-[#FCFCFC]'
                    : 'hover:bg-[#E8E8E8] text-[#141123]'
                }`}
              >
                <div className="flex items-center justify-between text-[13px]">
                  <span className="font-mono-data font-medium">v{v.version}</span>
                  <span className="text-[11.5px] opacity-80">
                    {v.isProduction ? 'Live' : v.status}
                  </span>
                </div>
                <div className="mt-0.5 text-[11.5px] opacity-70 tabular-nums">
                  {formatDateTime(v.createdAt)} · {v.fileCount} files
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Extracted File Inventory */}
      {files.length > 0 && (
        <div className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6 overflow-x-auto">
          <div className="text-[15px] font-medium text-[#141123] mb-4">
            Published Files ({files.length})
          </div>
          <table className="w-full text-left text-[13px] min-w-[520px]">
            <thead className="text-[#5D5B66] border-b border-[#141123]/8">
              <tr>
                <th className="py-2.5 font-medium">Path</th>
                <th className="py-2.5 font-medium">Content Type</th>
                <th className="py-2.5 font-medium text-right">Size</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#141123]/6">
              {files.map((f) => (
                <tr key={f.id}>
                  <td className="py-2.5 font-mono-data text-[#141123]">{f.filePath}</td>
                  <td className="py-2.5 text-[#5D5B66]">{f.contentType}</td>
                  <td className="py-2.5 text-right tabular-nums text-[#5D5B66]">
                    {formatBytes(f.size)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
