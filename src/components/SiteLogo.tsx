import React, { useEffect, useMemo, useRef, useState } from 'react';

interface SiteLogoProps {
  url?: string;
  domain?: string;
  label?: string;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

// Remember verified loaded/failed hosts across re-mounts (hover popovers, drawers, inspectors)
// so real site favicons appear on frame 0 with zero monogram flicker.
const loadedFaviconHosts = new Set<string>();
const failedFaviconHosts = new Set<string>();

const MONOGRAM_PALETTE = [
  { bg: 'bg-[#EEF2FF]', text: 'text-[#3730A3]', border: 'border-[#C7D2FE]' },
  { bg: 'bg-[#ECFDF5]', text: 'text-[#065F46]', border: 'border-[#A7F3D0]' },
  { bg: 'bg-[#FFF7ED]', text: 'text-[#9A3412]', border: 'border-[#FED7AA]' },
  { bg: 'bg-[#F0F9FF]', text: 'text-[#075985]', border: 'border-[#BAE6FD]' },
  { bg: 'bg-[#FDF2F8]', text: 'text-[#9D174D]', border: 'border-[#FBCFE8]' },
  { bg: 'bg-[#F5F3FF]', text: 'text-[#5B21B6]', border: 'border-[#DDD6FE]' },
  { bg: 'bg-[#FEFCE8]', text: 'text-[#854D0E]', border: 'border-[#FDE68A]' },
  { bg: 'bg-[#F1F5F9]', text: 'text-[#334155]', border: 'border-[#CBD5E1]' },
];

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', { box: string; img: string; text: string }> = {
  xs: { box: 'h-[14px] w-[14px] rounded-[3px]', img: 'h-[12px] w-[12px]', text: 'text-[8.5px]' },
  sm: { box: 'h-[18px] w-[18px] rounded-[4px]', img: 'h-[14px] w-[14px]', text: 'text-[9.5px]' },
  md: { box: 'h-[22px] w-[22px] rounded-[5px]', img: 'h-[16px] w-[16px]', text: 'text-[10.5px]' },
};

export function extractSiteHost(url?: string, domain?: string): string {
  const candidate = (domain || '').trim();
  if (candidate && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(candidate.replace(/^www\./i, ''))) {
    return candidate.toLowerCase().replace(/^www\./i, '');
  }
  if (!url) return '';
  try {
    const parsed = new URL(url.startsWith('http') ? url : `https://${url}`);
    return parsed.hostname.toLowerCase().replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function hashDomain(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function initialStatusForHost(host: string): 'loading' | 'loaded' | 'fallback' {
  if (!host) return 'fallback';
  if (loadedFaviconHosts.has(host)) return 'loaded';
  if (failedFaviconHosts.has(host)) return 'fallback';
  return 'loading';
}

/**
 * Renders a real website favicon via our SSRF-safe `/api/favicon` proxy with a
 * deterministic editorial monogram fallback so broken image icons never appear.
 */
export const SiteLogo: React.FC<SiteLogoProps> = ({
  url,
  domain,
  label,
  size = 'xs',
  className = '',
}) => {
  const host = useMemo(() => extractSiteHost(url, domain), [url, domain]);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'fallback'>(() =>
    initialStatusForHost(host),
  );
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const next = initialStatusForHost(host);
    setStatus(next);
    const img = imgRef.current;
    if (host && img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      loadedFaviconHosts.add(host);
      setStatus('loaded');
    }
  }, [host]);

  const styleSpec = SIZE_CLASSES[size];
  const palette = useMemo(() => {
    const key = host || label || 'source';
    return MONOGRAM_PALETTE[hashDomain(key) % MONOGRAM_PALETTE.length];
  }, [host, label]);

  const initial = useMemo(() => {
    const cleaned = (host || label || 'S').replace(/^[^a-z0-9]+/i, '');
    return (cleaned[0] || 'S').toUpperCase();
  }, [host, label]);

  const faviconSrc = host ? `/api/favicon?domain=${encodeURIComponent(host)}` : '';

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden border select-none ${styleSpec.box} ${
        status === 'loaded'
          ? 'border-[#E6E8EC] bg-white'
          : `${palette.bg} ${palette.border}`
      } ${className}`}
      aria-hidden="true"
    >
      {status !== 'loaded' && (
        <span className={`font-mono font-semibold leading-none ${palette.text} ${styleSpec.text}`}>
          {initial}
        </span>
      )}
      {host && status !== 'fallback' && (
        <img
          ref={imgRef}
          src={faviconSrc}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              loadedFaviconHosts.add(host);
              failedFaviconHosts.delete(host);
              setStatus('loaded');
            } else {
              failedFaviconHosts.add(host);
              setStatus('fallback');
            }
          }}
          onError={() => {
            failedFaviconHosts.add(host);
            setStatus('fallback');
          }}
          className={`${styleSpec.img} object-contain transition-opacity duration-150 ${
            status === 'loaded' ? 'opacity-100' : 'opacity-0 absolute inset-0 m-auto'
          }`}
        />
      )}
    </span>
  );
};
