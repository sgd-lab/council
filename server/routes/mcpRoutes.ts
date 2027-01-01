import crypto from 'node:crypto';
import express from 'express';
import { isAirGapEnabled } from '../airGapGuard';
import { getAppSetting } from '../chatsDb';
import { getLlmProviderStatuses } from '../llmProviderClient';
import {
  CouncilMcpServer,
  createErrorResponse,
  DEFAULT_MAX_FRAME_BYTES,
  JsonRpcErrorCode,
  McpRateLimiter,
  createCouncilMcpResources,
  createCouncilMcpTools,
  createLiveStructuredModelCaller,
  MCP_SETTING_KEYS,
  resolveMcpAllowResearch,
  resolveMcpMaxBudgetUsd,
  resolveMcpRateLimitConfigFromEnv,
  type CouncilMcpToolContext,
  type McpRateLimiterOptions,
} from '../mcp';

export interface McpRouterOptions {
  apiToken?: string;
  mcpToken?: string;
  httpEnabled?: boolean;
  maxFrameBytes?: number;
  rateLimiterOptions?: McpRateLimiterOptions;
  toolContext?: CouncilMcpToolContext;
  endpointUrl?: string;
}

function parseBoolEnv(raw: string | undefined): boolean | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === '1' || norm === 'true' || norm === 'yes') return true;
  if (norm === '0' || norm === 'false' || norm === 'no') return false;
  return null;
}

export function resolveMcpHttpEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  const envFlag =
    parseBoolEnv(process.env.COUNCIL_MCP_HTTP) ??
    parseBoolEnv(process.env.COUNCIL_MCP_HTTP_ENABLED);
  if (envFlag !== null) return envFlag;
  try {
    return getAppSetting<boolean>(MCP_SETTING_KEYS.httpEnabled) === true;
  } catch {
    return false;
  }
}

function resolveExpectedMcpToken(options: McpRouterOptions): string {
  return (
    options.mcpToken?.trim() ||
    process.env.COUNCIL_MCP_TOKEN?.trim() ||
    options.apiToken?.trim() ||
    process.env.COUNCIL_API_TOKEN?.trim() ||
    ''
  );
}

/**
 * Constant-time token comparison using SHA-256 digests so even length
 * mismatches cannot leak prefix/length timing signals.
 */
export function timingSafeBearerMatch(supplied: string, expected: string): boolean {
  if (!supplied || !expected) return false;
  const a = crypto.createHash('sha256').update(supplied, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function extractBearerToken(headerValue: string | undefined): string {
  if (!headerValue) return '';
  const match = headerValue.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? '';
}

function resolveClientId(req: express.Request, verifiedToken?: string): string {
  // Never trust client-spoofable headers (e.g., X-MCP-Client-Id) for rate-limit keys.
  const peer = String(req.socket?.remoteAddress || req.ip || 'http-client').slice(0, 48);
  if (verifiedToken) {
    const tokenTag = crypto.createHash('sha256').update(verifiedToken, 'utf8').digest('hex').slice(0, 12);
    return `${peer}:${tokenTag}`;
  }
  return peer;
}

export function buildMcpClientConfigSnippets(params: {
  workspacePath?: string;
  endpointUrl?: string;
  includeHostCwd?: boolean;
  airGapActive?: boolean;
}) {
  const baseUrl = params.endpointUrl || 'http://127.0.0.1:3000/api/mcp';
  const stdioArgs = ['--import', 'tsx', 'server/mcp/stdioServer.ts'];
  if (params.workspacePath) {
    stdioArgs.push('--workspace', params.workspacePath);
  }
  const airGapActive = params.airGapActive ?? isAirGapEnabled();
  const stdioEnvField = airGapActive ? { env: { COUNCIL_AIR_GAP: '1' } } : {};

  return {
    claudeDesktop: JSON.stringify(
      {
        mcpServers: {
          council: {
            command: 'node',
            args: stdioArgs,
            ...stdioEnvField,
          },
        },
      },
      null,
      2,
    ),
    cursor: JSON.stringify(
      {
        mcpServers: {
          council: {
            command: 'node',
            args: stdioArgs,
            ...stdioEnvField,
          },
          'council-http': {
            url: baseUrl,
            headers: {
              Authorization: 'Bearer ${env:COUNCIL_MCP_TOKEN}',
            },
          },
        },
      },
      null,
      2,
    ),
    antigravity: JSON.stringify(
      {
        mcpServers: {
          council: {
            command: 'node',
            args: stdioArgs,
            ...(params.includeHostCwd === false ? {} : { cwd: process.cwd() }),
            ...stdioEnvField,
          },
        },
      },
      null,
      2,
    ),
  };
}

export function createMcpRouter(options: McpRouterOptions = {}): express.Router {
  const router = express.Router();
  const maxFrameBytes = Math.max(
    256,
    Math.floor(options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES),
  );
  const rateLimiter = new McpRateLimiter(options.rateLimiterOptions);

  const buildServer = () => {
    const hasConfiguredLlm = (() => {
      try {
        return getLlmProviderStatuses().some((p) => p.configured);
      } catch {
        return false;
      }
    })();

    const toolContext: CouncilMcpToolContext = {
      ...(options.toolContext ?? {}),
      ...(!options.toolContext?.callModel && !isAirGapEnabled() && hasConfiguredLlm
        ? { callModel: createLiveStructuredModelCaller({ defaultModel: options.toolContext?.defaultModel }) }
        : {}),
    };

    return new CouncilMcpServer({
      name: 'council-mcp-http',
      version: '0.3.0',
      tools: createCouncilMcpTools(toolContext),
      resources: createCouncilMcpResources(),
      maxFrameBytes,
      rateLimiter,
      defaultClientId: 'http',
    });
  };

  router.get('/api/mcp/status', (req, res) => {
    const httpEnabled = resolveMcpHttpEnabled(options.httpEnabled);
    const expectedToken = resolveExpectedMcpToken(options);
    const tokenConfigured = Boolean(expectedToken);
    const suppliedToken = extractBearerToken(req.headers.authorization);
    const isAuthed = !tokenConfigured || timingSafeBearerMatch(suppliedToken, expectedToken);
    if (!isAuthed) {
      res.json({
        httpEnabled,
        tokenConfigured,
        tokenEnvVars: ['COUNCIL_MCP_TOKEN', 'COUNCIL_API_TOKEN'],
        allowResearch: false,
        maxBudgetUsd: 0,
        maxRpm: 0,
        maxConcurrency: 0,
        maxFrameBytes: 0,
        airGapActive: false,
        endpointPath: '/api/mcp',
        stdioCommand: 'npm run mcp',
        tools: [],
        resources: [],
        clientConfigs: {
          claudeDesktop: '',
          cursor: '',
          antigravity: '',
        },
      });
      return;
    }

    const allowResearch = resolveMcpAllowResearch(options.toolContext);
    const maxBudgetUsd = resolveMcpMaxBudgetUsd(options.toolContext);
    const rlDefaults = resolveMcpRateLimitConfigFromEnv();
    const previewServer = buildServer();
    const tools = previewServer.listTools().map((t) => ({
      name: t.name,
      description: t.description,
      requiredParams: t.inputSchema.required ?? [],
      isWrite: t.name === 'council_run_research',
    }));
    const resources = previewServer.listResources();

    res.json({
      httpEnabled,
      tokenConfigured,
      tokenEnvVars: ['COUNCIL_MCP_TOKEN', 'COUNCIL_API_TOKEN'],
      allowResearch,
      maxBudgetUsd,
      maxRpm: options.rateLimiterOptions?.maxRpm ?? rlDefaults.maxRpm,
      maxConcurrency: options.rateLimiterOptions?.maxConcurrency ?? rlDefaults.maxConcurrency,
      maxFrameBytes,
      airGapActive: isAirGapEnabled(),
      endpointPath: '/api/mcp',
      stdioCommand: 'npm run mcp',
      rateLimiterStats: rateLimiter.getStats(),
      tools,
      resources,
      clientConfigs: buildMcpClientConfigSnippets({
        endpointUrl: options.endpointUrl,
        includeHostCwd: true,
        airGapActive: isAirGapEnabled(),
      }),
    });
  });

  router.get('/api/mcp', (_req, res) => {
    res.setHeader('Allow', 'POST');
    res.status(405).json(
      createErrorResponse(
        null,
        JsonRpcErrorCode.INVALID_REQUEST,
        'Method Not Allowed: Council HTTP MCP accepts JSON-RPC 2.0 POST requests.',
      ),
    );
  });

  router.post('/api/mcp', async (req, res) => {
    if (!resolveMcpHttpEnabled(options.httpEnabled)) {
      res.status(403).json(
        createErrorResponse(
          null,
          JsonRpcErrorCode.FORBIDDEN,
          'HTTP MCP endpoint is disabled. Set COUNCIL_MCP_HTTP=1 or app_settings mcp.httpEnabled=true.',
          { code: 'ERR_MCP_HTTP_DISABLED' },
        ),
      );
      return;
    }

    const expectedToken = resolveExpectedMcpToken(options);
    if (!expectedToken) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="council-mcp"');
      res.status(401).json(
        createErrorResponse(
          null,
          JsonRpcErrorCode.FORBIDDEN,
          'HTTP MCP endpoint refuses unauthenticated access. Set COUNCIL_MCP_TOKEN or COUNCIL_API_TOKEN.',
          { code: 'ERR_MCP_TOKEN_MISSING' },
        ),
      );
      return;
    }

    const suppliedToken = extractBearerToken(req.headers.authorization);
    if (!timingSafeBearerMatch(suppliedToken, expectedToken)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="council-mcp"');
      res.status(401).json(
        createErrorResponse(
          null,
          JsonRpcErrorCode.FORBIDDEN,
          'Unauthorized: valid Bearer token required for /api/mcp.',
          { code: 'ERR_MCP_UNAUTHORIZED' },
        ),
      );
      return;
    }

    const contentLengthHeader = Number(req.headers['content-length']);
    if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxFrameBytes) {
      res.status(413).json(
        createErrorResponse(
          null,
          JsonRpcErrorCode.FRAME_TOO_LARGE,
          `MCP HTTP payload exceeds maximum allowed size (${contentLengthHeader} bytes > ${maxFrameBytes} bytes).`,
          { code: 'ERR_MCP_FRAME_TOO_LARGE', maxBytes: maxFrameBytes, actualBytes: contentLengthHeader },
        ),
      );
      return;
    }

    try {
      const clientId = resolveClientId(req, suppliedToken);
      const server = buildServer();

      let response;
      if (typeof req.body === 'string') {
        response = await server.handleRawMessage(req.body, { clientId });
      } else {
        const encodedBytes = Buffer.byteLength(JSON.stringify(req.body ?? {}), 'utf8');
        if (encodedBytes > maxFrameBytes) {
          res.status(413).json(
            createErrorResponse(
              null,
              JsonRpcErrorCode.FRAME_TOO_LARGE,
              `MCP HTTP payload exceeds maximum allowed size (${encodedBytes} bytes > ${maxFrameBytes} bytes).`,
              { code: 'ERR_MCP_FRAME_TOO_LARGE', maxBytes: maxFrameBytes, actualBytes: encodedBytes },
            ),
          );
          return;
        }
        response = await server.handleParsedMessage(req.body, { clientId });
      }

      if (response === null) {
        res.status(204).end();
        return;
      }

      if ('error' in response && response.error.code === JsonRpcErrorCode.RATE_LIMITED) {
        const retryAfterMs = (response.error.data as { retryAfterMs?: number } | undefined)?.retryAfterMs ?? 1_000;
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
        res.status(429).json(response);
        return;
      }

      if ('error' in response && response.error.code === JsonRpcErrorCode.FRAME_TOO_LARGE) {
        res.status(413).json(response);
        return;
      }

      res.status(200).json(response);
    } catch (err) {
      res.status(500).json(
        createErrorResponse(
          null,
          JsonRpcErrorCode.INTERNAL_ERROR,
          err instanceof Error ? err.message : 'Internal MCP error.',
          { code: 'ERR_MCP_INTERNAL' },
        ),
      );
    }
  });

  return router;
}
