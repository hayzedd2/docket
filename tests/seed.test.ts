import { describe, expect, it } from 'vitest';
import { seedDatabase } from '../src/db/seed.js';
import { nextDeadlinesTool } from '../src/tools/deadlines.js';
import { missingDocumentsTool } from '../src/tools/documents.js';
import { eligibilityCheckTool } from '../src/tools/eligibility.js';
import { getStatusTool } from '../src/tools/status.js';
import { getProfileTool, updateProfileTool } from '../src/tools/profile.js';
import { callTool, memoryDb, TEST_NOW, TEST_TODAY } from './helpers.js';

function seed(db: ReturnType<typeof memoryDb>, reset = false) {
  return seedDatabase(db, { today: TEST_TODAY, now: TEST_NOW, reset });
}

describe('seed script (fictional sample data)', () => {
  it('creates exactly 3 fictional opportunities with example.* URLs, documents, referees and events', () => {
    const db = memoryDb();
    const result = seed(db);

    expect(result.seeded).toBe(true);
    expect(result.ids).toEqual([
      { id: 1, title: 'Junior Data Analyst' },
      { id: 2, title: 'Global Futures Scholarship' },
      { id: 3, title: 'MSc Applied Data Science' },
    ]);

    const opportunities = db.prepare('SELECT * FROM opportunities ORDER BY id').all() as Array<Record<string, any>>;
    expect(opportunities).toHaveLength(3);
    for (const row of opportunities) {
      expect(row.source_url).toMatch(/^https:\/\/example\.(com|net|edu)\//);
      expect(row.fetched_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(row.organization).toMatch(/\(fictional\)/);
      expect(row.notes).toMatch(/Fictional sample/);
    }
    expect(opportunities.map((row) => row.type)).toEqual(['job', 'scholarship', 'program']);
    expect(opportunities.map((row) => row.deadline)).toEqual(['2026-03-19', '2026-03-31', '2026-03-06']);
    expect(opportunities.map((row) => row.source_kind)).toEqual(['official', 'aggregator', 'official']);

    const events = db.prepare('SELECT opportunity_id, type FROM events ORDER BY id').all();
    expect(events).toEqual([
      { opportunity_id: 1, type: 'created' },
      { opportunity_id: 1, type: 'status_change' },
      { opportunity_id: 2, type: 'created' },
      { opportunity_id: 2, type: 'note' },
      { opportunity_id: 3, type: 'created' },
      { opportunity_id: 3, type: 'note' },
    ]);
    // chronological history: the job was created before it moved to preparing, and fetched_at precedes today
    expect(opportunities[0]!.created_at < opportunities[0]!.updated_at).toBe(true);
    expect(opportunities[0]!.updated_at < TEST_NOW).toBe(true);
    db.close();
  });

  it('seeds a fictional sample profile that makes the demo meaningful without real personal data', () => {
    const db = memoryDb();
    seed(db);
    const { profile, summary } = callTool(getProfileTool, db, {}, ctxAtSeed()).body;
    expect(profile).toMatchObject({
      gpa: 3.6,
      gpa_scale: 4,
      work_experience_months: 18,
      english_test: 'ielts',
      english_score: 7,
    });
    expect(profile.graduation_date > TEST_TODAY).toBe(true);
    expect(summary).toContain('gpa 3.6/4');
    db.close();
  });

  it('produces the advertised demo state across the read tools', () => {
    const db = memoryDb();

    // Refuses nothing on a fresh DB, then check the seeded state with the same clock.
    seed(db);
    const ctx = ctxAtSeed();

    // 1) Job: eligible, preparing, due in 9 days, cover letter + one referee pending.
    const jobEligibility = callTool(eligibilityCheckTool, db, { opportunity: 1 }, ctx).body;
    expect(jobEligibility.overall).toBe('eligible');
    const jobStatus = callTool(getStatusTool, db, { opportunity: 1 }, ctx).body;
    expect(jobStatus.opportunity).toMatchObject({ status: 'preparing', deadline: '2026-03-19', days_left: 9, overdue: false, aggregator: false });
    expect(jobStatus.last_event.type).toBe('status_change');

    // 2) Scholarship: aggregator flag, borderline because min work experience is unknown, 21 days left.
    const scholarship = callTool(getStatusTool, db, { opportunity: 2 }, ctx).body;
    expect(scholarship.opportunity).toMatchObject({ status: 'saved', days_left: 21, aggregator: true });
    expect(scholarship.summary).toContain('Flag: aggregator source');
    const scholarshipEligibility = callTool(eligibilityCheckTool, db, { opportunity: 2 }, ctx).body;
    expect(scholarshipEligibility.overall).toBe('borderline');
    expect(Object.fromEntries(scholarshipEligibility.checks.map((c: any) => [c.requirement, c.result]))).toEqual({
      min_gpa: 'met',
      min_work_experience_months: 'unknown',
      english_requirement: 'met',
    });
    const scholarshipMissing = callTool(missingDocumentsTool, db, { opportunity: 2 }, ctx).body;
    expect(scholarshipMissing.documents).toEqual([{ name: 'Personal Statement', status: 'needed' }]);
    expect(scholarshipMissing.referees).toEqual([
      { name: 'Prof. Ben Sample', status: 'not_asked', asked_at: null, days_waiting: null },
    ]);

    // 3) Program: past deadline is overdue, requirements not met.
    const program = callTool(getStatusTool, db, { opportunity: 3 }, ctx).body;
    expect(program.opportunity).toMatchObject({ status: 'preparing', deadline: '2026-03-06', days_left: -4, overdue: true });
    const programEligibility = callTool(eligibilityCheckTool, db, { opportunity: 3 }, ctx).body;
    expect(programEligibility.overall).toBe('no');
    expect(Object.fromEntries(programEligibility.checks.map((c: any) => [c.requirement, c.result]))).toEqual({
      min_gpa: 'not_met',
      min_work_experience_months: 'not_met',
      english_requirement: 'met',
    });

    // next_deadlines shows the two actionable upcoming deadlines (not the past program), soonest first.
    const deadlines = callTool(nextDeadlinesTool, db, { days: 14 }, ctx).body;
    expect(deadlines.deadlines.map((d: any) => [d.id, d.days_left])).toEqual([[1, 9]]);
    const wider = callTool(nextDeadlinesTool, db, { days: 30 }, ctx).body;
    expect(wider.deadlines.map((d: any) => [d.id, d.days_left])).toEqual([
      [1, 9],
      [2, 21],
    ]);
    db.close();
  });

  it('refuses to overwrite existing data unless reset is requested', () => {
    const db = memoryDb();
    expect(seed(db).seeded).toBe(true);

    const second = seed(db);
    expect(second.seeded).toBe(false);
    expect(second.reason).toContain('--reset');
    expect(second.ids).toEqual([]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM opportunities').get() as { n: number }).n).toBe(3);

    const reset = seed(db, true);
    expect(reset.seeded).toBe(true);
    expect(reset.ids.map((entry) => entry.id)).toEqual([1, 2, 3]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM opportunities').get() as { n: number }).n).toBe(3);
    expect((db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n).toBe(6);
    expect((db.prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number }).n).toBe(7);
    expect((db.prepare('SELECT COUNT(*) AS n FROM referees').get() as { n: number }).n).toBe(3);
    db.close();
  });

  it('refuses to overwrite when only the profile has been edited, and reset clears it', () => {
    const db = memoryDb();
    callTool(updateProfileTool, db, { gpa: 3.9, gpa_scale: 4 });
    expect(seed(db).seeded).toBe(false);

    expect(seed(db, true).seeded).toBe(true);
    const profile = callTool(getProfileTool, db, {}, ctxAtSeed()).body.profile;
    expect(profile.gpa).toBe(3.6); // fictional sample profile replaced the user's edit after explicit reset
    db.close();
  });
});

/** Context just after seeding (seed creates history a few days in the past). */
function ctxAtSeed() {
  return { now: TEST_NOW, today: TEST_TODAY, timeZone: 'UTC' };
}
