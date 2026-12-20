import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, BookOpen } from 'lucide-react';
import { BrandMark } from '../components/Brand.tsx';

const DOC_SECTIONS = [
  {
    id: 'getting-started',
    title: 'Getting Started',
    summary: 'Create an isolated account and deploy your first static site in under a minute.',
    steps: [
      'Register an account on GOG Deploy. All new accounts start on the Free tier with active deployment limits pulled directly from platform configuration.',
      'Open the dashboard and select "+ New Project". You can either upload an existing .zip build or download the built-in starter ZIP archive to test the full live pipeline immediately.',
      'Pick a unique project URL slug. Once validated and published, your site receives an active public URL and an immutable version URL.',
    ],
  },
  {
    id: 'uploading',
    title: 'Uploading a Website',
    summary: 'Prepare a clean archive that passes every backend security validation rule.',
    steps: [
      'Compress your static output folder into a standard .zip file. If your ZIP wraps everything in a single folder such as dist/index.html, GOG Deploy automatically strips that wrapper so index.html lands at the site root.',
      'Supported formats include HTML, CSS, JavaScript, ES modules, images (PNG, JPG, WebP, SVG, GIF, AVIF), fonts (WOFF, WOFF2, TTF, OTF), JSON, web manifests, PDFs, audio, video, and WebAssembly.',
      'Server-side executables (.php, .sh, .exe, .py, .rb), secret files (.env, .pem, .key), symlinks, path traversals (../), and archives exceeding compression-ratio limits are automatically rejected.',
    ],
  },
  {
    id: 'html-sites',
    title: 'Deploying HTML Websites',
    summary: 'Best practices for plain HTML, Vite, React, Next.js static export, and Astro builds.',
    steps: [
      'Use relative asset paths (for example ./styles.css and ./app.js) instead of leading-slash paths (/styles.css) when hosting on path-based preview URLs (/sites/your-slug/).',
      'For React or Vite apps, run `npm run build` with `base: "./"` in vite.config.ts, then zip the contents of dist/.',
      'Enable SPA fallback in project settings if your single-page app uses client-side history routing.',
    ],
  },
  {
    id: 'projects',
    title: 'Managing Projects & Rollbacks',
    summary: 'Every deployment is stored in an immutable versioned directory.',
    steps: [
      'Uploading a new ZIP creates version v2, v3, and so on without overwriting the active production version. Production only switches after index.html is written and verified on disk.',
      'Open any deployment from Deployment History to inspect timestamped processing logs, exact file inventory, and asset sizes.',
      'To revert a release, click Roll back on any previously published version. The production pointer switches instantly.',
    ],
  },
  {
    id: 'domains',
    title: 'Connecting Custom Domains',
    summary: 'Real DNS TXT ownership verification and CNAME routing setup.',
    steps: [
      'Open Domains inside your dashboard and attach a valid hostname (such as example.com or www.example.com) to one of your projects.',
      'Add the generated TXT record (_gogdeploy.yourdomain.com) at your DNS provider to prove ownership, plus the CNAME record pointing to your hosting edge.',
      'Click Verify DNS. GOG Deploy performs live DNS resolution via Node dns.promises. A domain is never marked active until verification and wildcard routing (BASE_DOMAIN) are actually configured.',
    ],
  },
  {
    id: 'troubleshooting',
    title: 'Deployment Troubleshooting',
    summary: 'Clear explanations for the most common validation errors.',
    steps: [
      '"Missing entry point: index.html was not found" — Place index.html directly inside the archive root or inside a single top-level directory (not nested two folders deep).',
      '"ZIP Slip / path traversal rejected" — Re-create the archive using standard zip tooling without parent-directory references (../) or backslashes.',
      '"Storage quota exceeded" — Delete unused projects or request an administrator to adjust your account plan limits.',
    ],
  },
  {
    id: 'infrastructure',
    title: 'Production Infrastructure Setup',
    summary: 'Scaling from local server storage to PostgreSQL + Cloudflare R2 + wildcard HTTPS.',
    steps: [
      'Set BASE_DOMAIN, PUBLIC_SITES_BASE_URL, SESSION_SECRET, ADMIN_EMAIL, and ADMIN_PASSCODE in your production environment variables (never in frontend bundles).',
      'Apply database/migrations/001_initial_schema.sql to your managed PostgreSQL or Supabase database for row-level security and indexed relational storage.',
      'Deploy infrastructure/cloudflare/worker.ts using Wrangler to serve *.gogdeploy.com directly from Cloudflare R2 with immutable edge caching and wildcard TLS.',
    ],
  },
];

export function DocsPage({
  embedded = false,
  onBack,
  onStartDeploying,
}: {
  embedded?: boolean;
  onBack?: () => void;
  onStartDeploying?: () => void;
}) {
  const [selectedId, setSelectedId] = useState(DOC_SECTIONS[0].id);
  const current = DOC_SECTIONS.find((s) => s.id === selectedId) || DOC_SECTIONS[0];

  return (
    <div className={embedded ? '' : 'min-h-screen bg-[#FCFCFC] text-[#141123]'}>
      {!embedded && (
        <header className="border-b border-[#141123]/8 bg-[#FCFCFC]/90 backdrop-blur sticky top-0 z-30">
          <div className="max-w-[1200px] mx-auto px-6 py-4 flex items-center justify-between gap-6">
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1.5 text-[13.5px] text-[#5D5B66] hover:text-[#141123] cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back</span>
              </button>
              <div className="h-4 w-px bg-[#141123]/12" />
              <div className="flex items-center gap-2 text-[14.5px] font-medium whitespace-nowrap">
                <BrandMark className="w-5 h-5" />
                <span>GOG Deploy Docs</span>
              </div>
            </div>
            {onStartDeploying && (
              <button
                type="button"
                onClick={onStartDeploying}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors whitespace-nowrap cursor-pointer"
              >
                <span>Start Deploying</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </header>
      )}

      <div className={embedded ? 'grid grid-cols-1 lg:grid-cols-12 gap-8' : 'max-w-[1200px] mx-auto px-6 py-12 grid grid-cols-1 lg:grid-cols-12 gap-10'}>
        <aside className="lg:col-span-3">
          <div className="flex items-center gap-2 text-[12.5px] text-[#5D5B66] mb-4">
            <BookOpen className="w-3.5 h-3.5" />
            <span>Documentation</span>
          </div>
          <nav className="flex lg:flex-col gap-1 overflow-x-auto pb-2 lg:pb-0">
            {DOC_SECTIONS.map((sec) => {
              const active = sec.id === current.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => setSelectedId(sec.id)}
                  className={`text-left px-3.5 py-2.5 rounded-xl text-[13.5px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-[#100C20] text-[#FCFCFC] font-medium'
                      : 'text-[#5D5B66] hover:bg-[#E8E8E8] hover:text-[#141123]'
                  }`}
                >
                  {sec.title}
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="lg:col-span-9">
          <div className="rounded-[28px] bg-[#E8E8E8] p-7 sm:p-10">
            <h1 className="text-[clamp(1.75rem,3vw,2.5rem)] font-normal tracking-[-0.03em] text-[#141123]">
              {current.title}
            </h1>
            <p className="mt-3 text-[15.5px] text-[#5D5B66] leading-relaxed max-w-2xl">
              {current.summary}
            </p>

            <div className="mt-8 space-y-4">
              {current.steps.map((step, idx) => (
                <div
                  key={idx}
                  className="bg-[#FCFCFC] rounded-[20px] p-6 flex items-start gap-4"
                >
                  <span className="font-mono-data text-[12.5px] text-[#5D5B66] mt-0.5 shrink-0">
                    0{idx + 1}
                  </span>
                  <p className="text-[14.5px] leading-[1.65] text-[#141123]">
                    {step}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-6 rounded-[24px] bg-[#100C20] text-[#FCFCFC] p-6 sm:p-7">
            <div className="text-[13px] text-[#F8EC9E] mb-2">
              Required ZIP Structure
            </div>
            <pre className="font-mono-data text-[13px] leading-relaxed text-[#B7B5C6] overflow-x-auto">
{`my-website.zip
├── index.html          (required entry point)
├── styles.css
├── app.js
├── assets/
│   ├── hero.webp
│   └── font.woff2
└── about/
    └── index.html`}
            </pre>
          </div>
        </main>
      </div>
    </div>
  );
}
