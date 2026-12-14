import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { installAirGapGuard } from '../airGapGuard';
import { setLibraryDbPathForTests } from '../libraryDb';
import { setWorkspacesRootForTests } from '../workspaceStore';
import { CouncilMcpServer, type StdioFramingMode } from './protocol';
import { createCouncilMcpResources } from './resources';
import { createCouncilMcpTools, type CouncilMcpToolContext } from './tools';

export interface McpCliConfig {
  airGap: boolean;
  workspacePath?: string;
  framing?: StdioFramingMode;
}

export function parseMcpCliArgs(argv: string[]): McpCliConfig {
  let airGap = false;
  let workspacePath: string | undefined;
  let framing: StdioFramingMode | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--air-gap') {
      airGap = true;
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

  if (config.airGap) {
    installAirGapGuard({ enabled: true, argv });
  }

  const server = new CouncilMcpServer({
    name: 'council-mcp',
    version: '0.3.0',
    tools: createCouncilMcpTools(options.toolContext),
    resources: createCouncilMcpResources(),
    defaultFraming: config.framing,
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
