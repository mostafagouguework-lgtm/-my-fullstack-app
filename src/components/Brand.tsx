import React, { useState } from 'react';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Clock,
  Loader2,
  UploadCloud,
} from 'lucide-react';
import type { DeploymentStatus } from '../types.ts';

export function BrandMark({
  className = 'w-6 h-6',
  tone = 'light',
}: {
  className?: string;
  tone?: 'light' | 'dark';
}) {
  const bg = tone === 'light' ? '#100C20' : '#FCFCFC';
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="9" fill={bg} />
      <rect x="7" y="13" width="14" height="12" rx="3.5" fill="#9898EA" />
      <rect x="11" y="7" width="14" height="12" rx="3.5" fill="#A9A5F3" />
      <circle cx="19" cy="12" r="2.6" fill="#F8EC9E" />
    </svg>
  );
}

export function StatusText({ status }: { status: DeploymentStatus }) {
  const map: Record<
    DeploymentStatus,
    { label: string; color: string; Icon: React.ComponentType<{ className?: string }> }
  > = {
    published: { label: 'Published', color: 'text-[#166534]', Icon: CheckCircle2 },
    queued: { label: 'Queued', color: 'text-[#5D5B66]', Icon: Clock },
    uploading: { label: 'Uploading', color: 'text-[#4338CA]', Icon: UploadCloud },
    processing: { label: 'Processing', color: 'text-[#4338CA]', Icon: Loader2 },
    failed: { label: 'Failed', color: 'text-[#B91C1C]', Icon: AlertCircle },
    cancelled: { label: 'Cancelled', color: 'text-[#5D5B66]', Icon: Ban },
  };
  const cfg = map[status] || map.queued;
  const Icon = cfg.Icon;
  const spinning = status === 'processing';

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${cfg.color}`}>
      <Icon className={`w-3.5 h-3.5 shrink-0 ${spinning ? 'animate-spin' : ''}`} />
      <span>{cfg.label}</span>
    </span>
  );
}

export function SculptureImage({
  src,
  alt,
  className = '',
  fallbackClassName = 'bg-[#100C20]',
}: {
  src: string;
  alt: string;
  className?: string;
  fallbackClassName?: string;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className={`flex items-center justify-center overflow-hidden ${fallbackClassName} ${className}`}
        role="img"
        aria-label={alt}
      >
        <div className="relative w-28 h-28">
          <div className="absolute inset-0 rounded-[22px] bg-[#9898EA]/60 rotate-6" />
          <div className="absolute inset-2 rounded-[18px] bg-[#A9A5F3]/80 -rotate-3" />
          <div className="absolute inset-7 rounded-full bg-[#F8EC9E]/90" />
        </div>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

export function ToastNotice({
  notice,
  onClose,
}: {
  notice: { type: 'success' | 'error' | 'info'; message: string } | null;
  onClose: () => void;
}) {
  if (!notice) return null;
  const tone =
    notice.type === 'success'
      ? 'bg-[#100C20] text-[#F8EC9E] border-[#F8EC9E]/30'
      : notice.type === 'error'
      ? 'bg-[#7F1D1D] text-white border-red-300/30'
      : 'bg-[#100C20] text-[#FCFCFC] border-[#A9A5F3]/40';
  return (
    <div
      role="status"
      className={`fixed bottom-5 right-5 z-50 flex items-center gap-4 px-5 py-3.5 rounded-2xl border shadow-2xl max-w-md text-sm ${tone}`}
    >
      <span className="leading-snug">{notice.message}</span>
      <button
        type="button"
        onClick={onClose}
        className="text-xs opacity-75 hover:opacity-100 whitespace-nowrap shrink-0 cursor-pointer"
      >
        Dismiss
      </button>
    </div>
  );
}
