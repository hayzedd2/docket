#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { defaultDbPath, openDatabase } from './db/connection.js';
import { resolveTimeZone, systemClock } from './domain/clock.js';
import { createServer } from './server.js';

async function main(): Promise<void> {
  let timeZone: string;
  try {
    timeZone = resolveTimeZone(process.env.DOCKET_TZ);
  } catch (error) {
    console.error(`[docket] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }

  const dbPath = defaultDbPath();
  const db = openDatabase(dbPath);
  const server = createServer(db, systemClock, timeZone);

  const shutdown = (): void => {
    try {
      db.close();
    } catch {
      // already closed
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await server.connect(new StdioServerTransport());
  // stdout is reserved for the MCP protocol; logs go to stderr only.
  console.error(`[docket] MCP server ready on stdio (db: ${dbPath}, timezone: ${timeZone})`);
}

main().catch((error: unknown) => {
  console.error('[docket] fatal:', error);
  process.exit(1);
});
