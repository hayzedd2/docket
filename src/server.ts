import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Db } from './db/connection.js';
import { DEFAULT_TIME_ZONE, currentContext, systemClock, type Clock } from './domain/clock.js';
import { fail } from './result.js';
import type { ToolDef } from './tools/define.js';
import { tools as allTools } from './tools/index.js';

export const SERVER_INFO = { name: 'docket', version: '0.1.0' };

/** JSON Schema for tools/list, generated from the same Zod schema used for validation. */
function inputJsonSchema(schema: z.ZodType): Tool['inputSchema'] {
  return z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }) as Tool['inputSchema'];
}

function describeTool(tool: ToolDef): Tool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: inputJsonSchema(tool.inputSchema),
    annotations: {
      readOnlyHint: tool.readOnly,
      destructiveHint: false,
      idempotentHint: tool.readOnly,
      openWorldHint: false,
    },
  };
}

/**
 * Builds the MCP server with all Docket tools bound to `db` and `clock`.
 *
 * This uses the SDK's low-level Server so that tool input validation happens in
 * one place (our defineTool wrapper). That way invalid arguments, unknown tools
 * and domain errors all come back as the same compact JSON error envelope
 * instead of an SDK-generated protocol error string.
 */
export function createServer(
  db: Db,
  clock: Clock = systemClock,
  timeZone: string = DEFAULT_TIME_ZONE,
  tools: ToolDef[] = allTools,
): Server {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const server = new Server(SERVER_INFO, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map(describeTool),
  }));

  server.setRequestHandler(CallToolRequestSchema, (request) => {
    const tool = byName.get(request.params.name);
    if (!tool) {
      const available = tools.map((candidate) => candidate.name).join(', ');
      return fail(
        'unknown_tool',
        `Unknown tool "${request.params.name}". Available tools: ${available}.`,
        { available: tools.map((candidate) => candidate.name) },
      ) as CallToolResult;
    }
    return tool.execute(db, request.params.arguments ?? {}, currentContext(clock, timeZone)) as CallToolResult;
  });

  return server;
}
