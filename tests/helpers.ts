import { contextFor, type ToolContext } from '../src/domain/clock.js';
import { openDatabase, type Db } from '../src/db/connection.js';
import type { ToolResult } from '../src/result.js';
import type { ToolDef } from '../src/tools/define.js';

/** Fixed "now" used by tool tests unless a test passes its own context. 2026-03-10 is a Tuesday. */
export const TEST_NOW = '2026-03-10T12:00:00.000Z';
export const TEST_TODAY = '2026-03-10';

export function memoryDb(): Db {
  return openDatabase(':memory:');
}

/** Builds a ToolContext from a date (YYYY-MM-DD, read as 12:00 UTC) or a full ISO instant. */
export function ctxAt(iso: string, timeZone = 'UTC'): ToolContext {
  const instant = iso.length === 10 ? `${iso}T12:00:00.000Z` : iso;
  return contextFor(new Date(instant), timeZone);
}

export const TEST_CTX: ToolContext = ctxAt(TEST_NOW);

export interface ParsedCall<T = Record<string, any>> {
  result: ToolResult;
  body: T;
  isError: boolean;
}

/** Runs a tool exactly as the server would and parses its JSON envelope. */
export function callTool<T = Record<string, any>>(
  tool: ToolDef,
  db: Db,
  args: unknown = {},
  ctx: ToolContext = TEST_CTX,
): ParsedCall<T> {
  const result = tool.execute(db, args, ctx);
  const text = result.content[0]?.text ?? '';
  return { result, body: JSON.parse(text) as T, isError: result.isError === true };
}
