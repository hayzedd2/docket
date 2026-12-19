import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Db } from './db/connection.js';
import { currentContext, systemClock, type Clock } from './domain/clock.js';
import { tools as allTools } from './tools/index.js';
import type { ToolDef } from './tools/define.js';

export const SERVER_INFO = { name: 'docket', version: '0.1.0' };

/** Builds the MCP server with all Docket tools bound to `db` and `clock`. */
export function createServer(db: Db, clock: Clock = systemClock, tools: ToolDef[] = allTools): McpServer {
  const server = new McpServer(SERVER_INFO);
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: {
          readOnlyHint: tool.readOnly,
          destructiveHint: false,
          idempotentHint: tool.readOnly,
          openWorldHint: false,
        },
      },
      (args: unknown) => tool.execute(db, args, currentContext(clock)) as CallToolResult,
    );
  }
  return server;
}
