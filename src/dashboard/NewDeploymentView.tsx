import React, { useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  CheckCircle2,
  Download,
  FileArchive,
  UploadCloud,
} from 'lucide-react';
import { apiFetch, downloadStarterZip, formatBytes } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import type { DeploymentSummary, ProjectSummary } from '../types.ts';

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48);
}


async function extractArchiveForKV(file: File): Promise<Array<{ path: string; base64: string; size: number }>> {
  const zip = await JSZip.loadAsync(file, { checkCRC32: true });
  const entries = Object.entries(zip.files).filter(([, entry]) => !entry.dir);
  if (!entries.length || entries.length > 100) throw new Error('The free KV tier supports 1–100 files per deployment.');
  const clean = (raw: string) => {
    if (!raw || raw.startsWith('/') || raw.includes('\\\\') || raw.includes('\\0') || /^[a-z]:/i.test(raw)) return null;
    const parts = raw.normalize('NFC').split('/').filter(Boolean);
    const blocked = ['.git', '.svn', '.hg', '.ssh', '.aws', '.azure', '__macosx', 'node_modules'];
    if (!parts.length || parts.some((part) => part === '.' || part === '..' || part.includes(':') || part.length > 180 || blocked.includes(part.toLowerCase()) || part.toLowerCase().startsWith('.env'))) return null;
    const base = parts[parts.length - 1].toLowerCase();
    if (base === '.ds_store' || base.startsWith('.env') || ['.gitignore', '.npmrc', '.htaccess', '.htpasswd', 'wrangler.toml', 'package.json', 'package-lock.json', 'id_rsa', 'id_ed25519'].includes(base)) return null;
    if (/\\.(php|phtml|asp|aspx|jsp|cgi|py|rb|sh|ps1|exe|dll|so|pem|key|crt|p12|pfx)$/i.test(base)) return null;
    return parts.join('/');
  };
  const normalized = entries.map(([raw, entry]) => {
    const path = clean(raw);
    const permissions = (entry as unknown as { unixPermissions?: number }).unixPermissions;
    if (!path || (typeof permissions === 'number' && (permissions & 0o170000) === 0o120000)) throw new Error('The ZIP contains an unsafe path or symbolic link.');
    return { path, entry };
  });
  const names = new Set<string>();
  for (const item of normalized) {
    const folded = item.path.toLowerCase();
    if (names.has(folded)) throw new Error('The ZIP contains duplicate or case-colliding file paths.');
    names.add(folded);
  }
  let prefix = '';
  if (!normalized.some((item) => item.path.toLowerCase() === 'index.html')) {
    const roots = new Set(normalized.map((item) => item.path.split('/')[0]));
    if (roots.size === 1) {
      const candidate = [...roots][0] + '/';
      if (normalized.some((item) => item.path.slice(candidate.length).toLowerCase() === 'index.html')) prefix = candidate;
    }
  }
  const paths = normalized.map((item) => prefix ? item.path.slice(prefix.length) : item.path);
  const foldedPaths = paths.map((path) => path.toLowerCase());
  for (let i = 0; i < foldedPaths.length; i++) for (let j = i + 1; j < foldedPaths.length; j++) {
    if (foldedPaths[i] === foldedPaths[j] || foldedPaths[i].startsWith(foldedPaths[j] + '/') || foldedPaths[j].startsWith(foldedPaths[i] + '/')) {
      throw new Error('The ZIP contains duplicate paths or a file/directory collision.');
    }
  }
  const result: Array<{ path: string; base64: string; size: number }> = [];
  let total = 0;
  for (let i = 0; i < normalized.length; i++) {
    const item = normalized[i];
    const info = (item.entry as unknown as { _data?: { uncompressedSize?: number; compressedSize?: number } })._data;
    if ((info?.uncompressedSize || 0) > 25 * 1024 * 1024 || ((info?.uncompressedSize || 0) > 1024 * 1024 && (info!.uncompressedSize! / Math.max(1, info?.compressedSize || 1)) > 100)) {
      throw new Error('The ZIP contains a file that exceeds the safe expansion limit.');
    }
    const bytes = await item.entry.async('uint8array');
    total += bytes.byteLength;
    if (total > 25 * 1024 * 1024) throw new Error('The expanded website exceeds the 25 MB free KV limit.');
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    result.push({ path: paths[i], base64: btoa(binary), size: bytes.byteLength });
  }
  if (!result.some((item) => item.path.toLowerCase() === 'index.html')) throw new Error('ZIP must contain index.html at its root (or inside one top-level folder).');
  return result;
}

export function NewDeploymentView({
  initialProjectId,
  onDeployed,
  onNotify,
}: {
  initialProjectId?: string | null;
  onDeployed: (deploymentId: string) => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const { plan, config } = useAuth();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [mode, setMode] = useState<'new' | 'existing'>(initialProjectId ? 'existing' : 'new');
  const [selectedProjectId, setSelectedProjectId] = useState(initialProjectId || '');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState('');
  const [spaFallback, setSpaFallback] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    apiFetch<{ projects: ProjectSummary[] }>('/api/projects')
      .then((res) => {
        setProjects(res.projects);
        if (initialProjectId) {
          setSelectedProjectId(initialProjectId);
          setMode('existing');
        } else if (res.projects.length > 0 && !selectedProjectId) {
          setSelectedProjectId(res.projects[0].id);
        }
      })
      .catch(() => {});
  }, [initialProjectId]);

  const handleNameChange = (val: string) => {
    setName(val);
    if (!slugEdited) {
      setSlug(slugify(val));
    }
  };

  const acceptFile = (incoming: File | null | undefined) => {
    if (!incoming) return;
    setError(null);
    if (!incoming.name.toLowerCase().endsWith('.zip')) {
      setError('Please upload a standard .zip archive containing your static website files.');
      return;
    }
    const maxBytes = Math.min(25 * 1024 * 1024, plan?.maxUploadBytes || config?.maxUploadBytesDefault || 25 * 1024 * 1024);
    if (incoming.size > maxBytes) {
      setError(`Selected file (${formatBytes(incoming.size)}) exceeds the ${formatBytes(maxBytes)} limit.`);
      return;
    }
    setFile(incoming);
    if (mode === 'new' && !name) {
      const cleanBase = incoming.name.replace(/\.zip$/i, '').replace(/[-_]+/g, ' ');
      const title = cleanBase.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 48);
      setName(title);
      if (!slugEdited) setSlug(slugify(title));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!file) {
      setError('Select or drop a .zip archive before starting deployment.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'existing' && !selectedProjectId) throw new Error('Choose a target project to deploy into.');
      if (mode === 'new' && name.trim().length < 2) throw new Error('Project name must be at least 2 characters.');
      const extractedFiles = await extractArchiveForKV(file);
      const payload = {
        archiveName: file.name,
        sourceArchiveBytes: file.size,
        files: extractedFiles,
        ...(mode === 'new' ? { name: name.trim(), slug: slug.trim() || slugify(name), description: description.trim(), spaFallback } : {}),
      };
      if (mode === 'existing') {
        const res = await apiFetch<{ deployment: DeploymentSummary }>(
          `/api/projects/${selectedProjectId}/deploy-kv`,
          { method: 'POST', body: JSON.stringify(payload) }
        );
        onNotify('success', `Deployment v${res.deployment.version} published successfully.`);
        onDeployed(res.deployment.id);
      } else {
        const res = await apiFetch<{ project: ProjectSummary; deployment: DeploymentSummary }>(
          '/api/projects/create-and-deploy-kv',
          { method: 'POST', body: JSON.stringify(payload) }
        );
        onNotify('success', `Created "${res.project.name}" and published deployment v${res.deployment.version}.`);
        onDeployed(res.deployment.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed. Please verify the archive and retry.');
    } finally {
      setSubmitting(false);
    }
  };

  const previewHost = config?.baseDomain
    ? `https://${slug || 'your-project'}.${config.baseDomain}/`
    : `/sites/${slug || 'your-project'}/`;

  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-normal tracking-[-0.03em] text-[#141123]">
            {mode === 'new' ? 'New Project & Deployment' : 'Deploy New Version'}
          </h1>
          <p className="mt-1 text-[14px] text-[#5D5B66]">
            Upload a ZIP archive with an <span className="font-mono-data text-[#141123]">index.html</span> entry point. Your browser extracts and validates files before publishing to free KV storage.
          </p>
        </div>

        <button
          type="button"
          onClick={async () => {
            try {
              await downloadStarterZip();
              onNotify('success', 'Starter website ZIP downloaded. Drop it below to deploy!');
            } catch {
              onNotify('error', 'Unable to download starter ZIP.');
            }
          }}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-[#E8E8E8] text-[#141123] text-[13px] font-medium hover:bg-[#100C20] hover:text-[#FCFCFC] transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Get starter ZIP</span>
        </button>
      </div>

      {projects.length > 0 && (
        <div className="inline-flex p-1 rounded-full bg-[#E8E8E8]">
          <button
            type="button"
            onClick={() => setMode('new')}
            className={`px-4 py-2 rounded-full text-[13px] transition-colors cursor-pointer ${
              mode === 'new' ? 'bg-[#100C20] text-[#FCFCFC] font-medium' : 'text-[#5D5B66]'
            }`}
          >
            Create new project
          </button>
          <button
            type="button"
            onClick={() => setMode('existing')}
            className={`px-4 py-2 rounded-full text-[13px] transition-colors cursor-pointer ${
              mode === 'existing' ? 'bg-[#100C20] text-[#FCFCFC] font-medium' : 'text-[#5D5B66]'
            }`}
          >
            Deploy to existing project
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Drop Zone inside Nightward frame */}
        <div className="rounded-[28px] bg-[#100C20] p-3">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              acceptFile(e.dataTransfer.files?.[0]);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`rounded-[20px] p-10 text-center cursor-pointer transition-colors ${
              dragging
                ? 'bg-[#F8EC9E] text-[#100C20]'
                : file
                ? 'bg-[#FCFCFC] text-[#141123]'
                : 'bg-[#E8E8E8] text-[#141123] hover:bg-[#FCFCFC]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => acceptFile(e.target.files?.[0])}
            />
            {file ? (
              <div className="space-y-2">
                <div className="w-12 h-12 rounded-2xl bg-[#100C20] text-[#F8EC9E] mx-auto flex items-center justify-center">
                  <FileArchive className="w-6 h-6" />
                </div>
                <div className="text-[16px] font-medium">{file.name}</div>
                <div className="text-[13px] text-[#5D5B66] tabular-nums">
                  {formatBytes(file.size)} · Ready to validate and extract in your browser
                </div>
                <div className="text-[12.5px] text-[#4338CA] pt-1">
                  Click to replace archive
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-[#100C20] text-[#A9A5F3] mx-auto flex items-center justify-center">
                  <UploadCloud className="w-6 h-6" />
                </div>
                <div className="text-[17px] font-medium">
                  Drop your website .zip archive here
                </div>
                <p className="text-[13.5px] text-[#5D5B66] max-w-md mx-auto">
                  Supports HTML, CSS, JS, images and fonts. Free KV staging: up to 90 files and 25 MB expanded size. Max ZIP {formatBytes(Math.min(25 * 1024 * 1024, plan?.maxUploadBytes || config?.maxUploadBytesDefault || 25 * 1024 * 1024))}.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Project Configuration */}
        <div className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6 sm:p-7 space-y-5">
          {mode === 'existing' ? (
            <div>
              <label className="block text-[13px] font-medium text-[#141123] mb-1.5">
                Target project
              </label>
              <select
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                required
                className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 text-[14.5px] outline-none focus:border-[#9898EA] border border-transparent"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.slug})
                  </option>
                ))}
              </select>
              <p className="mt-2 text-[12.5px] text-[#5D5B66]">
                A new immutable version will be built. Your current live version remains active until validation succeeds.
              </p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[13px] font-medium text-[#141123] mb-1.5">
                    Project name
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={64}
                    value={name}
                    onChange={(e) => handleNameChange(e.target.value)}
                    placeholder="My Portfolio Site"
                    className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 border border-transparent focus:border-[#9898EA] focus:bg-[#FCFCFC] text-[14.5px] outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[13px] font-medium text-[#141123] mb-1.5">
                    URL slug
                  </label>
                  <input
                    type="text"
                    required
                    value={slug}
                    onChange={(e) => {
                      setSlugEdited(true);
                      setSlug(slugify(e.target.value));
                    }}
                    placeholder="my-portfolio-site"
                    className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 border border-transparent focus:border-[#9898EA] focus:bg-[#FCFCFC] font-mono-data text-[13.5px] outline-none"
                  />
                </div>
              </div>

              <div className="rounded-xl bg-[#E8E8E8]/55 px-4 py-3 text-[12.5px] text-[#5D5B66] flex flex-wrap items-center justify-between gap-2">
                <span>Public URL preview</span>
                <span className="font-mono-data text-[#141123]">{previewHost}</span>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[#141123] mb-1.5">
                  Description (optional)
                </label>
                <input
                  type="text"
                  maxLength={240}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Short note about this website"
                  className="w-full px-4 py-3 rounded-xl bg-[#E8E8E8]/60 border border-transparent focus:border-[#9898EA] focus:bg-[#FCFCFC] text-[14px] outline-none"
                />
              </div>

              <label className="flex items-start gap-3 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={spaFallback}
                  onChange={(e) => setSpaFallback(e.target.checked)}
                  className="mt-1 accent-[#100C20]"
                />
                <div>
                  <div className="text-[13.5px] font-medium text-[#141123]">
                    Enable SPA routing fallback
                  </div>
                  <div className="text-[12.5px] text-[#5D5B66]">
                    Serve index.html for extensionless client-side routes (recommended for React, Vite, and Vue apps).
                  </div>
                </div>
              </label>
            </>
          )}
        </div>

        {/* Security safeguards summary */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px] text-[#5D5B66]">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#166534]" />
            ZIP Slip protection
          </span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#166534]" />
            Compression ratio guard
          </span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#166534]" />
            Executable extension filter
          </span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#166534]" />
            Sandboxed origin hosting
          </span>
        </div>

        {error && (
          <div className="p-4 rounded-2xl bg-red-50 text-[#B91C1C] text-[13.5px] border border-red-200">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="px-7 py-3.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[14px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors disabled:opacity-60 cursor-pointer"
        >
          {submitting ? 'Uploading & queuing...' : 'Start Deployment'}
        </button>
      </form>
    </div>
  );
}
