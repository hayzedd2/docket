import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { seedDatabase } from '../src/db/seed.js';
import {
  DEFAULT_TIME_ZONE,
  contextFor,
  isValidTimeZone,
  normalizeTimeZone,
  resolveTimeZone,
  toIsoDateInTimeZone,
} from '../src/domain/clock.js';
import { nextDeadlinesTool } from '../src/tools/deadlines.js';
import { logEventTool } from '../src/tools/events.js';
import { addOpportunityTool } from '../src/tools/opportunities.js';
import { updateProfileTool } from '../src/tools/profile.js';
import { getStatusTool } from '../src/tools/status.js';
import { callTool, ctxAt, memoryDb, TEST_CTX } from './helpers.js';

/** 00:30 on 2026-03-11 in Africa/Lagos (UTC+1), still 2026-03-10 in UTC. */
const LAGOS_MIDNIGHT = '2026-03-10T23:30:00.000Z';

type Db = ReturnType<typeof memoryDb>;

function addOpportunity(db: Db, extra: Record<string, unknown> = {}): number {
  const res = callTool(addOpportunityTool, db, {
    title: 'Lakeside Programme',
    type: 'program',
    source_url: 'https://example.edu/programmes/lakeside',
    ...extra,
  });
  if (res.isError) throw new Error(`fixture failed: ${res.body.summary}`);
  return res.body.id as number;
}

describe('timezone resolution', () => {
  it('defaults to UTC when DOCKET_TZ is unset or blank', () => {
    expect(DEFAULT_TIME_ZONE).toBe('UTC');
    expect(resolveTimeZone(undefined)).toBe('UTC');
    expect(resolveTimeZone('')).toBe('UTC');
    expect(resolveTimeZone('   ')).toBe('UTC');
  });

  it('accepts IANA timezone names and canonicalizes them', () => {
    expect(resolveTimeZone('Africa/Lagos')).toBe('Africa/Lagos');
    expect(resolveTimeZone('  Africa/Lagos  ')).toBe('Africa/Lagos');
    expect(resolveTimeZone('utc')).toBe('UTC');
    expect(resolveTimeZone('Etc/UTC')).toBe('UTC');
    expect(normalizeTimeZone('africa/lagos')).toBe('Africa/Lagos');
    expect(normalizeTimeZone('America/New_York')).toBe('America/New_York');
  });

  it('rejects invalid timezone names with a clear message', () => {
    for (const bad of ['Mars/Olympus', 'Not/A_Zone', 'UTC+1', 'Africa/Lagos/Extra']) {
      expect(() => resolveTimeZone(bad), bad).toThrow(
        `Invalid DOCKET_TZ "${bad}": expected an IANA timezone such as Africa/Lagos or Europe/London.`,
      );
    }
    expect(isValidTimeZone('Africa/Lagos')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(() => normalizeTimeZone('')).toThrow(/must not be empty/);
  });
});

describe('calendar dates in a timezone', () => {
  it('uses the next day in Africa/Lagos after 23:00 UTC while keeping now in UTC', () => {
    const utc = contextFor(new Date(LAGOS_MIDNIGHT));
    expect(utc).toEqual({ now: LAGOS_MIDNIGHT, today: '2026-03-10', timeZone: 'UTC' });

    const lagos = contextFor(new Date(LAGOS_MIDNIGHT), 'Africa/Lagos');
    expect(lagos).toEqual({ now: LAGOS_MIDNIGHT, today: '2026-03-11', timeZone: 'Africa/Lagos' });
    expect(lagos.now).toBe(LAGOS_MIDNIGHT); // stored timestamps stay UTC ISO

    const justBefore = contextFor(new Date('2026-03-10T22:59:59.000Z'), 'Africa/Lagos');
    expect(justBefore.today).toBe('2026-03-10');
    expect(justBefore.now).toBe('2026-03-10T22:59:59.000Z');
  });

  it('handles positive and negative UTC offsets', () => {
    expect(toIsoDateInTimeZone(new Date('2026-03-10T15:30:00.000Z'), 'Asia/Tokyo')).toBe('2026-03-11');
    expect(toIsoDateInTimeZone(new Date('2026-03-11T02:00:00.000Z'), 'America/New_York')).toBe('2026-03-10');
    expect(toIsoDateInTimeZone(new Date('2026-03-10T23:30:00.000Z'))).toBe('2026-03-10');
  });

  it('rejects invalid timezones and instants when building a context', () => {
    expect(() => contextFor(new Date(LAGOS_MIDNIGHT), 'Mars/Olympus')).toThrow(
      'Invalid timezone "Mars/Olympus": expected an IANA timezone such as Africa/Lagos or Europe/London.',
    );
    expect(() => contextFor(new Date('not a date'))).toThrow('Invalid clock instant');
    expect(() => toIsoDateInTimeZone(new Date('not a date'), 'UTC')).toThrow('Invalid clock instant');
    expect(() => toIsoDateInTimeZone(new Date(LAGOS_MIDNIGHT), 'Mars/Olympus')).toThrow(/Invalid timezone/);
  });

  it('ctxAt passes the timezone through (and keeps UTC as the default)', () => {
    expect(ctxAt(LAGOS_MIDNIGHT, 'Africa/Lagos')).toEqual({
      now: LAGOS_MIDNIGHT,
      today: '2026-03-11',
      timeZone: 'Africa/Lagos',
    });
    expect(ctxAt(LAGOS_MIDNIGHT).today).toBe('2026-03-10');
  });
});

describe('tools use the context timezone for calendar-day math', () => {
  it('next_deadlines and get_status treat a deadline as today for a Lagos user after midnight', () => {
    const db = memoryDb();
    const id = addOpportunity(db, { title: 'Due Tomorrow In UTC', deadline: '2026-03-11' });
    const lagos = ctxAt(LAGOS_MIDNIGHT, 'Africa/Lagos');
    const utc = ctxAt(LAGOS_MIDNIGHT);

    const fromLagos = callTool(nextDeadlinesTool, db, { days: 0 }, lagos).body;
    expect(fromLagos.today).toBe('2026-03-11');
    expect(fromLagos.count).toBe(1);
    expect(fromLagos.deadlines[0]).toMatchObject({ id, deadline: '2026-03-11', days_left: 0 });

    const fromUtc = callTool(nextDeadlinesTool, db, { days: 0 }, utc).body;
    expect(fromUtc.today).toBe('2026-03-10');
    expect(fromUtc.count).toBe(0);
    expect(callTool(nextDeadlinesTool, db, { days: 1 }, utc).body.deadlines[0].days_left).toBe(1);

    const status = callTool(getStatusTool, db, { opportunity: id }, lagos).body;
    expect(status.opportunity.days_left).toBe(0);
    expect(status.opportunity.overdue).toBe(false);

    // The day after, in Lagos, the same deadline is one day past and overdue.
    const nextDayInLagos = ctxAt('2026-03-11T23:30:00.000Z', 'Africa/Lagos');
    const overdue = callTool(getStatusTool, db, { opportunity: id }, nextDayInLagos).body;
    expect(overdue.opportunity.days_left).toBe(-1);
    expect(overdue.opportunity.overdue).toBe(true);
    db.close();
  });

  it('add_opportunity validates asked_at against local today', () => {
    const db = memoryDb();
    const args = {
      title: 'Referee Date Check',
      type: 'job',
      source_url: 'https://example.com/jobs/referee-date-check',
      referees: [{ name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-11' }],
      dry_run: true,
    };
    // In UTC it is still 2026-03-10, so 2026-03-11 is in the future.
    const utc = callTool(addOpportunityTool, db, args, ctxAt(LAGOS_MIDNIGHT));
    expect(utc.isError).toBe(true);
    expect(utc.body.summary).toContain('asked_at 2026-03-11 is in the future (today is 2026-03-10)');

    // In Lagos it is already 2026-03-11, so the same date is today and allowed.
    const lagos = callTool(addOpportunityTool, db, args, ctxAt(LAGOS_MIDNIGHT, 'Africa/Lagos'));
    expect(lagos.isError).toBe(false);
    db.close();
  });

  it('log_event defaults submission and referee dates to local today, while event timestamps stay UTC', () => {
    const db = memoryDb();
    const id = addOpportunity(db, { title: 'Submission Timing', status: 'preparing' });
    const lagos = ctxAt(LAGOS_MIDNIGHT, 'Africa/Lagos');

    const referee = callTool(
      logEventTool,
      db,
      { opportunity: id, type: 'referee_update', referee: { name: 'Dr. Ada Example', status: 'asked' } },
      lagos,
    );
    expect(referee.isError).toBe(false);
    expect(referee.body.referee).toEqual({ name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-11' });
    expect(referee.body.event.created_at).toBe(LAGOS_MIDNIGHT);

    const submission = callTool(logEventTool, db, { opportunity: id, type: 'submission' }, lagos);
    expect(submission.isError).toBe(false);
    expect(submission.body.submission.submitted_at).toBe('2026-03-11');
    expect(submission.body.event.created_at).toBe(LAGOS_MIDNIGHT);
    expect(submission.body.status).toBe('submitted');

    // submitted_at is still validated against local today: 2026-03-12 is in the future in Lagos.
    const future = callTool(
      logEventTool,
      db,
      { opportunity: id, type: 'submission', submission: { submitted_at: '2026-03-12' } },
      lagos,
    );
    expect(future.isError).toBe(true);
    expect(future.body.summary).toContain('submitted_at 2026-03-12 is in the future (today is 2026-03-11)');

    const status = callTool(getStatusTool, db, { opportunity: id }, lagos).body;
    expect(status.last_submission.submitted_at).toBe('2026-03-11');
    expect(status.last_event.created_at).toBe(LAGOS_MIDNIGHT);
    db.close();
  });

  it('update_profile validates english_test_date against local today', () => {
    const db = memoryDb();
    const lagos = ctxAt(LAGOS_MIDNIGHT, 'Africa/Lagos');
    const allowed = callTool(
      updateProfileTool,
      db,
      { english_test: 'ielts', english_score: 7, english_test_date: '2026-03-11', dry_run: true },
      lagos,
    );
    expect(allowed.isError).toBe(false);

    const future = callTool(
      updateProfileTool,
      db,
      { english_test: 'ielts', english_score: 7, english_test_date: '2026-03-12', dry_run: true },
      lagos,
    );
    expect(future.isError).toBe(true);
    expect(future.body.summary).toContain('english_test_date 2026-03-12 is in the future (today is 2026-03-11)');
    db.close();
  });
});

describe('seed script timezone handling', () => {
  it('computes relative deadlines from the local date while keeping timestamps in UTC', () => {
    const db = memoryDb();
    const result = seedDatabase(db, {
      today: '2026-03-11',
      now: LAGOS_MIDNIGHT,
      timeZone: 'Africa/Lagos',
    });
    expect(result.seeded).toBe(true);

    const rows = db.prepare('SELECT deadline, fetched_at, created_at FROM opportunities ORDER BY id').all() as Array<{
      deadline: string;
      fetched_at: string;
      created_at: string;
    }>;
    expect(rows.map((row) => row.deadline)).toEqual(['2026-03-20', '2026-04-01', '2026-03-07']);
    for (const row of rows) {
      expect(row.fetched_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(row.created_at).toMatch(/Z$/);
    }
    // The earliest created opportunity is 4 days before "now", still a UTC timestamp.
    expect(rows[0]!.created_at).toBe('2026-03-06T23:30:00.000Z');

    const profile = db.prepare('SELECT english_test_date, graduation_date FROM profile').get() as {
      english_test_date: string;
      graduation_date: string;
    };
    expect(profile.english_test_date).toBe('2025-11-11'); // 120 days before local today
    db.close();
  });

  it('rejects an invalid timezone', () => {
    const db = memoryDb();
    expect(() =>
      seedDatabase(db, { today: '2026-03-11', now: LAGOS_MIDNIGHT, timeZone: 'Mars/Olympus' }),
    ).toThrow(/Invalid timezone/);
    expect((db.prepare('SELECT COUNT(*) AS n FROM opportunities').get() as { n: number }).n).toBe(0);
    db.close();
  });
});

describe('startup validation of DOCKET_TZ', () => {
  function runEntry(args: string[], env: Record<string, string>) {
    return spawnSync(process.execPath, ['--import', 'tsx', ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      encoding: 'utf8',
      timeout: 30_000,
    });
  }

  it('fails the server at startup with a clear stderr message and creates no database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'docket-tz-'));
    const dbPath = join(dir, 'docket.db');
    try {
      const result = runEntry(['src/index.ts'], { DOCKET_TZ: 'Mars/Olympus', DOCKET_DB_PATH: dbPath });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain(
        '[docket] Invalid DOCKET_TZ "Mars/Olympus": expected an IANA timezone such as Africa/Lagos or Europe/London.',
      );
      expect(existsSync(dbPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails the seed CLI with the same clear message and creates no database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'docket-tz-seed-'));
    const dbPath = join(dir, 'docket.db');
    try {
      const result = runEntry(['src/db/seed.ts'], { DOCKET_TZ: 'Not/A_Zone', DOCKET_DB_PATH: dbPath });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Invalid DOCKET_TZ "Not/A_Zone"');
      expect(existsSync(dbPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
