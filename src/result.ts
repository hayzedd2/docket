/** The MCP content block shape every tool returns: compact JSON with a leading one-line summary. */
export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export type ToolData = Record<string, unknown>;

/** Successful result: `{summary, ...data}` serialized as compact JSON. */
export function ok(summary: string, data: ToolData = {}): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ summary, ...data }) }],
  };
}

/** Domain failure: `{summary, error:{code, ...details}}` with isError set. */
export function fail(code: string, summary: string, details: ToolData = {}): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ summary, error: { code, ...details } }) }],
    isError: true,
  };
}

/** An expected, user-facing failure. Thrown from handlers, converted to `fail(...)` by defineTool. */
export class DocketError extends Error {
  readonly code: string;
  readonly details: ToolData;

  constructor(code: string, message: string, details: ToolData = {}) {
    super(message);
    this.name = 'DocketError';
    this.code = code;
    this.details = details;
  }
}
