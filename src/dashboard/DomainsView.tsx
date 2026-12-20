import React, { useEffect, useState } from 'react';
import { CheckCircle2, Globe, RefreshCw, Star, Trash2 } from 'lucide-react';
import { apiFetch, formatDateTime } from '../lib/api.ts';
import type { DomainRecord, ProjectSummary } from '../types.ts';

export function DomainsView({
  onNotify,
}: {
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const [domains, setDomains] = useState<DomainRecord[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [customDomainTargetConfigured, setCustomDomainTargetConfigured] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [domainInput, setDomainInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [domRes, prjRes] = await Promise.all([
        apiFetch<{ domains: DomainRecord[]; customDomainTargetConfigured: boolean }>('/api/domains'),
        apiFetch<{ projects: ProjectSummary[] }>('/api/projects'),
      ]);
      setDomains(domRes.domains);
      setCustomDomainTargetConfigured(domRes.customDomainTargetConfigured === true);
      setProjects(prjRes.projects);
      if (prjRes.projects.length > 0 && !selectedProjectId) {
        setSelectedProjectId(prjRes.projects[0].id);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load domains.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleAddDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/domains', {
        method: 'POST',
        body: JSON.stringify({ projectId: selectedProjectId, domain: domainInput }),
      });
      setDomainInput('');
      onNotify('success', 'Domain added. Configure the DNS records below and run verification.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add domain.');
    }
  };

  const handleVerify = async (domainId: string) => {
    setVerifyingId(domainId);
    try {
      const res = await apiFetch<{
        domain: DomainRecord;
        check: { status: string; sslStatus: string; message: string };
      }>(`/api/domains/${domainId}/verify`, { method: 'POST' });
      onNotify(
        res.check.status === 'verified' && res.check.sslStatus === 'active' ? 'success' : 'info',
        res.check.message
      );
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Verification request failed.');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleRemove = async (domainId: string) => {
    try {
      await apiFetch(`/api/domains/${domainId}`, { method: 'DELETE' });
      onNotify('success', 'Domain removed.');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to remove domain.');
    }
  };

  const handleSetPrimary = async (domainId: string) => {
    try {
      await apiFetch(`/api/domains/${domainId}/primary`, { method: 'PATCH' });
      onNotify('success', 'Primary domain updated.');
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Could not update primary domain.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-normal tracking-[-0.03em] text-[#141123]">
          Custom Domains
        </h1>
        <p className="text-[14px] text-[#5D5B66]">
          Attach custom hostnames with live TXT ownership verification and CNAME routing checks.
        </p>
      </div>

      {!customDomainTargetConfigured && (
        <div className="rounded-[24px] bg-[#100C20] text-[#FCFCFC] p-6 text-[13.5px] leading-relaxed">
          <div className="text-[#F8EC9E] font-medium mb-1">
            Custom-domain edge target is not configured
          </div>
          <p className="text-[#B7B5C6]">
            The platform operator must configure <span className="font-mono-data text-[#FCFCFC]">CF_CUSTOM_HOSTNAME_TARGET</span> with the exact Cloudflare for SaaS fallback CNAME target. Custom domains cannot be added until that real target is configured. DNS records and HTTPS will then be verified against Cloudflare.
          </p>
        </div>
      )}

      <form
        onSubmit={handleAddDomain}
        className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
      >
        <div className="md:col-span-4">
          <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1.5">Project</label>
          <select
            value={selectedProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            required
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none"
          >
            {projects.length === 0 ? (
              <option value="">Create a project first</option>
            ) : (
              projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="md:col-span-5">
          <label className="block text-[12.5px] font-medium text-[#5D5B66] mb-1.5">
            Domain name
          </label>
          <input
            type="text"
            required
            value={domainInput}
            onChange={(e) => setDomainInput(e.target.value)}
            placeholder="example.com"
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#E8E8E8]/60 text-[14px] outline-none font-mono-data"
          />
        </div>

        <div className="md:col-span-3">
          <button
            type="submit"
            disabled={projects.length === 0}
            className="w-full py-2.5 rounded-full bg-[#100C20] text-[#FCFCFC] text-[13.5px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors disabled:opacity-50 cursor-pointer"
          >
            Add Domain
          </button>
        </div>

        {error && (
          <div className="md:col-span-12 text-[13px] text-[#B91C1C] pt-1">{error}</div>
        )}
      </form>

      {loading ? (
        <div className="h-44 rounded-[24px] bg-[#E8E8E8]/70 animate-pulse" />
      ) : domains.length === 0 ? (
        <div className="rounded-[26px] bg-[#E8E8E8] p-12 text-center">
          <Globe className="w-8 h-8 text-[#5D5B66] mx-auto mb-3" />
          <p className="text-[15px] font-medium text-[#141123]">No custom domains added yet</p>
          <p className="text-[13.5px] text-[#5D5B66] mt-1">
            Add a domain above to generate its ownership TXT and CNAME DNS records.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {domains.map((dom) => (
            <div
              key={dom.id}
              className="rounded-[26px] bg-[#FCFCFC] border border-[#141123]/10 p-6 space-y-5"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-[18px] font-medium font-mono-data text-[#141123]">
                      {dom.domain}
                    </h3>
                    {dom.isPrimary && (
                      <span className="text-[12px] text-[#5D5B66]">· Primary</span>
                    )}
                  </div>
                  <div className="text-[12.5px] text-[#5D5B66] mt-1">
                    {dom.projectName} · Verification: <strong className="font-medium text-[#141123]">{dom.verificationStatus}</strong> · SSL: <strong className="font-medium text-[#141123]">{dom.sslStatus}</strong>
                    {dom.lastCheckedAt && ` · Checked ${formatDateTime(dom.lastCheckedAt)}`}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={verifyingId === dom.id}
                    onClick={() => void handleVerify(dom.id)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#100C20] text-[#FCFCFC] text-[12.5px] font-medium hover:bg-[#F8EC9E] hover:text-[#100C20] transition-colors cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${verifyingId === dom.id ? 'animate-spin' : ''}`}
                    />
                    <span>Verify DNS</span>
                  </button>
                  {!dom.isPrimary && (
                    <button
                      type="button"
                      onClick={() => void handleSetPrimary(dom.id)}
                      title="Set as primary"
                      className="p-2 rounded-full hover:bg-[#E8E8E8] text-[#5D5B66] cursor-pointer"
                    >
                      <Star className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleRemove(dom.id)}
                    title="Remove domain"
                    className="p-2 rounded-full hover:bg-red-50 text-[#5D5B66] hover:text-[#B91C1C] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {dom.verificationError && (
                <p className="text-[13px] text-[#B91C1C] bg-red-50 px-4 py-3 rounded-xl">
                  {dom.verificationError}
                </p>
              )}

              {dom.verificationStatus === 'verified' && (
                <div className="inline-flex items-center gap-2 text-[13px] text-[#166534]">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Platform ownership and routing records verified.</span>
                </div>
              )}

              {!!dom.cloudflareVerificationErrors?.length && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-[12.5px] text-amber-900 space-y-1">
                  <div className="font-medium">Cloudflare validation details</div>
                  {dom.cloudflareVerificationErrors.map((message, index) => <p key={index}>{message}</p>)}
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12.5px] min-w-[540px]">
                  <thead className="text-[#5D5B66] border-b border-[#141123]/8">
                    <tr>
                      <th className="py-2 font-medium w-20">Type</th>
                      <th className="py-2 font-medium">DNS name / HTTP URL</th>
                      <th className="py-2 font-medium">Value / HTTP response</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#141123]/6 font-mono-data">
                    {dom.dnsRecords.map((rec, i) => (
                      <tr key={i}>
                        <td className="py-2.5 text-[#141123] font-medium">{rec.type}</td>
                        <td className="py-2.5 text-[#5D5B66] pr-4">{rec.name}</td>
                        <td className="py-2.5 text-[#141123] break-all">{rec.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
