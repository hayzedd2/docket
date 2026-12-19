import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { migrate } from './schema.js';

export type Db = Database.Database;

export const DEFAULT_DB_FILE = 'docket.db';

/** Database path from DOCKET_DB_PATH, or ./docket.db in the current directory. */
export function defaultDbPath(): string {
  const fromEnv = process.env.DOCKET_DB_PATH?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : DEFAULT_DB_FILE;
}

/** Opens (creating if needed) the SQLite database and brings its schema up to date. */
export function openDatabase(path: string): Db {
  if (path !== ':memory:') {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  const db = new Database(path);
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  if (path !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  migrate(db);
  return db;
}
