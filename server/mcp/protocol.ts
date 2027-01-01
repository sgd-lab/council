import type { Readable, Writable } from 'node:stream';
import { PiiBlockedError } from '../engine/piiScanner';
import { McpRateLimitError, type McpRateLimiter } from './rateLimit';

export const JSONRPC_VERSION = '2.0' as const;
export const MCP_PROTOCOL_VERSION = '2024-11-05' as const;
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26'] as const;
export const DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_HEADER_BYTES = 16 * 1024;

export const JsonRpcErrorCode = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  FRAME_TOO_LARGE: -32000,
  FORBIDDEN: -32003,
  RATE_LIMITED: -32029,
} as const;

export type JsonRpcErrorCodeValue = (typeof JsonRpcErrorCode)[keyof typeof JsonRpcErrorCode];
export type JsonRpcId = string | number | null;
export type StdioFramingMode = 'content-length' | 'ndjson';

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcRequest {
  jsonrpc: typeof JSONRPC_VERSION;
  id: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  jsonrpc: typeof JSONRPC_VERSION;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: typeof JSONRPC_VERSION;
  id: JsonRpcId;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: typeof JSONRPC_VERSION;
  id: JsonRpcId;
  error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export interface McpImplementationInfo {
  name: string;
  version: string;
}

export interface McpServerCapabilities {
  tools?: {
    listChanged?: boolean;
  };
  resources?: {
    subscribe?: boolean;
    listChanged?: boolean;
  };
}

export interface McpInitializeParams {
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  clientInfo?: McpImplementationInfo;
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities: McpServerCapabilities;
  serverInfo: McpImplementationInfo;
}

export interface McpToolInputSchema {
  type: 'object';
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: McpToolInputSchema;
}

export interface McpToolTextContent {
  type: 'text';
  text: string;
}

export interface McpToolCallResult {
  content: McpToolTextContent[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

export interface McpToolHandler {
  definition: McpToolDefinition;
  execute: (args: Record<string, unknown>) => Promise<McpToolCallResult>;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

export interface McpResourceReadResult {
  contents: McpResourceContent[];
}

export interface McpResourceHandler {
  definition: McpResourceDefinition;
  read: () => Promise<McpResourceReadResult>;
}

export class McpRpcError extends Error {
  public readonly code: number;
  public readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'McpRpcError';
    this.code = code;
    this.data = data;
  }
}

export class McpFrameTooLargeError extends McpRpcError {
  public readonly maxBytes: number;
  public readonly actualBytes: number;

  constructor(maxBytes: number, actualBytes: number, detail?: string) {
    super(
      JsonRpcErrorCode.FRAME_TOO_LARGE,
      detail ??
        `MCP frame exceeds maximum allowed size (${actualBytes} bytes > ${maxBytes} bytes).`,
      {
        code: 'ERR_MCP_FRAME_TOO_LARGE',
        maxBytes,
        actualBytes,
      },
    );
    this.name = 'McpFrameTooLargeError';
    this.maxBytes = maxBytes;
    this.actualBytes = actualBytes;
  }
}

export function createSuccessResponse(id: JsonRpcId, result: unknown): JsonRpcSuccessResponse {
  return {
    jsonrpc: JSONRPC_VERSION,
    id,
    result,
  };
}

export function createErrorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcErrorResponse {
  return {
    jsonrpc: JSONRPC_VERSION,
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

export function formatStdioMessage(
  message: JsonRpcResponse | JsonRpcNotification | JsonRpcRequest,
  mode: StdioFramingMode = 'content-length',
): string {
  const body = JSON.stringify(message);
  if (mode === 'ndjson') {
    return `${body}\n`;
  }
  const byteLength = Buffer.byteLength(body, 'utf8');
  return `Content-Length: ${byteLength}\r\n\r\n${body}`;
}

export interface DecodedStdioFrame {
  raw: string;
  mode: StdioFramingMode;
}

export interface StdioFrameDecoderOptions {
  maxFrameBytes?: number;
  maxHeaderBytes?: number;
}

export class StdioFrameDecoder {
  public readonly maxFrameBytes: number;
  public readonly maxHeaderBytes: number;
  private readonly maxBufferBytes: number;
  private chunks: Buffer[] = [];
  private headIdx = 0;
  private headOffset = 0;
  private bufferedBytes = 0;
  /** When non-null, a Content-Length header has already been parsed and consumed; waiting for body bytes. */
  private pendingContentLength: number | null = null;
  /** True once the current frame's leading bytes are known not to be a Content-Length header. */
  private currentFrameIsNdjson = false;
  /** Incremental scan state for the next 0x0a byte in NDJSON mode (O(N) total across chunks). */
  private ndjsonScannedBytes = 0;
  private ndjsonScanChunkIdx = 0;
  private ndjsonScanChunkOffset = 0;

  constructor(options: StdioFrameDecoderOptions = {}) {
    this.maxFrameBytes = Math.max(256, Math.floor(options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));
    this.maxHeaderBytes = Math.max(256, Math.floor(options.maxHeaderBytes ?? DEFAULT_MAX_HEADER_BYTES));
    this.maxBufferBytes = this.maxFrameBytes + this.maxHeaderBytes;
  }

  public getBufferedBytes(): number {
    return this.bufferedBytes;
  }

  public reset(): void {
    this.chunks = [];
    this.headIdx = 0;
    this.headOffset = 0;
    this.bufferedBytes = 0;
    this.pendingContentLength = null;
    this.currentFrameIsNdjson = false;
    this.ndjsonScannedBytes = 0;
    this.ndjsonScanChunkIdx = 0;
    this.ndjsonScanChunkOffset = 0;
  }

  public push(chunk: Buffer | string): DecodedStdioFrame[] {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    if (incoming.length === 0) return [];

    // Enforce strict buffer ceiling BEFORE storing chunk to prevent OOM DoS.
    const projectedBytes = this.bufferedBytes + incoming.length;
    if (projectedBytes > this.maxBufferBytes) {
      this.reset();
      throw new McpFrameTooLargeError(
        this.maxFrameBytes,
        projectedBytes,
        `MCP stdio buffer limit exceeded (${projectedBytes} bytes > ${this.maxBufferBytes} byte cap).`,
      );
    }

    this.chunks.push(incoming);
    this.bufferedBytes = projectedBytes;
    const frames: DecodedStdioFrame[] = [];

    while (this.bufferedBytes > 0) {
      // Fast path: Content-Length header already parsed & consumed; wait in O(1) for body bytes.
      if (this.pendingContentLength !== null) {
        if (this.bufferedBytes < this.pendingContentLength) break;
        const raw = this.consumeUtf8(this.pendingContentLength);
        this.pendingContentLength = null;
        this.resetFrameScanState();
        frames.push({ raw, mode: 'content-length' });
        continue;
      }

      if (!this.currentFrameIsNdjson) {
        if (this.stripLeadingEmptyLines()) {
          this.resetFrameScanState();
        }
        if (this.bufferedBytes === 0) break;

        const firstByte = this.chunks[this.headIdx][this.headOffset];
        const startsWithAsciiLetter =
          (firstByte >= 0x41 && firstByte <= 0x5a) || (firstByte >= 0x61 && firstByte <= 0x7a);

        let isHeaderFramed = false;
        if (startsWithAsciiLetter) {
          const previewLimit = Math.min(this.maxHeaderBytes, 1024);
          const previewLen = Math.min(this.bufferedBytes, previewLimit);
          const headerPreview = this.peekUtf8(previewLen);
          isHeaderFramed =
            /^content-length\s*:/i.test(headerPreview) ||
            (/^[a-z][a-z0-9-]*\s*:/i.test(headerPreview) &&
              /(?:^|\r?\n)content-length\s*:/i.test(headerPreview));
          if (!isHeaderFramed && this.bufferedBytes >= previewLimit) {
            this.currentFrameIsNdjson = true;
          }
        } else {
          this.currentFrameIsNdjson = true;
        }

        if (isHeaderFramed) {
          const headerInfo = this.findHeaderSeparator();
          if (!headerInfo) {
            if (this.bufferedBytes > this.maxHeaderBytes) {
              const actual = this.bufferedBytes;
              this.reset();
              throw new McpFrameTooLargeError(
                this.maxHeaderBytes,
                actual,
                `MCP Content-Length header exceeded maximum allowed size (${actual} bytes > ${this.maxHeaderBytes} bytes).`,
              );
            }
            break;
          }
          if (headerInfo.index > this.maxHeaderBytes) {
            this.reset();
            throw new McpFrameTooLargeError(
              this.maxHeaderBytes,
              headerInfo.index,
              `MCP Content-Length header exceeded maximum allowed size (${headerInfo.index} bytes > ${this.maxHeaderBytes} bytes).`,
            );
          }

          const headerText = this.consumeUtf8(headerInfo.index);
          this.discardBytes(headerInfo.separatorLength);
          this.resetFrameScanState();

          const clMatches = headerText.match(/content-length\s*:\s*\d+/gi);
          if (clMatches && clMatches.length > 1) {
            this.reset();
            throw new McpRpcError(
              JsonRpcErrorCode.INVALID_REQUEST,
              'Duplicate Content-Length headers in MCP frame.',
            );
          }
          const match = headerText.match(/content-length\s*:\s*(\d+)/i);
          if (!match) {
            frames.push({ raw: headerText, mode: 'content-length' });
            continue;
          }

          const contentLength = Number.parseInt(match[1], 10);
          if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
            this.reset();
            throw new McpRpcError(
              JsonRpcErrorCode.INVALID_REQUEST,
              `Invalid Content-Length header value: ${match[1]}`,
            );
          }
          if (contentLength > this.maxFrameBytes) {
            this.reset();
            throw new McpFrameTooLargeError(
              this.maxFrameBytes,
              contentLength,
              `MCP Content-Length (${contentLength} bytes) exceeds maximum allowed frame size (${this.maxFrameBytes} bytes).`,
            );
          }

          if (this.bufferedBytes < contentLength) {
            this.pendingContentLength = contentLength;
            break;
          }

          const raw = this.consumeUtf8(contentLength);
          this.resetFrameScanState();
          frames.push({ raw, mode: 'content-length' });
          continue;
        }
      }

      const newlineIdx = this.findNewlineIncremental();
      if (newlineIdx === -1) {
        if (this.bufferedBytes > this.maxFrameBytes) {
          const actual = this.bufferedBytes;
          this.reset();
          throw new McpFrameTooLargeError(
            this.maxFrameBytes,
            actual,
            `MCP NDJSON frame exceeds maximum allowed size (${actual} bytes > ${this.maxFrameBytes} bytes).`,
          );
        }
        break;
      }
      if (newlineIdx > this.maxFrameBytes) {
        this.reset();
        throw new McpFrameTooLargeError(
          this.maxFrameBytes,
          newlineIdx,
          `MCP NDJSON frame exceeds maximum allowed size (${newlineIdx} bytes > ${this.maxFrameBytes} bytes).`,
        );
      }

      const rawLine = this.consumeUtf8(newlineIdx);
      this.discardBytes(1); // consume 0x0a
      this.resetFrameScanState();

      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line.trim().length > 0) {
        frames.push({ raw: line, mode: 'ndjson' });
      }
    }

    return frames;
  }

  public flushRemaining(): DecodedStdioFrame[] {
    if (this.bufferedBytes > this.maxFrameBytes) {
      const actual = this.bufferedBytes;
      this.reset();
      throw new McpFrameTooLargeError(this.maxFrameBytes, actual);
    }
    if (this.bufferedBytes === 0) {
      this.reset();
      return [];
    }
    const remaining = this.consumeUtf8(this.bufferedBytes).trim();
    this.reset();
    if (!remaining) return [];
    return [{ raw: remaining, mode: 'ndjson' }];
  }

  private resetFrameScanState(): void {
    this.currentFrameIsNdjson = false;
    this.ndjsonScannedBytes = 0;
    this.ndjsonScanChunkIdx = this.headIdx;
    this.ndjsonScanChunkOffset = this.headOffset;
  }

  private compactChunksIfNeeded(): void {
    if (this.bufferedBytes === 0) {
      this.chunks = [];
      this.headIdx = 0;
      this.headOffset = 0;
      this.ndjsonScanChunkIdx = 0;
      this.ndjsonScanChunkOffset = 0;
      return;
    }
    if (this.headIdx >= 64 && this.headIdx * 2 >= this.chunks.length) {
      const shift = this.headIdx;
      this.chunks = this.chunks.slice(shift);
      this.headIdx = 0;
      this.ndjsonScanChunkIdx = Math.max(0, this.ndjsonScanChunkIdx - shift);
    }
  }

  private stripLeadingEmptyLines(): boolean {
    let stripped = false;
    while (this.bufferedBytes > 0) {
      const head = this.chunks[this.headIdx];
      let off = this.headOffset;
      while (off < head.length) {
        const byte = head[off];
        if (byte === 0x0d || byte === 0x0a) {
          off += 1;
          stripped = true;
        } else {
          break;
        }
      }
      const delta = off - this.headOffset;
      if (delta === 0) break;
      this.bufferedBytes -= delta;
      if (off >= head.length) {
        this.headIdx += 1;
        this.headOffset = 0;
      } else {
        this.headOffset = off;
        break;
      }
    }
    if (stripped) {
      this.compactChunksIfNeeded();
    }
    return stripped;
  }

  private peekBuffer(byteLen: number): Buffer {
    const head = this.chunks[this.headIdx];
    const headAvail = head.length - this.headOffset;
    if (byteLen <= headAvail) {
      return head.subarray(this.headOffset, this.headOffset + byteLen);
    }
    const out = Buffer.allocUnsafe(byteLen);
    let copied = 0;
    let idx = this.headIdx;
    let off = this.headOffset;
    while (copied < byteLen && idx < this.chunks.length) {
      const buf = this.chunks[idx];
      const toCopy = Math.min(byteLen - copied, buf.length - off);
      buf.copy(out, copied, off, off + toCopy);
      copied += toCopy;
      idx += 1;
      off = 0;
    }
    return out;
  }

  private peekUtf8(byteLen: number): string {
    if (byteLen <= 0) return '';
    return this.peekBuffer(byteLen).toString('utf8');
  }

  private discardBytes(byteLen: number): void {
    let remaining = byteLen;
    while (remaining > 0 && this.headIdx < this.chunks.length) {
      const head = this.chunks[this.headIdx];
      const avail = head.length - this.headOffset;
      if (remaining < avail) {
        this.headOffset += remaining;
        this.bufferedBytes -= remaining;
        remaining = 0;
      } else {
        this.bufferedBytes -= avail;
        remaining -= avail;
        this.headIdx += 1;
        this.headOffset = 0;
      }
    }
    this.compactChunksIfNeeded();
  }

  private consumeUtf8(byteLen: number): string {
    if (byteLen <= 0) return '';
    const head = this.chunks[this.headIdx];
    const headAvail = head.length - this.headOffset;
    if (byteLen <= headAvail) {
      const str = head.toString('utf8', this.headOffset, this.headOffset + byteLen);
      this.bufferedBytes -= byteLen;
      if (byteLen === headAvail) {
        this.headIdx += 1;
        this.headOffset = 0;
      } else {
        this.headOffset += byteLen;
      }
      this.compactChunksIfNeeded();
      return str;
    }

    const out = Buffer.allocUnsafe(byteLen);
    let copied = 0;
    while (copied < byteLen && this.headIdx < this.chunks.length) {
      const buf = this.chunks[this.headIdx];
      const avail = buf.length - this.headOffset;
      const toCopy = Math.min(byteLen - copied, avail);
      buf.copy(out, copied, this.headOffset, this.headOffset + toCopy);
      copied += toCopy;
      this.bufferedBytes -= toCopy;
      if (toCopy === avail) {
        this.headIdx += 1;
        this.headOffset = 0;
      } else {
        this.headOffset += toCopy;
      }
    }
    this.compactChunksIfNeeded();
    return out.toString('utf8');
  }

  private findHeaderSeparator(): { index: number; separatorLength: number } | null {
    // Bounded to maxHeaderBytes + 4 so header scanning is strictly O(1) even with multi-MB bodies.
    const scanLen = Math.min(this.bufferedBytes, this.maxHeaderBytes + 4);
    const slice = this.peekBuffer(scanLen);
    const crlf = slice.indexOf('\r\n\r\n');
    const lf = slice.indexOf('\n\n');
    if (crlf === -1 && lf === -1) return null;
    if (crlf !== -1 && (lf === -1 || crlf < lf)) {
      return { index: crlf, separatorLength: 4 };
    }
    return { index: lf, separatorLength: 2 };
  }

  private findNewlineIncremental(): number {
    while (this.ndjsonScanChunkIdx < this.chunks.length) {
      const buf = this.chunks[this.ndjsonScanChunkIdx];
      const startOff = this.ndjsonScanChunkOffset;
      const found = buf.indexOf(0x0a, startOff);
      if (found !== -1) {
        return this.ndjsonScannedBytes + (found - startOff);
      }
      this.ndjsonScannedBytes += buf.length - startOff;
      this.ndjsonScanChunkIdx += 1;
      this.ndjsonScanChunkOffset = 0;
    }
    return -1;
  }
}

export interface CouncilMcpServerOptions {
  name?: string;
  version?: string;
  tools?: McpToolHandler[];
  resources?: McpResourceHandler[];
  defaultFraming?: StdioFramingMode;
  maxFrameBytes?: number;
  maxHeaderBytes?: number;
  rateLimiter?: McpRateLimiter;
  defaultClientId?: string;
}

export interface McpRequestContext {
  clientId?: string;
}

export interface AttachStreamsOptions {
  framing?: StdioFramingMode;
  clientId?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidJsonRpcId(value: unknown): value is JsonRpcId {
  return typeof value === 'string' || typeof value === 'number' || value === null;
}

export class CouncilMcpServer {
  private readonly serverInfo: McpImplementationInfo;
  private readonly toolsByName = new Map<string, McpToolHandler>();
  private readonly resourcesByUri = new Map<string, McpResourceHandler>();
  private readonly defaultFraming?: StdioFramingMode;
  private readonly maxFrameBytes: number;
  private readonly maxHeaderBytes: number;
  private readonly rateLimiter?: McpRateLimiter;
  private readonly defaultClientId: string;
  private initialized = false;
  private clientInfo: McpImplementationInfo | null = null;

  constructor(options: CouncilMcpServerOptions = {}) {
    this.serverInfo = {
      name: options.name ?? 'council-mcp',
      version: options.version ?? '0.3.0',
    };
    this.defaultFraming = options.defaultFraming;
    this.maxFrameBytes = Math.max(256, Math.floor(options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));
    this.maxHeaderBytes = Math.max(256, Math.floor(options.maxHeaderBytes ?? DEFAULT_MAX_HEADER_BYTES));
    this.rateLimiter = options.rateLimiter;
    this.defaultClientId = options.defaultClientId?.trim() || 'stdio';
    for (const tool of options.tools ?? []) {
      this.toolsByName.set(tool.definition.name, tool);
    }
    for (const resource of options.resources ?? []) {
      this.resourcesByUri.set(resource.definition.uri, resource);
    }
  }

  public getMaxFrameBytes(): number {
    return this.maxFrameBytes;
  }

  public getRateLimiter(): McpRateLimiter | undefined {
    return this.rateLimiter;
  }

  public isInitialized(): boolean {
    return this.initialized;
  }

  public getClientInfo(): McpImplementationInfo | null {
    return this.clientInfo;
  }

  public listTools(): McpToolDefinition[] {
    return Array.from(this.toolsByName.values()).map((handler) => handler.definition);
  }

  public listResources(): McpResourceDefinition[] {
    return Array.from(this.resourcesByUri.values()).map((handler) => handler.definition);
  }

  public async handleRawMessage(
    raw: string,
    context: McpRequestContext = {},
  ): Promise<JsonRpcResponse | null> {
    const byteLength = Buffer.byteLength(raw, 'utf8');
    if (byteLength > this.maxFrameBytes) {
      const err = new McpFrameTooLargeError(this.maxFrameBytes, byteLength);
      return createErrorResponse(null, err.code, err.message, err.data);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return createErrorResponse(null, JsonRpcErrorCode.PARSE_ERROR, 'Parse error', detail);
    }
    return this.handleParsedMessage(parsed, context);
  }

  public async handleParsedMessage(
    parsed: unknown,
    context: McpRequestContext = {},
  ): Promise<JsonRpcResponse | null> {
    if (!isPlainObject(parsed)) {
      return createErrorResponse(
        null,
        JsonRpcErrorCode.INVALID_REQUEST,
        'Invalid Request: payload must be a JSON object',
      );
    }

    const hasId = Object.prototype.hasOwnProperty.call(parsed, 'id');
    const rawId = parsed.id;
    const responseId: JsonRpcId = hasId && isValidJsonRpcId(rawId) ? rawId : null;

    if (parsed.jsonrpc !== JSONRPC_VERSION) {
      return createErrorResponse(
        responseId,
        JsonRpcErrorCode.INVALID_REQUEST,
        'Invalid Request: jsonrpc must be "2.0"',
      );
    }

    if (typeof parsed.method !== 'string' || parsed.method.trim().length === 0) {
      return createErrorResponse(
        responseId,
        JsonRpcErrorCode.INVALID_REQUEST,
        'Invalid Request: method must be a non-empty string',
      );
    }

    if (hasId && !isValidJsonRpcId(rawId)) {
      return createErrorResponse(
        null,
        JsonRpcErrorCode.INVALID_REQUEST,
        'Invalid Request: id must be a string, number, or null',
      );
    }

    if (parsed.params !== undefined && !isPlainObject(parsed.params)) {
      return createErrorResponse(
        responseId,
        JsonRpcErrorCode.INVALID_PARAMS,
        'Invalid params: params must be an object',
      );
    }

    const method = parsed.method;
    const params = (parsed.params as Record<string, unknown> | undefined) ?? {};

    if (!hasId) {
      this.handleNotification(method, params);
      return null;
    }

    try {
      const result = await this.dispatchRequest(method, params, context);
      return createSuccessResponse(responseId, result);
    } catch (err) {
      if (err instanceof McpRpcError) {
        return createErrorResponse(responseId, err.code, err.message, err.data);
      }
      const message = err instanceof Error ? err.message : String(err);
      return createErrorResponse(responseId, JsonRpcErrorCode.INTERNAL_ERROR, message);
    }
  }

  public attachStreams(
    input: Readable,
    output: Writable,
    options: AttachStreamsOptions = {},
  ): () => void {
    const decoder = new StdioFrameDecoder({
      maxFrameBytes: this.maxFrameBytes,
      maxHeaderBytes: this.maxHeaderBytes,
    });
    const clientId = options.clientId ?? this.defaultClientId;
    let chain = Promise.resolve();
    let lastFraming: StdioFramingMode = options.framing ?? this.defaultFraming ?? 'content-length';

    const writeErrorResponse = (err: McpRpcError, framing: StdioFramingMode) => {
      chain = chain
        .then(() => {
          if (output.destroyed) return;
          output.write(
            formatStdioMessage(createErrorResponse(null, err.code, err.message, err.data), framing),
          );
        })
        .catch(() => undefined);
    };

    const enqueueFrame = (frame: DecodedStdioFrame) => {
      lastFraming = options.framing ?? this.defaultFraming ?? frame.mode;
      chain = chain
        .then(async () => {
          const response = await this.handleRawMessage(frame.raw, { clientId });
          if (!response || output.destroyed) return;
          const framing = options.framing ?? this.defaultFraming ?? frame.mode;
          output.write(formatStdioMessage(response, framing));
        })
        .catch(() => undefined);
    };

    const onData = (chunk: Buffer | string) => {
      try {
        const frames = decoder.push(chunk);
        for (const frame of frames) {
          enqueueFrame(frame);
        }
      } catch (err) {
        const rpcErr =
          err instanceof McpRpcError
            ? err
            : new McpRpcError(
                JsonRpcErrorCode.INVALID_REQUEST,
                err instanceof Error ? err.message : String(err),
              );
        writeErrorResponse(rpcErr, options.framing ?? this.defaultFraming ?? lastFraming);
      }
    };

    const onEnd = () => {
      try {
        const remaining = decoder.flushRemaining();
        for (const frame of remaining) {
          enqueueFrame(frame);
        }
      } catch (err) {
        const rpcErr =
          err instanceof McpRpcError
            ? err
            : new McpRpcError(
                JsonRpcErrorCode.INVALID_REQUEST,
                err instanceof Error ? err.message : String(err),
              );
        writeErrorResponse(rpcErr, options.framing ?? this.defaultFraming ?? lastFraming);
      }
    };

    input.on('data', onData);
    input.on('end', onEnd);

    return () => {
      input.off('data', onData);
      input.off('end', onEnd);
    };
  }

  private handleNotification(method: string, _params: Record<string, unknown>): void {
    if (method === 'notifications/initialized') {
      this.initialized = true;
    }
  }

  private async dispatchRequest(
    method: string,
    params: Record<string, unknown>,
    context: McpRequestContext = {},
  ): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return this.handleInitialize(params as McpInitializeParams);
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: this.listTools() };
      case 'tools/call':
        return this.handleToolsCall(params, context);
      case 'resources/list':
        return { resources: this.listResources() };
      case 'resources/read':
        return this.handleResourcesRead(params);
      default:
        throw new McpRpcError(
          JsonRpcErrorCode.METHOD_NOT_FOUND,
          `Method not found: ${method}`,
        );
    }
  }

  private handleInitialize(params: McpInitializeParams): McpInitializeResult {
    const requestedVersion =
      typeof params.protocolVersion === 'string' ? params.protocolVersion : MCP_PROTOCOL_VERSION;
    const protocolVersion = (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(
      requestedVersion,
    )
      ? requestedVersion
      : MCP_PROTOCOL_VERSION;

    if (params.clientInfo && isPlainObject(params.clientInfo)) {
      const name = typeof params.clientInfo.name === 'string' ? params.clientInfo.name : 'unknown';
      const version =
        typeof params.clientInfo.version === 'string' ? params.clientInfo.version : '0.0.0';
      this.clientInfo = { name, version };
    }

    return {
      protocolVersion,
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      },
      serverInfo: this.serverInfo,
    };
  }

  private async handleToolsCall(
    params: Record<string, unknown>,
    context: McpRequestContext = {},
  ): Promise<McpToolCallResult> {
    const name = params.name;
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new McpRpcError(
        JsonRpcErrorCode.INVALID_PARAMS,
        'Invalid params: tools/call requires a non-empty string "name"',
      );
    }

    const handler = this.toolsByName.get(name);
    if (!handler) {
      throw new McpRpcError(
        JsonRpcErrorCode.INVALID_PARAMS,
        `Unknown tool: ${name}`,
      );
    }

    const rawArgs = params.arguments;
    if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
      throw new McpRpcError(
        JsonRpcErrorCode.INVALID_PARAMS,
        'Invalid params: tools/call "arguments" must be an object',
      );
    }

    const clientId = context.clientId ?? this.defaultClientId;
    let lease: { release: () => void } | null = null;
    if (this.rateLimiter) {
      try {
        lease = this.rateLimiter.acquire(clientId, name);
      } catch (err) {
        if (err instanceof McpRateLimitError) {
          throw new McpRpcError(JsonRpcErrorCode.RATE_LIMITED, err.message, {
            code: err.code,
            retryAfterMs: err.retryAfterMs,
            scope: err.scope,
          });
        }
        throw err;
      }
    }

    const args = (rawArgs as Record<string, unknown> | undefined) ?? {};
    try {
      return await handler.execute(args);
    } catch (err) {
      if (err instanceof McpRpcError) {
        throw err;
      }
      if (err instanceof PiiBlockedError) {
        const payload: Record<string, unknown> = {
          error: err.message,
          code: err.code,
          statusCode: err.statusCode,
          fixHint: err.fixHint,
          findingCount: err.findingCount,
          categories: err.categories,
          previewRedacted: err.previewRedacted,
        };
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [{ type: 'text', text: message }],
      };
    } finally {
      lease?.release();
    }
  }

  private async handleResourcesRead(
    params: Record<string, unknown>,
  ): Promise<McpResourceReadResult> {
    const uri = params.uri;
    if (typeof uri !== 'string' || uri.trim().length === 0) {
      throw new McpRpcError(
        JsonRpcErrorCode.INVALID_PARAMS,
        'Invalid params: resources/read requires a non-empty string "uri"',
      );
    }

    const handler = this.resourcesByUri.get(uri);
    if (!handler) {
      throw new McpRpcError(
        JsonRpcErrorCode.INVALID_PARAMS,
        `Unknown resource URI: ${uri}`,
      );
    }

    const lease = this.rateLimiter
      ? this.rateLimiter.acquire(this.defaultClientId, 'resources/read')
      : null;
    try {
      return await handler.read();
    } finally {
      lease?.release();
    }
  }
}
