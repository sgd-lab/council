import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import { z } from 'zod';
import {
  computeSha256,
  createDocumentAnnotation,
  findLibraryDocumentByDoi,
  findLibraryDocumentBySha256,
  storeRawLibraryFile,
  upsertLibraryDocument,
} from '../libraryDb';
import { parseDocumentBuffer } from '../documentParser';

export const DEFAULT_MAX_CLIPPER_PDF_BYTES = 25 * 1024 * 1024;
const PDF_MAGIC_HEADER = Buffer.from('%PDF-', 'ascii');

export const ClipperHighlightSchema = z.object({
  quote: z.string().trim().min(1).max(20_000),
  note: z.string().trim().max(10_000).optional(),
  color: z.string().trim().min(1).max(32).optional(),
  page: z.number().int().min(1).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
});

export const ClipperPdfBlobSchema = z.object({
  filename: z.string().trim().min(1).max(256),
  mimeType: z.literal('application/pdf'),
  base64: z.string().min(1),
  byteLength: z.number().int().nonnegative().optional(),
});

export const ClipperIngestPayloadSchema = z.object({
  mode: z.enum(['article', 'pdf', 'highlight']).default('article'),
  url: z.string().url().refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'URL must use http or https protocol.'),
  title: z.string().trim().min(1).max(1000),
  authors: z.array(z.string().trim().min(1)).max(200).default([]),
  year: z.number().int().min(1800).max(2100).optional(),
  venue: z.string().trim().max(500).optional(),
  doi: z.string().trim().max(256).optional(),
  arxivId: z.string().trim().max(128).optional(),
  pmid: z.string().trim().max(64).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  collectionId: z.string().trim().min(1).max(128).optional(),
  councilId: z.string().trim().min(1).max(128).optional(),
  articleMarkdown: z.string().max(2_000_000).optional(),
  articleHtml: z.string().max(4_000_000).optional(),
  pdfBlob: ClipperPdfBlobSchema.optional(),
  highlight: ClipperHighlightSchema.optional(),
});

export type ClipperIngestPayloadInput = z.infer<typeof ClipperIngestPayloadSchema>;

export interface ClipperRouterDeps {
  version?: string;
  apiToken?: string;
  maxPdfBytes?: number;
  parseDocument?: typeof parseDocumentBuffer;
  findBySha256?: typeof findLibraryDocumentBySha256;
  findByDoi?: typeof findLibraryDocumentByDoi;
  upsertDocument?: typeof upsertLibraryDocument;
  storeRawFile?: typeof storeRawLibraryFile;
  createAnnotation?: typeof createDocumentAnnotation;
}

export function hasPdfMagicBytes(buffer: Buffer): boolean {
  return buffer.length >= PDF_MAGIC_HEADER.length && buffer.subarray(0, 5).equals(PDF_MAGIC_HEADER);
}

function timingSafeTokenEquals(provided: string, expected: string): boolean {
  const hashA = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isAllowedClipperOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  if (
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('moz-extension://') ||
    origin.startsWith('safari-web-extension://')
  ) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

const inFlightClipperSha256 = new Map<string, number>();

function sanitizeFilename(rawName: string, fallbackExt: string): string {
  const cleaned = rawName
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  if (!cleaned) return `clipped-document${fallbackExt}`;
  return cleaned.toLowerCase().endsWith(fallbackExt.toLowerCase())
    ? cleaned
    : `${cleaned}${fallbackExt}`;
}

function synthesizeMarkdownFromPayload(payload: ClipperIngestPayloadInput): string {
  const lines: string[] = [`# ${payload.title}`, '', `Source: ${payload.url}`];
  if (payload.authors.length > 0) {
    lines.push(`Authors: ${payload.authors.join(', ')}`);
  }
  if (payload.year !== undefined) {
    lines.push(`Year: ${payload.year}`);
  }
  if (payload.venue) {
    lines.push(`Venue: ${payload.venue}`);
  }
  if (payload.doi) {
    lines.push(`DOI: ${payload.doi}`);
  }
  if (payload.arxivId) {
    lines.push(`arXiv: ${payload.arxivId}`);
  }
  if (payload.pmid) {
    lines.push(`PMID: ${payload.pmid}`);
  }
  if (payload.highlight) {
    lines.push('', '## Highlight', '', `> ${payload.highlight.quote}`);
    if (payload.highlight.note) {
      lines.push('', payload.highlight.note);
    }
  }
  return `${lines.join('\n')}\n`;
}

function decodeBase64Strict(raw: string): Buffer | null {
  const normalized = raw.replace(/\s+/g, '');
  if (!normalized || normalized.length % 4 === 1) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    return null;
  }
  const buf = Buffer.from(normalized, 'base64');
  return buf.length > 0 ? buf : null;
}

export function createClipperRouter(deps: ClipperRouterDeps = {}): express.Router {
  const router = express.Router();
  const version = deps.version ?? '0.3.0';
  const maxPdfBytes = deps.maxPdfBytes ?? DEFAULT_MAX_CLIPPER_PDF_BYTES;
  const parseDocument = deps.parseDocument ?? parseDocumentBuffer;
  const findBySha256 = deps.findBySha256 ?? findLibraryDocumentBySha256;
  const findByDoi = deps.findByDoi ?? findLibraryDocumentByDoi;
  const upsertDocument = deps.upsertDocument ?? upsertLibraryDocument;
  const storeRawFile = deps.storeRawFile ?? storeRawLibraryFile;
  const createAnnotation = deps.createAnnotation ?? createDocumentAnnotation;

  const resolveExpectedToken = (): string => {
    if (typeof deps.apiToken === 'string') {
      return deps.apiToken.trim();
    }
    return process.env.COUNCIL_API_TOKEN?.trim() || '';
  };

  router.use('/api/clipper', (req, res, next) => {
    const origin = req.headers.origin;
    if (isAllowedClipperOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin!);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Council-Token, Authorization');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  router.get('/api/clipper/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'council-web-clipper',
      version,
      timestamp: new Date().toISOString(),
    });
  });

  router.post(
    '/api/clipper/ingest',
    (req, res, next) => {
      const expectedToken = resolveExpectedToken();
      if (expectedToken) {
        const clipperToken =
          typeof req.headers['x-council-token'] === 'string'
            ? req.headers['x-council-token'].trim()
            : '';
        const authHeader = req.headers.authorization ?? '';
        const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
        const supplied = clipperToken || bearerMatch?.[1]?.trim() || '';
        if (!supplied || !timingSafeTokenEquals(supplied, expectedToken)) {
          res.status(401).json({ error: 'Unauthorized: valid X-Council-Token header required.' });
          return;
        }
      }
      next();
    },
    express.json({ limit: '40mb' }),
    async (req, res) => {
      try {
        const parsedBody = ClipperIngestPayloadSchema.safeParse(req.body);
        if (!parsedBody.success) {
          res.status(400).json({
            error: 'Invalid web clipper ingest payload.',
            issues: parsedBody.error.issues,
          });
          return;
        }

        const payload = parsedBody.data;
        let buffer: Buffer;
        let filename: string;
        let mimeType: string;

        if (payload.pdfBlob) {
          const decoded = decodeBase64Strict(payload.pdfBlob.base64);
          if (!decoded) {
            res.status(400).json({ error: 'Invalid base64 encoding for PDF blob.' });
            return;
          }
          if (decoded.length > maxPdfBytes) {
            res.status(413).json({
              error: `PDF exceeds the maximum allowed size of ${maxPdfBytes} bytes.`,
            });
            return;
          }
          if (!hasPdfMagicBytes(decoded)) {
            res.status(400).json({
              error: 'Invalid PDF payload: missing %PDF- magic header.',
            });
            return;
          }
          buffer = decoded;
          filename = sanitizeFilename(payload.pdfBlob.filename, '.pdf');
          mimeType = 'application/pdf';
        } else if (payload.articleMarkdown && payload.articleMarkdown.trim()) {
          buffer = Buffer.from(payload.articleMarkdown, 'utf8');
          filename = sanitizeFilename(payload.title, '.md');
          mimeType = 'text/markdown';
        } else if (payload.articleHtml && payload.articleHtml.trim()) {
          buffer = Buffer.from(payload.articleHtml, 'utf8');
          filename = sanitizeFilename(payload.title, '.html');
          mimeType = 'text/html';
        } else {
          const synthesized = synthesizeMarkdownFromPayload(payload);
          buffer = Buffer.from(synthesized, 'utf8');
          filename = sanitizeFilename(payload.title, '.md');
          mimeType = 'text/markdown';
        }

        const sha256 = computeSha256(buffer);
        const existing =
          findBySha256(sha256) ?? (payload.doi ? findByDoi(payload.doi) : null);

        if (existing) {
          let annotationId: string | null = null;
          if (payload.highlight) {
            const ann = createAnnotation(existing.id, {
              page: payload.highlight.page ?? 1,
              rects: [],
              quote: payload.highlight.quote,
              note: payload.highlight.note ?? '',
              color: payload.highlight.color ?? 'yellow',
              tags: payload.highlight.tags ?? payload.tags ?? ['web-clipper'],
            });
            annotationId = ann.id;
          }
          res.status(200).json({
            docId: existing.id,
            title: existing.title,
            deduplicated: true,
            annotationId,
          });
          return;
        }

        const docId = `doc-${crypto.randomBytes(5).toString('hex')}`;
        const stored = storeRawFile(buffer, filename);
        inFlightClipperSha256.set(stored.sha256, (inFlightClipperSha256.get(stored.sha256) ?? 0) + 1);
        let saved: ReturnType<typeof upsertDocument>;
        try {
          const parsedDoc = await parseDocument(buffer, {
            filename,
            mimeType,
            docId,
          });

          const mergedTags = Array.from(
            new Set([...(parsedDoc.tags ?? []), ...(payload.tags ?? []), 'web-clipper']),
          );
          const mergedAuthors =
            payload.authors.length > 0 ? payload.authors : parsedDoc.authors;

          saved = upsertDocument({
            id: docId,
            sha256: stored.sha256,
            filename,
            filePath: stored.relativePath,
            title: payload.title || parsedDoc.title,
            authors: mergedAuthors,
            year: payload.year ?? parsedDoc.year ?? null,
            venue: payload.venue ?? parsedDoc.venue ?? null,
            doi: payload.doi ?? parsedDoc.doi ?? null,
            arxivId: payload.arxivId ?? parsedDoc.arxivId ?? null,
            pmid: payload.pmid ?? parsedDoc.pmid ?? null,
            sourceUrl: payload.url,
            kind: parsedDoc.kind,
            mimeType: parsedDoc.mimeType,
            sizeBytes: buffer.length,
            executiveSummary: parsedDoc.executiveSummary,
            keyPoints: parsedDoc.keyPoints,
            entities: parsedDoc.entities,
            tags: mergedTags,
            ocrEngine: parsedDoc.ocrEngine,
            status: 'ready',
            pages: parsedDoc.pages,
            chunks: parsedDoc.chunks,
            tables: parsedDoc.tables,
            metrics: parsedDoc.metrics,
            collectionIds: payload.collectionId ? [payload.collectionId] : undefined,
            councilId: payload.councilId ?? null,
          });
        } catch (ingestErr) {
          const remaining = (inFlightClipperSha256.get(stored.sha256) ?? 1) - 1;
          if (remaining <= 0) inFlightClipperSha256.delete(stored.sha256);
          else inFlightClipperSha256.set(stored.sha256, remaining);
          if (remaining <= 0 && stored.filePath && !findBySha256(stored.sha256)) {
            try {
              fs.unlinkSync(stored.filePath);
            } catch {
              // ignore cleanup errors
            }
          }
          throw ingestErr;
        }
        {
          const remaining = (inFlightClipperSha256.get(stored.sha256) ?? 1) - 1;
          if (remaining <= 0) inFlightClipperSha256.delete(stored.sha256);
          else inFlightClipperSha256.set(stored.sha256, remaining);
        }

        let annotationId: string | null = null;
        if (payload.highlight) {
          const ann = createAnnotation(saved.id, {
            page: payload.highlight.page ?? 1,
            rects: [],
            quote: payload.highlight.quote,
            note: payload.highlight.note ?? '',
            color: payload.highlight.color ?? 'yellow',
            tags: payload.highlight.tags ?? payload.tags ?? ['web-clipper'],
          });
          annotationId = ann.id;
        }

        res.status(201).json({
          docId: saved.id,
          title: saved.title,
          deduplicated: false,
          annotationId,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Web clipper ingest failed.',
        });
      }
    },
  );

  return router;
}
