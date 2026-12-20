import type { Readable, Writable } from 'node:stream';

export const JSONRPC_VERSION = '2.0' as const;
export const MCP_PROTOCOL_VERSION = '2024-11-05' as const;
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26'] as const;

export const JsonRpcErrorCode = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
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

export class StdioFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  public push(chunk: Buffer | string): DecodedStdioFrame[] {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    if (incoming.length === 0) return [];
    this.buffer = Buffer.concat([this.buffer, incoming]);
    const frames: DecodedStdioFrame[] = [];

    while (this.buffer.length > 0) {
      this.stripLeadingEmptyLines();
      if (this.buffer.length === 0) break;

      const preview = this.buffer.subarray(0, Math.min(this.buffer.length, 32)).toString('utf8');
      if (/^content-length\s*:/i.test(preview)) {
        const headerInfo = this.findHeaderSeparator();
        if (!headerInfo) break;

        const headerText = this.buffer.subarray(0, headerInfo.index).toString('utf8');
        const match = headerText.match(/content-length\s*:\s*(\d+)/i);
        if (!match) {
          this.buffer = this.buffer.subarray(headerInfo.index + headerInfo.separatorLength);
          frames.push({ raw: headerText, mode: 'content-length' });
          continue;
        }

        const contentLength = Number.parseInt(match[1], 10);
        const bodyStart = headerInfo.index + headerInfo.separatorLength;
        const bodyEnd = bodyStart + contentLength;
        if (this.buffer.length < bodyEnd) break;

        const raw = this.buffer.subarray(bodyStart, bodyEnd).toString('utf8');
        this.buffer = this.buffer.subarray(bodyEnd);
        frames.push({ raw, mode: 'content-length' });
        continue;
      }

      const newlineIdx = this.buffer.indexOf(0x0a);
      if (newlineIdx === -1) break;
      const line = this.buffer.subarray(0, newlineIdx).toString('utf8').replace(/\r$/, '');
      this.buffer = this.buffer.subarray(newlineIdx + 1);
      if (line.trim().length > 0) {
        frames.push({ raw: line, mode: 'ndjson' });
      }
    }

    return frames;
  }

  public flushRemaining(): DecodedStdioFrame[] {
    const remaining = this.buffer.toString('utf8').trim();
    this.buffer = Buffer.alloc(0);
    if (!remaining) return [];
    return [{ raw: remaining, mode: 'ndjson' }];
  }

  private stripLeadingEmptyLines(): void {
    let offset = 0;
    while (offset < this.buffer.length) {
      const byte = this.buffer[offset];
      if (byte === 0x0d || byte === 0x0a) {
        offset += 1;
      } else {
        break;
      }
    }
    if (offset > 0) {
      this.buffer = this.buffer.subarray(offset);
    }
  }

  private findHeaderSeparator(): { index: number; separatorLength: number } | null {
    const crlf = this.buffer.indexOf('\r\n\r\n');
    const lf = this.buffer.indexOf('\n\n');
    if (crlf === -1 && lf === -1) return null;
    if (crlf !== -1 && (lf === -1 || crlf < lf)) {
      return { index: crlf, separatorLength: 4 };
    }
    return { index: lf, separatorLength: 2 };
  }
}

export interface CouncilMcpServerOptions {
  name?: string;
  version?: string;
  tools?: McpToolHandler[];
  resources?: McpResourceHandler[];
  defaultFraming?: StdioFramingMode;
}

export interface AttachStreamsOptions {
  framing?: StdioFramingMode;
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
  private initialized = false;
  private clientInfo: McpImplementationInfo | null = null;

  constructor(options: CouncilMcpServerOptions = {}) {
    this.serverInfo = {
      name: options.name ?? 'council-mcp',
      version: options.version ?? '0.3.0',
    };
    this.defaultFraming = options.defaultFraming;
    for (const tool of options.tools ?? []) {
      this.toolsByName.set(tool.definition.name, tool);
    }
    for (const resource of options.resources ?? []) {
      this.resourcesByUri.set(resource.definition.uri, resource);
    }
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

  public async handleRawMessage(raw: string): Promise<JsonRpcResponse | null> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return createErrorResponse(null, JsonRpcErrorCode.PARSE_ERROR, 'Parse error', detail);
    }
    return this.handleParsedMessage(parsed);
  }

  public async handleParsedMessage(parsed: unknown): Promise<JsonRpcResponse | null> {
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
      const result = await this.dispatchRequest(method, params);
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
    const decoder = new StdioFrameDecoder();
    let chain = Promise.resolve();

    const enqueueFrame = (frame: DecodedStdioFrame) => {
      chain = chain
        .then(async () => {
          const response = await this.handleRawMessage(frame.raw);
          if (!response) return;
          const framing = options.framing ?? this.defaultFraming ?? frame.mode;
          output.write(formatStdioMessage(response, framing));
        })
        .catch(() => undefined);
    };

    const onData = (chunk: Buffer | string) => {
      const frames = decoder.push(chunk);
      for (const frame of frames) {
        enqueueFrame(frame);
      }
    };

    const onEnd = () => {
      const remaining = decoder.flushRemaining();
      for (const frame of remaining) {
        enqueueFrame(frame);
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

  private async dispatchRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return this.handleInitialize(params as McpInitializeParams);
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: this.listTools() };
      case 'tools/call':
        return this.handleToolsCall(params);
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

  private async handleToolsCall(params: Record<string, unknown>): Promise<McpToolCallResult> {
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

    const args = (rawArgs as Record<string, unknown> | undefined) ?? {};
    try {
      return await handler.execute(args);
    } catch (err) {
      if (err instanceof McpRpcError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [{ type: 'text', text: message }],
      };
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

    return handler.read();
  }
}
