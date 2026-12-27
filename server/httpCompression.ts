import zlib from 'node:zlib';
import type express from 'express';

const COMPRESSIBLE_MIME_RE =
  /^(?:text\/|application\/(?:json|javascript|xml|xhtml\+xml|x-javascript|wasm)|image\/svg\+xml)/i;

export const MIN_ASYNC_COMPRESS_BYTES = 1024;
export const DYNAMIC_BROTLI_QUALITY = 1;
export const DYNAMIC_GZIP_LEVEL = 1;

/**
 * Streaming async HTTP compression middleware (C-11).
 * Uses zlib.createBrotliCompress() / zlib.createGzip() instead of synchronous
 * *Sync calls, and bypasses SSE, 204/304, already-encoded, and binary responses.
 */
function negotiateEncoding(acceptEncodingHeader: string): 'br' | 'gzip' | null {
  if (!acceptEncodingHeader) return null;
  const weights = new Map<string, number>();
  for (const rawPart of acceptEncodingHeader.split(',')) {
    const trimmed = rawPart.trim();
    if (!trimmed) continue;
    const [codingPart, ...params] = trimmed.split(';').map((s) => s.trim());
    const coding = codingPart.toLowerCase();
    if (!coding) continue;
    let q = 1;
    for (const param of params) {
      const match = /^q\s*=\s*([0-9.]+)$/i.exec(param);
      if (match) {
        const parsed = Number.parseFloat(match[1]);
        q = Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : 0;
      }
    }
    weights.set(coding, q);
  }
  const wildcardQ = weights.get('*');
  const brQ = weights.has('br') ? weights.get('br')! : (wildcardQ ?? 0);
  const gzipQ = weights.has('gzip') ? weights.get('gzip')! : (wildcardQ ?? 0);
  if (brQ <= 0 && gzipQ <= 0) return null;
  return brQ >= gzipQ ? 'br' : 'gzip';
}

export function createAsyncCompressionMiddleware(): express.RequestHandler {
  return (req, res, next) => {
    if (req.method === 'HEAD' || req.path.endsWith('/stream')) {
      next();
      return;
    }
    const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
    const encoding = negotiateEncoding(acceptEncoding);
    if (!encoding) {
      next();
      return;
    }

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const origFlushHeaders = res.flushHeaders?.bind(res);

    let mode: 'undecided' | 'bypass' | 'compress' = 'undecided';
    let compressor: zlib.BrotliCompress | zlib.Gzip | null = null;
    let initialChunks: Buffer[] = [];
    let initialBytes = 0;

    const shouldBypass = (): boolean => {
      if (res.statusCode === 204 || res.statusCode === 304) return true;
      if (res.getHeader('content-encoding')) return true;
      const ct = String(res.getHeader('content-type') ?? '').toLowerCase();
      if (ct.includes('text/event-stream')) return true;
      if (ct && !COMPRESSIBLE_MIME_RE.test(ct.split(';')[0].trim())) return true;
      return false;
    };

    const switchToBypass = (): void => {
      if (mode === 'bypass') return;
      mode = 'bypass';
      for (const c of initialChunks) {
        origWrite(c);
      }
      initialChunks = [];
      initialBytes = 0;
    };

    const initCompressor = (): zlib.BrotliCompress | zlib.Gzip => {
      mode = 'compress';
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', encoding);
      res.vary('Accept-Encoding');

      const stream =
        encoding === 'br'
          ? zlib.createBrotliCompress({
              params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: DYNAMIC_BROTLI_QUALITY,
                [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
              },
            })
          : zlib.createGzip({ level: DYNAMIC_GZIP_LEVEL });

      stream.on('data', (chunk: Buffer) => {
        if (!res.writableEnded && !res.destroyed) {
          const ok = origWrite(chunk);
          if (ok === false) {
            stream.pause();
            res.once('drain', () => {
              if (!stream.destroyed) stream.resume();
            });
          }
        }
      });
      stream.on('error', () => {
        if (!res.writableEnded) {
          origEnd();
        }
      });
      res.once('close', () => {
        if (!stream.destroyed) stream.destroy();
      });

      for (const c of initialChunks) {
        stream.write(c);
      }
      initialChunks = [];
      initialBytes = 0;
      compressor = stream;
      return stream;
    };

    if (origFlushHeaders) {
      res.flushHeaders = () => {
        if (mode === 'undecided') switchToBypass();
        return origFlushHeaders();
      };
    }

    res.write = ((chunk: unknown, enc?: BufferEncoding, cb?: (err?: Error | null) => void) => {
      const doneCb =
        typeof enc === 'function'
          ? (enc as (err?: Error | null) => void)
          : typeof cb === 'function'
            ? cb
            : undefined;
      if (mode === 'bypass' || (mode === 'undecided' && shouldBypass())) {
        switchToBypass();
        return origWrite(chunk as never, enc as never, cb as never);
      }
      const buf =
        chunk === undefined || chunk === null
          ? Buffer.alloc(0)
          : Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(String(chunk), typeof enc === 'string' ? enc : 'utf8');

      if (mode === 'compress' && compressor) {
        return compressor.write(buf, doneCb);
      }

      if (buf.length > 0) {
        initialChunks.push(buf);
        initialBytes += buf.length;
      }
      if (initialBytes >= MIN_ASYNC_COMPRESS_BYTES) {
        initCompressor();
      }
      if (doneCb) doneCb(null);
      return true;
    }) as typeof res.write;

    res.end = ((chunk?: unknown, enc?: BufferEncoding, cb?: () => void) => {
      const callback =
        typeof chunk === 'function'
          ? (chunk as () => void)
          : typeof enc === 'function'
            ? (enc as () => void)
            : cb;

      if (mode === 'bypass' || (mode === 'undecided' && shouldBypass())) {
        switchToBypass();
        return origEnd(chunk as never, enc as never, cb as never);
      }

      const tail =
        chunk !== undefined && chunk !== null && typeof chunk !== 'function'
          ? Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(String(chunk), typeof enc === 'string' ? enc : 'utf8')
          : Buffer.alloc(0);

      if (mode === 'compress' && compressor) {
        const stream = compressor;
        stream.once('end', () => {
          origEnd(callback);
        });
        if (tail.length > 0) {
          stream.end(tail);
        } else {
          stream.end();
        }
        return res;
      }

      if (tail.length > 0) {
        initialChunks.push(tail);
        initialBytes += tail.length;
      }

      if (initialBytes < MIN_ASYNC_COMPRESS_BYTES || shouldBypass()) {
        const body = initialChunks.length === 1 ? initialChunks[0] : Buffer.concat(initialChunks);
        initialChunks = [];
        initialBytes = 0;
        mode = 'bypass';
        return origEnd(body, callback);
      }

      const stream = initCompressor();
      stream.once('end', () => {
        origEnd(callback);
      });
      stream.end();
      return res;
    }) as typeof res.end;

    next();
  };
}
