import { CouncilMcpServer, type CouncilMcpServerOptions } from './protocol';
import { createCouncilMcpResources } from './resources';
import { createCouncilMcpTools, type CouncilMcpToolContext } from './tools';

export * from './protocol';
export * from './rateLimit';
export * from './tools';
export * from './resources';
export * from './stdioServer';

export function createCouncilMcpServer(
  options: Omit<CouncilMcpServerOptions, 'tools' | 'resources'> & {
    toolContext?: CouncilMcpToolContext;
  } = {},
): CouncilMcpServer {
  const { toolContext, ...serverOptions } = options;
  return new CouncilMcpServer({
    ...serverOptions,
    tools: createCouncilMcpTools(toolContext),
    resources: createCouncilMcpResources(),
  });
}
