import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Copy,
  ExternalLink,
  Upload,
} from 'lucide-react';
import { StatusText } from '../components/Brand.tsx';
import { apiFetch, formatBytes, formatDateTime } from '../lib/api.ts';
import type { DeploymentSummary, DomainRecord, ProjectSummary } from '../types.ts';

export function ProjectDetailView({
  projectId,
  onBack,
  onRedeploy,
  onOpenDeployment,
  onNotify,
}: {
  projectId: string;
  onBack: () => void;
  onRedeploy: (projectId: string) => void;
  onOpenDeployment: (deploymentId: string) => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [deployments, setDeployments] = useState<DeploymentSummary[]>([]);
  const [domains, setDomains] = useState<DomainRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [spaFallback, setSpaFallback] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        project: ProjectSummary;
        deployments: DeploymentSummary[];
        domains: DomainRecord[];
      }>(`/api/projects/${projectId}`);
      setProject(res.project);
      setDeployments(res.deployments);
      setDomains(res.domains);
      setName(res.project.name);
      setDescription(res.project.description);
      setSpaFallback(res.project.spaFallback);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load project.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [projectId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ project: ProjectSummary }>(`/api/projects/${projectId}`, {
        method: 'PATCH',
        body: JSON.stringify({ name, description, spaFallback }),
      });
      setProject(res.project);
      onNotify('success', 'Project settings saved.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  if (loading || !project) {
    return (
      <div className="space-y-5">
        <div className="h-32 rounded-[26px] bg-[#E8E8E8]/80 animate-pulse" />
        <div className="h-64 rounded-[26px] bg-[#E8E8E8]/80 animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-[13.5px] text-[#5D5B66] hover:text-[#141123] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>All projects</span>
        </button>

        <div className="flex items-center gap-2.5">
          {project.productionUrl && (
            <a
              href={project.productionUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full bg-[#E8E8E8] text-[#141123] text-[13px] font-medium hover:bg-[#141123]/10"
            >
              <span>Open live site</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
          <button
            type="button"
            onClick={() => onRedeploy(project.id)}
            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Deploy new ZIP</span>
          </button>
        </div>
      </div>

      <div className="rounded-[28px] bg-[#100C20] text-[#FCFCFC] p-7 sm:p-8">
        <div className="text-[12.5px] text-[#B7B5C6] font-mono-data">{project.slug}</div>
        <h1 className="mt-1 text-[30px] font-normal tracking-[-0.03em]">{project.name}</h1>
        {project.description && (
          <p className="mt-2 text-[14.5px] text-[#B7B5C6] max-w-2xl">{project.description}</p>
        )}

        <div className="mt-6 pt-6 border-t border-white/10 grid grid-cols-2 sm:grid-cols-4 gap-4 text-[13px]">
          <div>
            <div className="text-[#B7B5C6] text-[12px]">Detected Format</div>
            <div className="mt-1">{project.frameworkHint}</div>
          </div>
          <div>
            <div className="text-[#B7B5C6] text-[12px]">Deployments</div>
            <div className="mt-1 tabular-nums">{project.deploymentCount}</div>
          </div>
          <div>
            <div className="text-[#B7B5C6] text-[12px]">Storage Used</div>
            <div className="mt-1 tabular-nums">{formatBytes(project.storageUsedBytes)}</div>
          </div>
          <div>
            <div className="text-[#B7B5C6] text-[12px]">Custom Domains</div>
            <div className="mt-1 tabular-nums">{domains.length}</div>
          </div>
        </div>

        {project.productionUrl && (
          <div className="mt-6 rounded-2xl bg-white/8 px-4 py-3 flex items-center justify-between gap-3">
            <a
              href={project.productionUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono-data text-[13px] text-[#F8EC9E] hover:underline truncate"
            >
              {project.productionUrl}
            </a>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(project.productionUrl!);
                onNotify('success', 'Copied public URL.');
              }}
              className="inline-flex items-center gap-1.5 text-[12px] text-[#FCFCFC]/80 hover:text-white cursor-pointer shrink-0"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy</span>
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6">
          <h2 className="text-[16px] font-medium text-[#141123] mb-4">Deployment History</h2>
          {deployments.length === 0 ? (
            <div className="py-10 text-center text-[14px] text-[#5D5B66]">
              No deployments uploaded for this project yet.
            </div>
          ) : (
            <div className="divide-y divide-[#141123]/8">
              {deployments.map((dep) => (
                <button
                  key={dep.id}
                  type="button"
                  onClick={() => onOpenDeployment(dep.id)}
                  className="w-full py-3.5 flex items-center justify-between gap-4 text-left hover:bg-[#E8E8E8]/45 px-2 -mx-2 rounded-xl transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[#141123]">
                      <span className="font-mono-data">v{dep.version}</span>
                      {dep.id === project.productionDeploymentId && (
                        <span className="ml-2 text-[12px] text-[#166534] font-normal">
                          · Production
                        </span>
                      )}
                    </div>
                    <div className="text-[12px] text-[#5D5B66] mt-0.5 tabular-nums">
                      {formatDateTime(dep.createdAt)} · {dep.fileCount} files · {formatBytes(dep.storageSize)}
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

        <form
          onSubmit={handleSave}
          className="lg:col-span-5 rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6 space-y-4 h-fit"
        >
          <h2 className="text-[16px] font-medium text-[#141123]">Project Settings</h2>
          <div>
            <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1">
              Project name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none focus:border-[#9898EA] border border-transparent"
            />
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1">
              Description
            </label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none focus:border-[#9898EA] border border-transparent resize-none"
            />
          </div>
          <label className="flex items-start gap-2.5 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={spaFallback}
              onChange={(e) => setSpaFallback(e.target.checked)}
              className="mt-1 accent-[#100C20]"
            />
            <span className="text-[13px] text-[#141123]">
              Enable SPA fallback routing to index.html
            </span>
          </label>
          <button
            type="submit"
            disabled={saving}
            className="w-full py-2.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13.5px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors cursor-pointer"
          >
            {saving ? 'Saving...' : 'Save settings'}
          </button>
        </form>
      </div>
    </div>
  );
}
