import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  installAirGapGuard,
  isAirGapEnabled,
  parseAirGapConfig,
} from '../airGapGuard';
import { setLibraryDbPathForTests } from '../libraryDb';
import { getLlmProviderStatuses } from '../llmProviderClient';
import { applyPersistedPrivacyOnStartup } from '../privacySettings';
import { setWorkspacesRootForTests } from '../workspaceStore';
import { CouncilMcpServer, type StdioFramingMode } from './protocol';
import { McpRateLimiter } from './rateLimit';
import { createCouncilMcpResources } from './resources';
import {
  createCouncilMcpTools,
  createLiveStructuredModelCaller,
  type CouncilMcpToolContext,
} from './tools';

export interface McpCliConfig {
  airGap: boolean;
  allowResearch: boolean;
  maxBudgetUsd?: number;
  maxRpm?: number;
  maxConcurrency?: number;
  maxFrameBytes?: number;
  workspacePath?: string;
  framing?: StdioFramingMode;
}

function parsePositiveNumber(raw: string): number | undefined {
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

export function parseMcpCliArgs(argv: string[]): McpCliConfig {
  let airGap = false;
  let allowResearch = false;
  let maxBudgetUsd: number | undefined;
  let maxRpm: number | undefined;
  let maxConcurrency: number | undefined;
  let maxFrameBytes: number | undefined;
  let workspacePath: string | undefined;
  let framing: StdioFramingMode | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--air-gap' || arg === '--airgap') {
      airGap = true;
      continue;
    }
    if (arg === '--allow-research' || arg === '--allow-write') {
      allowResearch = true;
      continue;
    }
    if (arg === '--max-budget-usd' && i + 1 < argv.length) {
      maxBudgetUsd = parsePositiveNumber(argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith('--max-budget-usd=')) {
      maxBudgetUsd = parsePositiveNumber(arg.slice('--max-budget-usd='.length).trim());
      continue;
    }
    if (arg === '--max-rpm' && i + 1 < argv.length) {
      maxRpm = parsePositiveNumber(argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith('--max-rpm=')) {
      maxRpm = parsePositiveNumber(arg.slice('--max-rpm='.length).trim());
      continue;
    }
    if (arg === '--max-concurrency' && i + 1 < argv.length) {
      maxConcurrency = parsePositiveNumber(argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith('--max-concurrency=')) {
      maxConcurrency = parsePositiveNumber(arg.slice('--max-concurrency='.length).trim());
      continue;
    }
    if (arg === '--max-frame-bytes' && i + 1 < argv.length) {
      maxFrameBytes = parsePositiveNumber(argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith('--max-frame-bytes=')) {
      maxFrameBytes = parsePositiveNumber(arg.slice('--max-frame-bytes='.length).trim());
      continue;
    }
    if (arg === '--workspace' && i + 1 < argv.length) {
      workspacePath = path.resolve(argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith('--workspace=')) {
      const raw = arg.slice('--workspace='.length).trim();
      if (raw.length > 0) {
        workspacePath = path.resolve(raw);
      }
      continue;
    }
    if (arg === '--framing' && i + 1 < argv.length) {
      const mode = argv[i + 1];
      if (mode === 'content-length' || mode === 'ndjson') {
        framing = mode;
      }
      i += 1;
      continue;
    }
    if (arg.startsWith('--framing=')) {
      const mode = arg.slice('--framing='.length).trim();
      if (mode === 'content-length' || mode === 'ndjson') {
        framing = mode;
      }
    }
  }

  return {
    airGap,
    allowResearch,
    maxBudgetUsd,
    maxRpm,
    maxConcurrency,
    maxFrameBytes,
    workspacePath,
    framing,
  };
}

export interface StartStdioServerOptions {
  input?: Readable;
  output?: Writable;
  toolContext?: CouncilMcpToolContext;
}

export interface StartedMcpStdioServer {
  server: CouncilMcpServer;
  detach: () => void;
  config: McpCliConfig;
}

export function startCouncilMcpStdioServer(
  argv: string[] = process.argv.slice(2),
  options: StartStdioServerOptions = {},
): StartedMcpStdioServer {
  const config = parseMcpCliArgs(argv);

  if (config.workspacePath) {
    setWorkspacesRootForTests(config.workspacePath);
    setLibraryDbPathForTests(path.join(config.workspacePath, 'library.db'));
  }

  const airGapConfig = parseAirGapConfig(argv, process.env);
  installAirGapGuard({
    enabled: airGapConfig.enabled || config.airGap,
    argv,
    env: process.env,
  });
  // Load persisted privacy.airGapEnabled & allowedLocalEndpoints before any tool runs.
  // CLI --air-gap / COUNCIL_AIR_GAP=1 always win over a persisted false value.
  applyPersistedPrivacyOnStartup({
    ...airGapConfig,
    enabled: airGapConfig.enabled || config.airGap,
  });

  const hasConfiguredLlm = (() => {
    try {
      return getLlmProviderStatuses().some((p) => p.configured);
    } catch {
      return false;
    }
  })();

  const resolvedToolContext: CouncilMcpToolContext = {
    ...(options.toolContext ?? {}),
    ...(options.toolContext?.allowResearch === undefined && config.allowResearch
      ? { allowResearch: true }
      : {}),
    ...(options.toolContext?.maxBudgetUsd === undefined && config.maxBudgetUsd !== undefined
      ? { maxBudgetUsd: config.maxBudgetUsd }
      : {}),
    ...(!options.toolContext?.callModel && !isAirGapEnabled() && hasConfiguredLlm
      ? { callModel: createLiveStructuredModelCaller({ defaultModel: options.toolContext?.defaultModel }) }
      : {}),
  };

  const rateLimiter = new McpRateLimiter({
    ...(config.maxRpm !== undefined ? { maxRpm: config.maxRpm } : {}),
    ...(config.maxConcurrency !== undefined ? { maxConcurrency: config.maxConcurrency } : {}),
  });

  const server = new CouncilMcpServer({
    name: 'council-mcp',
    version: '0.3.0',
    tools: createCouncilMcpTools(resolvedToolContext),
    resources: createCouncilMcpResources(),
    defaultFraming: config.framing,
    maxFrameBytes: config.maxFrameBytes,
    rateLimiter,
    defaultClientId: 'stdio',
  });

  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const detach = server.attachStreams(input, output, { framing: config.framing });

  return { server, detach, config };
}

function isDirectCliInvocation(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectCliInvocation()) {
  startCouncilMcpStdioServer(process.argv.slice(2));
}
