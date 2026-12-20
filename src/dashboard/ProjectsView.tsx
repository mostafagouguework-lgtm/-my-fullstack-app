import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  ExternalLink,
  FolderOpen,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Edit3,
} from 'lucide-react';
import { StatusText } from '../components/Brand.tsx';
import { apiFetch, formatBytes, formatRelative } from '../lib/api.ts';
import type { ProjectSummary } from '../types.ts';

export function ProjectsView({
  onNewProject,
  onOpenProject,
  onRedeployProject,
  onNotify,
}: {
  onNewProject: () => void;
  onOpenProject: (projectId: string) => void;
  onRedeployProject: (projectId: string) => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'updated' | 'name' | 'storage'>('updated');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'failed' | 'none'>('all');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<ProjectSummary | null>(null);

  const loadProjects = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ projects: ProjectSummary[] }>('/api/projects');
      setProjects(res.projects);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load projects.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProjects();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects
      .filter((p) => {
        if (q && !p.name.toLowerCase().includes(q) && !p.slug.toLowerCase().includes(q)) {
          return false;
        }
        if (statusFilter === 'published' && p.latestDeployment?.status !== 'published') return false;
        if (statusFilter === 'failed' && p.latestDeployment?.status !== 'failed') return false;
        if (statusFilter === 'none' && p.latestDeployment !== null) return false;
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        if (sortBy === 'storage') return b.storageUsedBytes - a.storageUsedBytes;
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });
  }, [projects, search, sortBy, statusFilter]);

  const handleRename = async (project: ProjectSummary) => {
    const nextName = renameValue.trim();
    if (!nextName || nextName.length < 2) {
      onNotify('error', 'Project name must be at least 2 characters.');
      return;
    }
    try {
      await apiFetch(`/api/projects/${project.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: nextName }),
      });
      setRenamingId(null);
      onNotify('success', `Renamed project to "${nextName}".`);
      void loadProjects();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to rename project.');
    }
  };

  const handleDelete = async () => {
    if (!confirmDelete) return;
    try {
      await apiFetch(`/api/projects/${confirmDelete.id}`, { method: 'DELETE' });
      onNotify('success', `Deleted "${confirmDelete.name}" and removed hosted files.`);
      setConfirmDelete(null);
      void loadProjects();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to delete project.');
    }
  };

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      onNotify('success', 'Public URL copied to clipboard.');
    } catch {
      onNotify('info', url);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-normal tracking-[-0.03em] text-[#141123]">
            My Projects
          </h1>
          <p className="text-[14px] text-[#5D5B66]">
            {projects.length} project{projects.length === 1 ? '' : 's'} in your account
          </p>
        </div>

        <button
          type="button"
          onClick={onNewProject}
          className="inline-flex items-center gap-2 px-5 py-3 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13.5px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>New Project</span>
        </button>
      </div>

      {/* Filter, Search, Sort Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-[#5D5B66] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search projects or slugs..."
            className="w-full pl-10 pr-4 py-2.5 rounded-full bg-[#FCFCFC] border border-[#141123]/10 text-[13.5px] outline-none focus:border-[#9898EA]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 rounded-full bg-[#E8E8E8]">
            {(
              [
                ['all', 'All'],
                ['published', 'Published'],
                ['failed', 'Failed'],
                ['none', 'Unpublished'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`px-3.5 py-1.5 rounded-full text-[12.5px] transition-colors cursor-pointer whitespace-nowrap ${
                  statusFilter === val
                    ? 'bg-[#100C20] text-[#FCFCFC] font-medium'
                    : 'text-[#5D5B66] hover:text-[#141123]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'updated' | 'name' | 'storage')}
            aria-label="Sort projects"
            className="px-3.5 py-2 rounded-full bg-[#FCFCFC] border border-[#141123]/10 text-[13px] outline-none cursor-pointer"
          >
            <option value="updated">Sort: Recent</option>
            <option value="name">Sort: Name</option>
            <option value="storage">Sort: Storage</option>
          </select>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-56 rounded-[24px] bg-[#E8E8E8]/80 animate-pulse" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-[28px] bg-[#E8E8E8] p-12 text-center">
          <h2 className="text-[20px] font-medium text-[#141123]">
            {projects.length === 0 ? 'No projects created yet' : 'No matching projects'}
          </h2>
          <p className="mt-2 text-[14px] text-[#5D5B66] max-w-md mx-auto">
            {projects.length === 0
              ? 'Create your first project and upload a website ZIP archive to publish it instantly.'
              : 'Try adjusting your search query or status filter.'}
          </p>
          {projects.length === 0 && (
            <button
              type="button"
              onClick={onNewProject}
              className="mt-6 inline-flex items-center gap-2 px-6 py-3 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13.5px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Create First Project</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filtered.map((project) => (
            <div
              key={project.id}
              className="rounded-[24px] bg-[#FCFCFC] border border-[#141123]/10 p-6 flex flex-col justify-between hover:border-[#9898EA] transition-colors"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  {renamingId === project.id ? (
                    <div className="flex items-center gap-2 flex-1">
                      <input
                        type="text"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleRename(project);
                          if (e.key === 'Escape') setRenamingId(null);
                        }}
                        autoFocus
                        className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-[#E8E8E8] text-[14px] outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void handleRename(project)}
                        className="text-[12px] font-medium text-[#100C20] px-2.5 py-1.5 rounded-lg bg-[#F8EC9E] cursor-pointer"
                      >
                        Save
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenProject(project.id)}
                      className="text-left min-w-0 cursor-pointer"
                    >
                      <h3 className="text-[18px] font-medium tracking-[-0.02em] text-[#141123] truncate hover:underline">
                        {project.name}
                      </h3>
                      <p className="font-mono-data text-[12px] text-[#5D5B66] truncate mt-0.5">
                        {project.slug}
                      </p>
                    </button>
                  )}

                  {project.latestDeployment ? (
                    <StatusText status={project.latestDeployment.status} />
                  ) : (
                    <span className="text-[12px] text-[#5D5B66] whitespace-nowrap">Draft</span>
                  )}
                </div>

                <div className="mt-5 text-[12.5px] text-[#5D5B66] space-y-1.5 tabular-nums">
                  <div className="flex justify-between">
                    <span>Deployments</span>
                    <span className="text-[#141123] font-medium">{project.deploymentCount}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Storage used</span>
                    <span className="text-[#141123] font-medium">
                      {formatBytes(project.storageUsedBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Updated</span>
                    <span className="text-[#141123]">{formatRelative(project.updatedAt)}</span>
                  </div>
                </div>

                {project.productionUrl && (
                  <div className="mt-4 pt-3.5 border-t border-[#141123]/6 flex items-center justify-between gap-2">
                    <a
                      href={project.productionUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono-data text-[12px] text-[#4338CA] hover:underline truncate"
                    >
                      {project.productionUrl}
                    </a>
                    <button
                      type="button"
                      onClick={() => void copyUrl(project.productionUrl!)}
                      title="Copy URL"
                      className="p-1.5 rounded-lg hover:bg-[#E8E8E8] text-[#5D5B66] shrink-0 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="mt-5 pt-4 border-t border-[#141123]/8 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onOpenProject(project.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[12px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>Open</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRedeployProject(project.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[12px] text-[#141123] hover:bg-[#E8E8E8] transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Deploy</span>
                  </button>
                </div>

                <div className="flex items-center gap-0.5">
                  {project.productionUrl && (
                    <a
                      href={project.productionUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open live website"
                      className="p-2 rounded-lg text-[#5D5B66] hover:bg-[#E8E8E8] hover:text-[#141123]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingId(project.id);
                      setRenameValue(project.name);
                    }}
                    title="Rename project"
                    className="p-2 rounded-lg text-[#5D5B66] hover:bg-[#E8E8E8] hover:text-[#141123] cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(project)}
                    title="Delete project"
                    className="p-2 rounded-lg text-[#5D5B66] hover:bg-red-50 hover:text-[#B91C1C] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Delete confirmation modal */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 bg-[#100C20]/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setConfirmDelete(null)}
        >
          <div
            className="bg-[#FCFCFC] rounded-[28px] max-w-md w-full p-7 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[20px] font-medium text-[#141123]">Delete project?</h3>
            <p className="mt-2.5 text-[14px] text-[#5D5B66] leading-relaxed">
              This will permanently remove <strong className="text-[#141123]">{confirmDelete.name}</strong>, all deployment versions, hosted files, and attached domain records.
            </p>
            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-4 py-2.5 rounded-full text-[13.5px] text-[#5D5B66] hover:bg-[#E8E8E8] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDelete()}
                className="px-5 py-2.5 rounded-full bg-[#B91C1C] text-white text-[13.5px] font-medium hover:bg-[#991B1B] cursor-pointer"
              >
                Delete permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
