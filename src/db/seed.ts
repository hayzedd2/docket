#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_TIME_ZONE, contextFor, resolveTimeZone, type ToolContext } from '../domain/clock.js';
import { addDays } from '../domain/dates.js';
import { PROFILE_FIELDS, getProfileRow } from '../domain/profile.js';
import type { ToolResult } from '../result.js';
import { logEventTool } from '../tools/events.js';
import { addOpportunityTool } from '../tools/opportunities.js';
import { updateProfileTool } from '../tools/profile.js';
import { defaultDbPath, openDatabase, type Db } from './connection.js';

/**
 * Seed data is entirely FICTIONAL: names, organizations, URLs (reserved
 * example.com/.net/.edu domains) and the sample profile do not describe any
 * real person, program or employer.
 */

export interface SeedOptions {
  /** Today's calendar date (YYYY-MM-DD) in `timeZone`; relative deadlines are computed from it. */
  today: string;
  /** Current instant, ISO-8601 UTC. */
  now: string;
  /** IANA timezone used to derive context dates; defaults to UTC. */
  timeZone?: string;
  /** Replace existing data instead of refusing. */
  reset?: boolean;
}

export interface SeedResult {
  seeded: boolean;
  reason?: string;
  ids: Array<{ id: number; title: string }>;
}

function must(result: ToolResult, step: string): Record<string, any> {
  const body = JSON.parse(result.content[0]?.text ?? '{}') as Record<string, any>;
  if (result.isError) throw new Error(`Seed step failed (${step}): ${String(body.summary ?? 'unknown error')}`);
  return body;
}

/** Seeds the fictional sample profile and 3 fictional opportunities. */
export function seedDatabase(db: Db, options: SeedOptions): SeedResult {
  const { today, now } = options;
  const nowMs = Date.parse(now);
  const timeZone = contextFor(new Date(nowMs), options.timeZone ?? DEFAULT_TIME_ZONE).timeZone;
  const ctxDaysAgo = (days: number): ToolContext =>
    contextFor(new Date(nowMs - days * 86_400_000), timeZone);

  const existingOpportunities = (db.prepare('SELECT COUNT(*) AS n FROM opportunities').get() as { n: number }).n;
  const profileRow = getProfileRow(db);
  const profileHasData = PROFILE_FIELDS.some((field) => profileRow[field] !== null);

  if ((existingOpportunities > 0 || profileHasData) && !options.reset) {
    return {
      seeded: false,
      reason: 'Database already contains data (opportunities or profile fields). Re-run with --reset to replace it.',
      ids: [],
    };
  }

  const ids: SeedResult['ids'] = [];

  db.transaction(() => {
    if (options.reset) {
      db.exec(
        'DELETE FROM submissions; DELETE FROM events; DELETE FROM documents; DELETE FROM referees; DELETE FROM opportunities;',
      );
      db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('opportunities', 'documents', 'referees', 'submissions', 'events')").run();
      db.prepare(
        `UPDATE profile SET gpa = NULL, gpa_scale = NULL, graduation_date = NULL,
           work_experience_months = NULL, english_test = NULL, english_score = NULL,
           english_test_date = NULL, updated_at = ? WHERE id = 1`,
      ).run(now);
    }

    // Fictional sample profile (clearly not real personal data).
    must(
      updateProfileTool.execute(
        db,
        {
          gpa: 3.6,
          gpa_scale: 4.0,
          graduation_date: addDays(today, 540),
          work_experience_months: 18,
          english_test: 'ielts',
          english_score: 7.0,
          english_test_date: addDays(today, -120),
        },
        ctxDaysAgo(5),
      ),
      'profile',
    );

    // 1) Job — official source, upcoming deadline (today + 9), actionable, eligible.
    const job = must(
      addOpportunityTool.execute(
        db,
        {
          title: 'Junior Data Analyst',
          organization: 'Northwind Analytics (fictional)',
          type: 'job',
          deadline: addDays(today, 9),
          status: 'saved',
          funding: 'Paid internship stipend (fictional)',
          source_url: 'https://example.com/jobs/northwind-junior-data-analyst',
          source_kind: 'official',
          min_gpa: 3.0,
          min_work_experience_months: 6,
          english_requirement: 'none',
          notes: 'Fictional sample: short SQL and spreadsheet assessment before the interview.',
          documents: [
            { name: 'CV', status: 'ready' },
            { name: 'Cover Letter', status: 'drafting' },
          ],
          referees: [{ name: 'Dr. Ada Example', status: 'asked', asked_at: addDays(today, -4) }],
        },
        ctxDaysAgo(4),
      ),
      'job',
    );
    must(
      logEventTool.execute(
        db,
        { opportunity: job.id, type: 'status_change', status: 'preparing', note: 'Started application' },
        ctxDaysAgo(2),
      ),
      'job status',
    );
    ids.push({ id: job.id as number, title: 'Junior Data Analyst' });

    // 2) Scholarship — found on an aggregator (flagged), deadline today + 21, one unknown requirement.
    const scholarship = must(
      addOpportunityTool.execute(
        db,
        {
          title: 'Global Futures Scholarship',
          organization: 'Meridian Foundation (fictional)',
          type: 'scholarship',
          deadline: addDays(today, 21),
          status: 'saved',
          funding: 'Partial tuition (fictional)',
          source_url: 'https://example.net/aggregator/global-futures-scholarship',
          source_kind: 'aggregator',
          min_gpa: 3.5,
          min_work_experience_months: null,
          english_requirement: 'IELTS 6.5 or TOEFL 90',
          notes: 'Fictional sample: found through an aggregator; verify details on the official page.',
          documents: [
            { name: 'Personal Statement', status: 'needed' },
            { name: 'Transcript', status: 'ready' },
          ],
          referees: [{ name: 'Prof. Ben Sample', status: 'not_asked' }],
        },
        ctxDaysAgo(4),
      ),
      'scholarship',
    );
    must(
      logEventTool.execute(
        db,
        { opportunity: scholarship.id, type: 'note', note: 'Aggregator listing; check the official page for updates' },
        ctxDaysAgo(1),
      ),
      'scholarship note',
    );
    ids.push({ id: scholarship.id as number, title: 'Global Futures Scholarship' });

    // 3) Masters program — official source, deadline already passed (today - 4), requirements not met.
    const program = must(
      addOpportunityTool.execute(
        db,
        {
          title: 'MSc Applied Data Science',
          organization: 'Lakeside University (fictional)',
          type: 'program',
          deadline: addDays(today, -4),
          status: 'preparing',
          funding: 'Tuition fee waiver (fictional)',
          source_url: 'https://example.edu/programs/msc-applied-data-science',
          source_kind: 'official',
          min_gpa: 3.8,
          min_work_experience_months: 24,
          english_requirement: 'IELTS 7.0',
          notes: 'Fictional sample: deadline already passed and requirements exceed the sample profile.',
          documents: [
            { name: 'CV', status: 'ready' },
            { name: 'Statement of Purpose', status: 'ready' },
            { name: 'Transcript', status: 'ready' },
          ],
          referees: [{ name: 'Dr. Cleo Test', status: 'submitted', asked_at: addDays(today, -30) }],
        },
        ctxDaysAgo(20),
      ),
      'program',
    );
    must(
      logEventTool.execute(
        db,
        { opportunity: program.id, type: 'note', note: 'Deadline passed without submitting; consider the next intake' },
        ctxDaysAgo(4),
      ),
      'program note',
    );
    ids.push({ id: program.id as number, title: 'MSc Applied Data Science' });
  })();

  return { seeded: true, ids };
}

const USAGE = `Usage: npm run seed -- [--reset]

Seeds the Docket database (DOCKET_DB_PATH, default ./docket.db) with a fictional
sample profile and 3 fictional opportunities whose deadlines are relative to
today (DOCKET_TZ, default UTC). Refuses to overwrite a database that already
has data unless --reset is passed.`;

function runCli(): void {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const unknown = args.filter((arg) => arg !== '--reset');
  if (unknown.length > 0) {
    console.error(`Unknown argument(s): ${unknown.join(', ')}\n\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  const reset = args.includes('--reset');

  let timeZone: string;
  try {
    timeZone = resolveTimeZone(process.env.DOCKET_TZ);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  const dbPath = defaultDbPath();
  const ctx = contextFor(new Date(), timeZone);
  const db = openDatabase(dbPath);
  try {
    const result = seedDatabase(db, { today: ctx.today, now: ctx.now, timeZone, reset });
    if (!result.seeded) {
      console.error(result.reason);
      process.exitCode = 1;
      return;
    }
    console.log(
      `Seeded ${result.ids.length} fictional opportunities into ${dbPath} (today is ${ctx.today}, timezone ${timeZone}):`,
    );
    for (const entry of result.ids) console.log(`  #${entry.id} ${entry.title}`);
    console.log('All names, organizations, deadlines and URLs are fictional (example.com / example.net / example.edu).');
    console.log('The profile is a fictional sample too; update it with the update_profile tool.');
  } finally {
    db.close();
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && fileURLToPath(import.meta.url) === resolve(invokedPath)) {
  runCli();
}
