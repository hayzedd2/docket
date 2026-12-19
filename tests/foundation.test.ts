import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/connection.js';
import { migrate, SCHEMA_VERSION } from '../src/db/schema.js';
import {
  addDays,
  daysBetween,
  isValidIsoDate,
  normalizeTimestamp,
  parseIsoDate,
  toIsoDate,
} from '../src/domain/dates.js';
import { ctxAt, memoryDb, TEST_TODAY } from './helpers.js';

describe('dates', () => {
  it('parses strict calendar dates', () => {
    expect(toIsoDate(parseIsoDate('2026-03-10')!)).toBe('2026-03-10');
    expect(isValidIsoDate('2026-03-10')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
  });

  it('rejects impossible or malformed dates', () => {
    for (const bad of ['2026-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-3-10', '10/03/2026', '2026-03-10T00:00:00Z', '']) {
      expect(isValidIsoDate(bad), bad).toBe(false);
    }
  });

  it('counts whole calendar days in both directions', () => {
    expect(daysBetween('2026-03-10', '2026-03-24')).toBe(14);
    expect(daysBetween('2026-03-10', '2026-03-10')).toBe(0);
    expect(daysBetween('2026-03-10', '2026-03-01')).toBe(-9);
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2); // leap year
  });

  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-03-10', 14)).toBe('2026-03-24');
    expect(addDays('2026-12-25', 10)).toBe('2027-01-04');
    expect(addDays('2026-03-10', -10)).toBe('2026-02-28');
  });

  it('normalizes ISO timestamps to UTC and rejects bad ones', () => {
    expect(normalizeTimestamp('2026-03-10T10:00:00+02:00')).toBe('2026-03-10T08:00:00.000Z');
    expect(normalizeTimestamp('2026-03-10T08:00:00Z')).toBe('2026-03-10T08:00:00.000Z');
    expect(normalizeTimestamp('2026-03-10')).toBeNull();
    expect(normalizeTimestamp('2026-03-10T25:00:00Z')).toBeNull();
    expect(normalizeTimestamp('not a timestamp')).toBeNull();
  });
});

describe('clock context', () => {
  it('derives today from the UTC instant', () => {
    expect(ctxAt('2026-03-10').today).toBe(TEST_TODAY);
    expect(ctxAt('2026-03-10T23:30:00-02:00').today).toBe('2026-03-11');
  });
});

describe('database foundation', () => {
  it('creates every table and a single all-null profile row', () => {
    const db = memoryDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toEqual(['documents', 'events', 'opportunities', 'profile', 'referees', 'submissions']);

    const profile = db.prepare('SELECT * FROM profile').all() as Array<Record<string, unknown>>;
    expect(profile).toHaveLength(1);
    expect(profile[0]).toMatchObject({
      id: 1,
      gpa: null,
      gpa_scale: null,
      graduation_date: null,
      work_experience_months: null,
      english_test: null,
      english_score: null,
      english_test_date: null,
    });
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    db.close();
  });

  it('is idempotent when opened twice on the same file and enforces foreign keys', () => {
    const db = memoryDb();
    migrate(db); // second run is a no-op
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(() =>
      db
        .prepare("INSERT INTO documents (opportunity_id, name, status) VALUES (999, 'CV', 'needed')")
        .run(),
    ).toThrow(/FOREIGN KEY/);
    db.close();
  });

  it('rejects invalid enum values at the database level', () => {
    const db = memoryDb();
    expect(() =>
      db
        .prepare(
          "INSERT INTO opportunities (title, type, source_url, fetched_at, created_at, updated_at) VALUES ('X', 'internship', 'https://example.com', 'now', 'now', 'now')",
        )
        .run(),
    ).toThrow(/CHECK/);
    db.close();
  });

  it('opens an on-disk file in a missing directory', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'docket-test-'));
    const file = join(dir, 'nested', 'docket.db');
    const db = openDatabase(file);
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
