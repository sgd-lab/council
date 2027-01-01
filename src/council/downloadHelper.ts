/**
 * Unified, reliable browser download helpers for Council exports.
 * Uses fetch -> Blob -> DOM-attached <a download> with generous revocation timeout
 * so downloads work reliably across Chrome, Safari, Firefox, Electron, and auth-protected routes.
 */

import { withAuthFetchInit } from './apiAuth';

const BLOB_REVOKE_DELAY_MS = 30_000;

export function sanitizeDownloadSlug(raw: string, fallback = 'visual'): string {
  const cleaned = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function sanitizeHeaderFilename(raw: string): string | null {
  const cleaned = (raw.split(/[\\/]/).pop() ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, '')
    .trim();
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : null;
}

function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const starMatch = header.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\n]+)/i);
  if (starMatch?.[1]) {
    try {
      return sanitizeHeaderFilename(decodeURIComponent(starMatch[1].trim().replace(/^["']|["']$/g, '')));
    } catch {
      return sanitizeHeaderFilename(starMatch[1].trim().replace(/^["']|["']$/g, ''));
    }
  }
  const plainMatch = header.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\n]+)/i);
  const candidate = (plainMatch?.[1] ?? plainMatch?.[2] ?? '').trim();
  return candidate ? sanitizeHeaderFilename(candidate) : null;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), BLOB_REVOKE_DELAY_MS);
}

function isSameOriginUrl(url: string): boolean {
  if (typeof window === 'undefined') return url.startsWith('/');
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.origin === window.location.origin;
  } catch {
    return false;
  }
}

export function triggerDataUrlDownload(dataUrl: string, filename: string): void {
  if (!/^data:/i.test(String(dataUrl ?? '').trim())) {
    throw new Error('triggerDataUrlDownload only accepts data: URLs.');
  }
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export async function downloadFromUrl(
  url: string,
  fallbackFilename: string,
  init?: RequestInit,
): Promise<{ filename: string; bytes: number }> {
  const baseInit: RequestInit = {
    cache: 'no-store',
    credentials: 'same-origin',
    ...init,
  };
  const res = await fetch(url, isSameOriginUrl(url) ? withAuthFetchInit(baseInit) : baseInit);

  if (!res.ok) {
    let detail = `Export failed (${res.status})`;
    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('application/json')) {
      try {
        const body = (await res.json()) as { error?: string; message?: string };
        if (body?.error || body?.message) {
          detail = String(body.error || body.message);
        }
      } catch {
        // ignore parse failure
      }
    } else {
      try {
        const text = (await res.text()).trim();
        if (text && text.length < 240) detail = text;
      } catch {
        // ignore
      }
    }
    throw new Error(detail);
  }

  const blob = await res.blob();
  const serverFilename = parseContentDispositionFilename(
    res.headers.get('content-disposition'),
  );
  const filename = serverFilename || fallbackFilename;
  triggerBlobDownload(blob, filename);
  return { filename, bytes: blob.size };
}
