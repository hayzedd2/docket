import type { z } from 'zod';
import type { Db } from '../db/connection.js';
import type { ToolContext } from '../domain/clock.js';
import { DocketError, fail, type ToolResult } from '../result.js';

/** A registered MCP tool. `execute` is what the server calls (and what tests call directly). */
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  readOnly: boolean;
  execute(db: Db, rawArgs: unknown, ctx: ToolContext): ToolResult;
}

export interface DefineToolOptions<S extends z.ZodType> {
  name: string;
  description: string;
  inputSchema: S;
  readOnly: boolean;
  handler: (db: Db, args: z.infer<S>, ctx: ToolContext) => ToolResult;
}

/**
 * Wraps a handler with input validation and expected-error handling so every
 * tool returns the same compact JSON envelope, including for invalid input.
 */
export function defineTool<S extends z.ZodType>(opts: DefineToolOptions<S>): ToolDef {
  return {
    name: opts.name,
    description: opts.description,
    inputSchema: opts.inputSchema,
    readOnly: opts.readOnly,
    execute(db, rawArgs, ctx) {
      const parsed = opts.inputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        }));
        const detail = issues.map((issue) => `${issue.path || 'input'}: ${issue.message}`).join('; ');
        return fail('invalid_input', `Invalid input: ${detail}`, { issues });
      }
      try {
        return opts.handler(db, parsed.data, ctx);
      } catch (error) {
        if (error instanceof DocketError) {
          return fail(error.code, error.message, error.details);
        }
        throw error;
      }
    },
  };
}
