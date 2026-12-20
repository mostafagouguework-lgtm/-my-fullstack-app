import React, { useEffect, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, Menu, X } from 'lucide-react';
import { BrandMark, SculptureImage } from '../components/Brand.tsx';
import { apiFetch, formatBytes, formatPrice } from '../lib/api.ts';
import type { AppRoute, PlanRecord } from '../types.ts';

const HERO_IMAGE = '/src/assets/images/hero_deploy_sculpture_1797796225695.jpg';

const SERVICES = [
  {
    number: '01',
    title: 'Instant Deployment',
    summary: 'Upload your project and publish your website in seconds.',
    detail:
      'Every ZIP archive passes magic-byte checks, ZIP Slip confinement, compression ratio inspection, and entry-point verification before going live on versioned storage.',
    cta: 'Upload a site',
    image: '/src/assets/images/feature_instant_deploy_1797796225697.jpg',
    imageAlt: 'Sculptural 3D lilac upward prism rising from stacked ceramic layers',
  },
  {
    number: '02',
    title: 'Project Management',
    summary: 'Manage all your websites and deployments in one place.',
    detail:
      'Inspect complete deployment logs, compare immutable version snapshots, switch production pointers with one-click rollback, and track exact storage consumption across projects.',
    cta: 'Open dashboard',
    image: '/src/assets/images/feature_project_manage_1797796225987.jpg',
    imageAlt: 'Sculptural 3D interlocking ceramic plates in lilac and periwinkle',
  },
  {
    number: '03',
    title: 'Custom Domains',
    summary: 'Connect your own domain and give your website a professional identity.',
    detail:
      'Generate unique TXT verification tokens and CNAME routing instructions. Verify real DNS records live before attaching a custom domain to any deployed project.',
    cta: 'View DNS guide',
    image: '/src/assets/images/feature_custom_domains_1797796227270.jpg',
    imageAlt: 'Sculptural 3D orbital lilac ring interlocking with frosted glass link',
  },
];

const TECH_STACK = [
  'HTML',
  'CSS',
  'JavaScript',
  'React',
  'Vite',
  'Next.js',
  'TypeScript',
  'Astro',
];

const STEPS = [
  {
    number: '01',
    title: 'Upload',
    description: 'Upload your website build as a ZIP archive containing an index.html entry point and static assets.',
  },
  {
    number: '02',
    title: 'Deploy',
    description: 'Our hardened engine inspects the archive, stores versioned files, and verifies the site on disk before publishing.',
  },
  {
    number: '03',
    title: 'Share',
    description: 'Receive a working public URL immediately, share it anywhere, and roll back to any previous version anytime.',
  },
];

export function LandingPage({
  isAuthenticated,
  onNavigate,
  onOpenDocs,
}: {
  isAuthenticated: boolean;
  onNavigate: (route: AppRoute) => void;
  onOpenDocs: () => void;
}) {
  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [paymentsEnabled, setPaymentsEnabled] = useState(false);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [activeCard, setActiveCard] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [legalModal, setLegalModal] = useState<'privacy' | 'terms' | 'contact' | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<{ plans: PlanRecord[]; paymentsEnabled: boolean }>('/api/plans')
      .then((res) => {
        if (!active) return;
        setPlans(res.plans);
        setPaymentsEnabled(res.paymentsEnabled);
      })
      .catch(() => {
        if (active) setPlansError('Unable to load plan pricing right now.');
      });
    return () => {
      active = false;
    };
  }, []);

  const primaryAction = () => {
    onNavigate(isAuthenticated ? 'dashboard' : 'register');
  };

  return (
    <div id="home" className="min-h-screen bg-[#FCFCFC] text-[#141123]">
      {/* Floating Nightward-style top navigation */}
      <header className="sticky top-0 z-40 px-4 sm:px-6 pt-4 pb-2 pointer-events-none">
        <div className="max-w-[1200px] mx-auto flex items-center justify-between gap-6 px-4 sm:px-5 py-2.5 rounded-full bg-[#FCFCFC]/88 backdrop-blur-md border border-[#141123]/8 shadow-[0_8px_30px_rgba(16,12,32,0.06)] pointer-events-auto">
          <a
            href="#home"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0 text-[15px] font-medium tracking-[-0.02em] text-[#141123]"
          >
            <BrandMark className="w-6 h-6 shrink-0" tone="light" />
            <span>GOG Deploy</span>
          </a>

          <nav className="hidden md:flex items-center gap-7 text-[13.5px] font-normal text-[#5D5B66]">
            <a href="#features" className="hover:text-[#141123] transition-colors whitespace-nowrap shrink-0">
              Features
            </a>
            <a href="#how-it-works" className="hover:text-[#141123] transition-colors whitespace-nowrap shrink-0">
              How it works
            </a>
            <a href="#pricing" className="hover:text-[#141123] transition-colors whitespace-nowrap shrink-0">
              Pricing
            </a>
            <button
              type="button"
              onClick={onOpenDocs}
              className="hover:text-[#141123] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Documentation
            </button>
            {!isAuthenticated && (
              <button
                type="button"
                onClick={() => onNavigate('login')}
                className="hover:text-[#141123] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Login
              </button>
            )}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={primaryAction}
              className="px-4 py-2 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isAuthenticated ? 'Open Dashboard' : 'Start Deploying'}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              className="md:hidden p-2 rounded-full text-[#141123] hover:bg-[#E8E8E8] transition-colors cursor-pointer"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile menu dropdown */}
        {mobileMenuOpen && (
          <div className="md:hidden max-w-[1200px] mx-auto mt-2 p-4 rounded-[24px] bg-[#100C20] text-[#FCFCFC] shadow-2xl pointer-events-auto">
            <div className="flex flex-col gap-1 text-sm">
              <a
                href="#features"
                onClick={() => setMobileMenuOpen(false)}
                className="px-4 py-3 rounded-xl hover:bg-white/10"
              >
                Features
              </a>
              <a
                href="#how-it-works"
                onClick={() => setMobileMenuOpen(false)}
                className="px-4 py-3 rounded-xl hover:bg-white/10"
              >
                How it works
              </a>
              <a
                href="#pricing"
                onClick={() => setMobileMenuOpen(false)}
                className="px-4 py-3 rounded-xl hover:bg-white/10"
              >
                Pricing
              </a>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onOpenDocs();
                }}
                className="text-left px-4 py-3 rounded-xl hover:bg-white/10 cursor-pointer"
              >
                Documentation
              </button>
              {!isAuthenticated && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onNavigate('login');
                  }}
                  className="text-left px-4 py-3 rounded-xl hover:bg-white/10 cursor-pointer"
                >
                  Login
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      {/* SECTION B — HERO inside Nightward thick dark indigo frame */}
      <section className="px-4 sm:px-6 pt-3 pb-10">
        <div className="max-w-[1200px] mx-auto bg-[#100C20] rounded-[36px] p-3 sm:p-4 md:p-5 shadow-[0_30px_90px_rgba(16,12,32,0.16)]">
          <div className="bg-[#E8E8E8] rounded-[24px] overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch min-h-[520px]">
            <div className="lg:col-span-6 p-8 sm:p-12 lg:p-14 flex flex-col justify-between">
              <div className="text-[13px] text-[#5D5B66] tracking-[-0.01em]">
                Build it. Upload it. Deploy it.
              </div>

              <div className="my-10 lg:my-0 animate-fade-up">
                <h1 className="text-[clamp(2.5rem,5vw,4.1rem)] font-normal leading-[1.03] tracking-[-0.04em] text-[#141123] [text-wrap:balance]">
                  Your websites.
                  <br />
                  Live in seconds.
                </h1>
                <p className="mt-6 text-[16px] leading-[1.6] text-[#5D5B66] max-w-[440px]">
                  Deploy your websites effortlessly. Upload your project, publish it through a verified hosting pipeline, and manage every version from one calm workspace.
                </p>

                <div className="mt-9 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={primaryAction}
                    className="inline-flex items-center gap-2 px-6 py-3.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[14px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Start Deploying</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <a
                    href="#features"
                    className="inline-flex items-center gap-2 px-6 py-3.5 rounded-full border border-[#141123]/15 text-[#141123] text-[14px] font-normal hover:bg-[#141123]/5 transition-colors duration-200 whitespace-nowrap shrink-0"
                  >
                    Explore Features
                  </a>
                </div>
              </div>

              <div className="text-[12.5px] text-[#5D5B66] flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>Sandboxed static hosting</span>
                <span aria-hidden="true">·</span>
                <span>Versioned rollbacks</span>
                <span aria-hidden="true">·</span>
                <span>DNS verification</span>
              </div>
            </div>

            <div className="lg:col-span-6 relative bg-[#E8E8E8] flex items-center justify-center p-4 sm:p-8 overflow-hidden">
              <div className="relative w-full h-full min-h-[300px] lg:min-h-full rounded-[20px] overflow-hidden animate-float">
                <SculptureImage
                  src={HERO_IMAGE}
                  alt="Floating layered lilac and periwinkle ceramic portal with frosted glass files and warm butter glow"
                  className="w-full h-full object-cover"
                  fallbackClassName="bg-[#E8E8E8]"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION C — TECHNOLOGY MARQUEE */}
      <section className="py-10 border-y border-[#141123]/8 overflow-hidden" aria-label="Supported static web output formats">
        <div className="max-w-[1200px] mx-auto px-6 mb-4 text-center text-[12.5px] text-[#5D5B66]">
          Deploy built static output from the tools you already use
        </div>
        <div className="overflow-hidden relative">
          <div className="animate-marquee items-center">
            {[...TECH_STACK, ...TECH_STACK, ...TECH_STACK].map((tech, idx) => (
              <div
                key={`${tech}-${idx}`}
                className="flex items-center px-8 sm:px-12 text-[clamp(1.25rem,2vw,1.75rem)] font-normal tracking-[-0.03em] text-[#141123]/75 hover:text-[#141123] transition-colors whitespace-nowrap"
              >
                <span>{tech}</span>
                <span className="ml-8 sm:ml-12 w-1.5 h-1.5 rounded-full bg-[#A9A5F3]" aria-hidden="true" />
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* SECTION D — FEATURES (01 / 02 / 03 dark base + butter hover face) */}
      <section id="features" className="px-4 sm:px-6 py-20 sm:py-28">
        <div className="max-w-[1200px] mx-auto">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-14">
            <div className="max-w-xl">
              <p className="text-[13px] text-[#5D5B66] mb-3">Platform Capabilities</p>
              <h2 className="text-[clamp(2rem,3.6vw,3rem)] font-normal leading-[1.08] tracking-[-0.035em] text-[#141123] [text-wrap:balance]">
                Everything you need to publish, manage, and scale your websites.
              </h2>
            </div>
            <p className="text-[14px] text-[#5D5B66] max-w-xs leading-relaxed">
              Hover or focus any card to reveal how the underlying deployment pipeline works.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {SERVICES.map((service) => {
              const isOpen = activeCard === service.number;
              return (
                <div
                  key={service.number}
                  role="button"
                  tabIndex={0}
                  aria-expanded={isOpen}
                  onClick={() =>
                    setActiveCard((prev) => (prev === service.number ? null : service.number))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setActiveCard((prev) => (prev === service.number ? null : service.number));
                    }
                  }}
                  className="group relative h-[460px] rounded-[28px] overflow-hidden bg-[#100C20] text-[#FCFCFC] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#9898EA] focus-visible:ring-offset-4"
                >
                  {/* Dark Base Face */}
                  <div
                    className={`absolute inset-0 p-7 flex flex-col justify-between transition-opacity duration-300 ${
                      isOpen ? 'opacity-0 pointer-events-none' : 'opacity-100 group-hover:opacity-0'
                    }`}
                  >
                    <div className="flex items-start justify-between">
                      <span className="font-mono-data text-[13px] px-3 py-1 rounded-full bg-white/8 text-[#B7B5C6]">
                        {service.number}
                      </span>
                      <ArrowUpRight className="w-4 h-4 text-[#B7B5C6]" />
                    </div>

                    <div className="flex-1 flex items-center justify-center my-4">
                      <SculptureImage
                        src={service.image}
                        alt={service.imageAlt}
                        className="w-48 h-48 object-cover rounded-[20px]"
                      />
                    </div>

                    <div>
                      <h3 className="text-[22px] font-medium tracking-[-0.025em] text-[#FCFCFC]">
                        {service.title}
                      </h3>
                      <p className="mt-2 text-[14px] leading-[1.55] text-[#B7B5C6]">
                        {service.summary}
                      </p>
                    </div>
                  </div>

                  {/* Butter Hover / Focus Face */}
                  <div
                    className={`absolute inset-0 p-8 flex flex-col justify-between bg-[#F8EC9E] text-[#100C20] transition-opacity duration-300 ${
                      isOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <div className="flex items-start justify-between">
                      <span className="font-mono-data text-[13px] px-3 py-1 rounded-full bg-[#100C20]/10 text-[#100C20]">
                        {service.number}
                      </span>
                      <span className="text-[12.5px] font-medium text-[#100C20]/70">
                        Details
                      </span>
                    </div>

                    <div>
                      <h3 className="text-[26px] font-medium tracking-[-0.03em] leading-[1.15]">
                        {service.title}
                      </h3>
                      <p className="mt-4 text-[15px] leading-[1.6] text-[#141123]/85">
                        {service.detail}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (service.number === '03') {
                          onOpenDocs();
                        } else {
                          primaryAction();
                        }
                      }}
                      className="inline-flex items-center justify-between w-full px-5 py-3.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13.5px] font-medium hover:bg-[#141123]/90 transition-colors cursor-pointer"
                    >
                      <span>{service.cta}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* SECTION E — HOW IT WORKS */}
      <section id="how-it-works" className="px-4 sm:px-6 pb-20 sm:pb-28">
        <div className="max-w-[1200px] mx-auto bg-[#E8E8E8] rounded-[36px] p-8 sm:p-14">
          <div className="max-w-lg mb-14">
            <p className="text-[13px] text-[#5D5B66] mb-3">How it works</p>
            <h2 className="text-[clamp(2rem,3.4vw,2.85rem)] font-normal leading-[1.1] tracking-[-0.035em] text-[#141123]">
              Three deliberate steps from archive to live site.
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-10 md:gap-8">
            {STEPS.map((step) => (
              <div key={step.number} className="pt-6 border-t border-[#141123]/15">
                <div className="font-mono-data text-[13px] text-[#5D5B66] mb-4">
                  {step.number}
                </div>
                <h3 className="text-[24px] font-medium tracking-[-0.025em] text-[#141123]">
                  {step.title}
                </h3>
                <p className="mt-3 text-[15px] leading-[1.6] text-[#5D5B66]">
                  {step.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* SECTION F — PRICING (loaded live from backend plan configuration) */}
      <section id="pricing" className="px-4 sm:px-6 pb-24 sm:pb-32">
        <div className="max-w-[1200px] mx-auto">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-14">
            <div>
              <p className="text-[13px] text-[#5D5B66] mb-3">Pricing</p>
              <h2 className="text-[clamp(2rem,3.4vw,2.85rem)] font-normal leading-[1.1] tracking-[-0.035em] text-[#141123]">
                Transparent limits backed by platform config.
              </h2>
            </div>
            {!paymentsEnabled && (
              <p className="text-[13px] text-[#5D5B66] max-w-sm leading-relaxed">
                Online checkout is disabled until a real payment provider is configured. All new accounts start on Free immediately.
              </p>
            )}
          </div>

          {plansError ? (
            <div className="p-8 rounded-[24px] bg-[#E8E8E8] text-sm text-[#B91C1C]">
              {plansError}
            </div>
          ) : plans.length === 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-[420px] rounded-[28px] bg-[#E8E8E8]/70 animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-stretch">
              {plans.map((plan) => {
                const featured = plan.highlighted;
                return (
                  <div
                    key={plan.id}
                    className={`rounded-[28px] p-8 flex flex-col justify-between transition-transform duration-200 ${
                      featured
                        ? 'bg-[#100C20] text-[#FCFCFC] shadow-[0_24px_60px_rgba(16,12,32,0.16)]'
                        : 'bg-[#FCFCFC] text-[#141123] border border-[#141123]/12'
                    }`}
                  >
                    <div>
                      <div className="flex items-baseline justify-between gap-4">
                        <h3 className="text-[20px] font-medium tracking-[-0.02em]">
                          {plan.name}
                        </h3>
                        <span
                          className={`text-[12px] ${
                            featured ? 'text-[#F8EC9E]' : 'text-[#5D5B66]'
                          }`}
                        >
                          {plan.slug === 'free'
                            ? 'Starter tier'
                            : plan.slug === 'pro'
                            ? 'Recommended'
                            : 'For teams'}
                        </span>
                      </div>

                      <div className="mt-6 flex items-baseline gap-1.5">
                        <span className="text-[44px] font-normal tracking-[-0.04em] tabular-nums">
                          {formatPrice(plan.priceMonthlyCents, plan.currency)}
                        </span>
                        <span className={`text-[13px] ${featured ? 'text-[#B7B5C6]' : 'text-[#5D5B66]'}`}>
                          / month
                        </span>
                      </div>

                      <p
                        className={`mt-3 text-[14px] leading-relaxed ${
                          featured ? 'text-[#B7B5C6]' : 'text-[#5D5B66]'
                        }`}
                      >
                        {plan.description}
                      </p>

                      <div
                        className={`mt-6 pt-6 border-t space-y-2.5 text-[13.5px] ${
                          featured ? 'border-white/10' : 'border-[#141123]/8'
                        }`}
                      >
                        <div className="flex justify-between tabular-nums">
                          <span className={featured ? 'text-[#B7B5C6]' : 'text-[#5D5B66]'}>
                            Projects
                          </span>
                          <span className="font-medium">{plan.projectLimit}</span>
                        </div>
                        <div className="flex justify-between tabular-nums">
                          <span className={featured ? 'text-[#B7B5C6]' : 'text-[#5D5B66]'}>
                            Storage
                          </span>
                          <span className="font-medium">{formatBytes(plan.storageLimitBytes)}</span>
                        </div>
                        <div className="flex justify-between tabular-nums">
                          <span className={featured ? 'text-[#B7B5C6]' : 'text-[#5D5B66]'}>
                            Deployments / mo
                          </span>
                          <span className="font-medium">{plan.deploymentLimitMonthly}</span>
                        </div>
                        <div className="flex justify-between tabular-nums">
                          <span className={featured ? 'text-[#B7B5C6]' : 'text-[#5D5B66]'}>
                            Max ZIP upload
                          </span>
                          <span className="font-medium">{formatBytes(plan.maxUploadBytes)}</span>
                        </div>
                      </div>

                      <ul className="mt-6 space-y-2.5 text-[13.5px]">
                        {plan.features.map((feat) => (
                          <li key={feat} className="flex items-start gap-2.5">
                            <Check
                              className={`w-4 h-4 mt-0.5 shrink-0 ${
                                featured ? 'text-[#F8EC9E]' : 'text-[#141123]'
                              }`}
                            />
                            <span className={featured ? 'text-[#FCFCFC]/90' : 'text-[#141123]/85'}>
                              {feat}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      onClick={primaryAction}
                      className={`mt-8 w-full py-3.5 rounded-full text-[13.5px] font-medium transition-colors cursor-pointer ${
                        featured
                          ? 'bg-[#F8EC9E] text-[#100C20] hover:bg-[#FCFCFC]'
                          : 'bg-[#100C20] text-[#FCFCFC] hover:bg-[#A9A5F3] hover:text-[#100C20]'
                      }`}
                    >
                      {plan.priceMonthlyCents === 0
                        ? 'Get started free'
                        : paymentsEnabled
                        ? `Choose ${plan.name}`
                        : 'Create account'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* SECTION G — FOOTER */}
      <footer className="px-4 sm:px-6 pb-8">
        <div className="max-w-[1200px] mx-auto bg-[#100C20] text-[#FCFCFC] rounded-[32px] p-8 sm:p-12">
          <div className="flex flex-col md:flex-row justify-between gap-10 pb-10 border-b border-white/10">
            <div className="max-w-xs">
              <div className="flex items-center gap-2.5 text-[16px] font-medium tracking-[-0.02em]">
                <BrandMark className="w-6 h-6" tone="dark" />
                <span>GOG Deploy</span>
              </div>
              <p className="mt-4 text-[13.5px] leading-relaxed text-[#B7B5C6]">
                Build it. Upload it. Deploy it. Quiet, reliable static website hosting with hardened archive processing and versioned rollback.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-8 text-[13.5px]">
              <div className="space-y-3">
                <div className="text-[#B7B5C6] text-[12px]">Product</div>
                <a href="#features" className="block hover:text-[#F8EC9E] transition-colors">
                  Features
                </a>
                <a href="#how-it-works" className="block hover:text-[#F8EC9E] transition-colors">
                  How it works
                </a>
                <a href="#pricing" className="block hover:text-[#F8EC9E] transition-colors">
                  Pricing
                </a>
              </div>
              <div className="space-y-3">
                <div className="text-[#B7B5C6] text-[12px]">Resources</div>
                <button
                  type="button"
                  onClick={onOpenDocs}
                  className="block hover:text-[#F8EC9E] transition-colors cursor-pointer"
                >
                  Documentation
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate(isAuthenticated ? 'dashboard' : 'login')}
                  className="block hover:text-[#F8EC9E] transition-colors cursor-pointer"
                >
                  {isAuthenticated ? 'Dashboard' : 'Sign in'}
                </button>
                <button
                  type="button"
                  onClick={() => setLegalModal('contact')}
                  className="block hover:text-[#F8EC9E] transition-colors cursor-pointer"
                >
                  Contact
                </button>
              </div>
              <div className="space-y-3">
                <div className="text-[#B7B5C6] text-[12px]">Legal</div>
                <button
                  type="button"
                  onClick={() => setLegalModal('privacy')}
                  className="block hover:text-[#F8EC9E] transition-colors cursor-pointer"
                >
                  Privacy Policy
                </button>
                <button
                  type="button"
                  onClick={() => setLegalModal('terms')}
                  className="block hover:text-[#F8EC9E] transition-colors cursor-pointer"
                >
                  Terms of Service
                </button>
              </div>
            </div>
          </div>

          <div className="pt-6 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 text-[12.5px] text-[#B7B5C6]">
            <span>© {new Date().getFullYear()} GOG Deploy. All rights reserved.</span>
            <span>Your website. Live in seconds.</span>
          </div>
        </div>
      </footer>

      {/* Interactive Legal & Contact Modal */}
      {legalModal && (
        <div
          className="fixed inset-0 z-50 bg-[#100C20]/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setLegalModal(null)}
        >
          <div
            className="bg-[#FCFCFC] text-[#141123] rounded-[28px] max-w-lg w-full p-8 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-[22px] font-medium tracking-[-0.025em]">
                {legalModal === 'privacy'
                  ? 'Privacy Policy'
                  : legalModal === 'terms'
                  ? 'Terms of Service'
                  : 'Contact GOG Deploy'}
              </h3>
              <button
                type="button"
                onClick={() => setLegalModal(null)}
                aria-label="Close modal"
                className="p-2 rounded-full hover:bg-[#E8E8E8] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-[14.5px] leading-[1.65] text-[#5D5B66] space-y-3">
              {legalModal === 'privacy' && (
                <>
                  <p>
                    Account records, projects, deployment logs, and custom domain records are strictly isolated per authenticated user account. Passwords are stored exclusively as salted scrypt hashes.
                  </p>
                  <p>
                    Published static website assets are served under sandboxed browser headers so uploaded scripts cannot access dashboard sessions or another user&apos;s workspace.
                  </p>
                </>
              )}
              {legalModal === 'terms' && (
                <>
                  <p>
                    Only upload static web assets you own or are authorized to distribute. Server-side executables, shell scripts, secret files, and malicious archives are automatically rejected during validation.
                  </p>
                  <p>
                    Resource quotas (projects, storage, upload size, and monthly deployments) follow the configured plan limits active on your account.
                  </p>
                </>
              )}
              {legalModal === 'contact' && (
                <>
                  <p>
                    Need assistance with wildcard domain setup, Cloudflare R2 migration, or deployment quotas? Review the built-in Documentation or reach your platform administrator directly.
                  </p>
                  <p className="font-mono-data text-[13px] text-[#141123]">
                    support@gogdeploy.com
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
