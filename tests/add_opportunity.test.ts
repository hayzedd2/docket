import { describe, expect, it } from 'vitest';
import { addOpportunityTool } from '../src/tools/opportunities.js';
import { callTool, ctxAt, memoryDb, TEST_NOW } from './helpers.js';

const minimal = {
  title: 'Graduate Data Analyst',
  type: 'job',
  source_url: 'https://example.com/jobs/graduate-data-analyst',
};

function count(db: ReturnType<typeof memoryDb>, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

describe('add_opportunity', () => {
  it('creates an opportunity from minimal fields and stores null for everything unknown', () => {
    const db = memoryDb();
    const { body, isError } = callTool(addOpportunityTool, db, minimal);

    expect(isError).toBe(false);
    expect(body.dry_run).toBe(false);
    expect(body.id).toBe(1);
    expect(body.flags).toEqual(['unknown_source']);
    expect(body.summary).toBe(
      'Added opportunity #1 "Graduate Data Analyst" (job, deadline unknown, status saved); 0 documents, 0 referees. Flag: source_kind unknown.',
    );
    expect(body.opportunity).toMatchObject({
      id: 1,
      title: 'Graduate Data Analyst',
      organization: null,
      type: 'job',
      deadline: null,
      status: 'saved',
      funding: null,
      source_url: 'https://example.com/jobs/graduate-data-analyst',
      source_kind: 'unknown',
      fetched_at: TEST_NOW,
      min_gpa: null,
      min_work_experience_months: null,
      english_requirement: null,
      notes: null,
    });
    expect(body.documents).toEqual([]);
    expect(body.referees).toEqual([]);

    const row = db.prepare('SELECT * FROM opportunities WHERE id = 1').get() as Record<string, unknown>;
    expect(row.created_at).toBe(TEST_NOW);
    expect(row.updated_at).toBe(TEST_NOW);
    expect(row.fetched_at).toBe(TEST_NOW);
    // a creation event is recorded for the audit trail
    const events = db.prepare('SELECT type, note, created_at FROM events WHERE opportunity_id = 1').all();
    expect(events).toEqual([{ type: 'created', note: 'Added from unknown source', created_at: TEST_NOW }]);
    db.close();
  });

  it('creates a fully specified opportunity with documents, referees and normalized fetched_at', () => {
    const db = memoryDb();
    const { body, isError } = callTool(addOpportunityTool, db, {
      title: '  Global Futures Scholarship  ',
      organization: 'Meridian Foundation (fictional)',
      type: 'scholarship',
      deadline: '2026-04-15',
      status: 'preparing',
      funding: 'Full tuition + stipend',
      source_url: 'https://example.org/scholarships/global-futures',
      source_kind: 'official',
      fetched_at: '2026-03-01T09:30:00+02:00',
      min_gpa: 3.5,
      min_work_experience_months: 12,
      english_requirement: 'IELTS 6.5 or TOEFL 90',
      notes: 'Two references required.',
      documents: [
        { name: 'CV', status: 'ready' },
        { name: 'Statement of Purpose' },
        { name: 'Transcript', status: 'drafting' },
      ],
      referees: [
        { name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-02-20' },
        { name: 'Prof. Ben Sample', status: 'confirmed' },
        { name: 'Dr. Cleo Test' },
      ],
    });

    expect(isError).toBe(false);
    expect(body.id).toBe(1);
    expect(body.flags).toEqual([]);
    expect(body.summary).toBe(
      'Added opportunity #1 "Global Futures Scholarship" (scholarship, deadline 2026-04-15, status preparing); 3 documents, 3 referees.',
    );
    expect(body.opportunity).toMatchObject({
      title: 'Global Futures Scholarship', // trimmed
      organization: 'Meridian Foundation (fictional)',
      type: 'scholarship',
      deadline: '2026-04-15',
      status: 'preparing',
      funding: 'Full tuition + stipend',
      source_kind: 'official',
      fetched_at: '2026-03-01T07:30:00.000Z',
      min_gpa: 3.5,
      min_work_experience_months: 12,
      english_requirement: 'IELTS 6.5 or TOEFL 90',
      notes: 'Two references required.',
    });
    expect(body.documents).toEqual([
      { name: 'CV', status: 'ready' },
      { name: 'Statement of Purpose', status: 'needed' },
      { name: 'Transcript', status: 'drafting' },
    ]);
    expect(body.referees).toEqual([
      { name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-02-20' },
      { name: 'Prof. Ben Sample', status: 'confirmed', asked_at: null },
      { name: 'Dr. Cleo Test', status: 'not_asked', asked_at: null },
    ]);
    expect(count(db, 'documents')).toBe(3);
    expect(count(db, 'referees')).toBe(3);
    const stored = db.prepare('SELECT fetched_at, source_url FROM opportunities WHERE id = 1').get();
    expect(stored).toEqual({
      fetched_at: '2026-03-01T07:30:00.000Z',
      source_url: 'https://example.org/scholarships/global-futures',
    });
    db.close();
  });

  it('flags aggregator sources in the summary and flags list', () => {
    const db = memoryDb();
    const { body } = callTool(addOpportunityTool, db, {
      ...minimal,
      source_kind: 'aggregator',
      source_url: 'https://example.net/aggregated-listing/42',
    });
    expect(body.flags).toEqual(['aggregator_source']);
    expect(body.summary).toContain('Flag: aggregator source - verify details on the official page.');
    expect(body.opportunity.source_url).toBe('https://example.net/aggregated-listing/42');
    expect(body.opportunity.source_kind).toBe('aggregator');
    db.close();
  });

  it('supports dry_run: validates and previews without writing anything', () => {
    const db = memoryDb();
    const { body, isError } = callTool(addOpportunityTool, db, {
      ...minimal,
      deadline: '2026-03-24',
      source_kind: 'aggregator',
      documents: [{ name: 'CV' }],
      referees: [{ name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-01' }],
      dry_run: true,
    });

    expect(isError).toBe(false);
    expect(body.dry_run).toBe(true);
    expect(body.id).toBeUndefined();
    expect(body.opportunity.id).toBeUndefined();
    expect(body.opportunity).toMatchObject({ title: 'Graduate Data Analyst', deadline: '2026-03-24', fetched_at: TEST_NOW });
    expect(body.summary).toBe(
      'Dry run: would add opportunity "Graduate Data Analyst" (job, deadline 2026-03-24, status saved); 1 document, 1 referee. Flag: aggregator source - verify details on the official page.',
    );
    for (const table of ['opportunities', 'documents', 'referees', 'submissions', 'events']) {
      expect(count(db, table), table).toBe(0);
    }
    db.close();
  });

  it('dry_run still rejects invalid data', () => {
    const db = memoryDb();
    const { isError, body } = callTool(addOpportunityTool, db, { ...minimal, type: 'internship', dry_run: true });
    expect(isError).toBe(true);
    expect(body.error.code).toBe('invalid_input');
    db.close();
  });

  it('accepts explicit nulls for unknown optional fields and empty arrays', () => {
    const db = memoryDb();
    const { isError, body } = callTool(addOpportunityTool, db, {
      ...minimal,
      organization: null,
      deadline: null,
      funding: null,
      fetched_at: null,
      min_gpa: null,
      min_work_experience_months: null,
      english_requirement: null,
      notes: null,
      documents: [],
      referees: [],
    });
    expect(isError).toBe(false);
    expect(body.opportunity).toMatchObject({ organization: null, deadline: null, min_gpa: null, fetched_at: TEST_NOW });
    db.close();
  });

  it('assigns increasing ids across calls', () => {
    const db = memoryDb();
    expect(callTool(addOpportunityTool, db, minimal).body.id).toBe(1);
    expect(callTool(addOpportunityTool, db, { ...minimal, title: 'Second role' }).body.id).toBe(2);
    expect(count(db, 'opportunities')).toBe(2);
    db.close();
  });

  it('rejects malformed required fields', () => {
    const db = memoryDb();
    const cases: Array<Record<string, unknown>> = [
      { ...minimal, title: '   ' },
      { ...minimal, type: 'internship' },
      { ...minimal, status: 'draft' },
      { ...minimal, source_kind: 'blog' },
      { ...minimal, deadline: '2026-02-30' },
      { ...minimal, deadline: '24/03/2026' },
      { ...minimal, fetched_at: '2026-03-01' },
      { ...minimal, fetched_at: 'yesterday' },
      { ...minimal, min_gpa: -1 },
      { ...minimal, min_work_experience_months: 1.5 },
      { ...minimal, organization: '' },
      { title: 'No type', source_url: 'https://example.com' },
      { title: 'No url', type: 'job' },
      { ...minimal, source_url: 'ftp://example.com/file' },
      { ...minimal, source_url: 'javascript:alert(1)' },
      { ...minimal, source_url: 'example.com/jobs' },
      { ...minimal, sourceUrl: 'https://example.com/typo' },
      { ...minimal, documents: [{ name: 'CV', status: 'done' }] },
      { ...minimal, documents: [{ status: 'ready' }] },
      { ...minimal, referees: [{ name: 'Dr. A', status: 'maybe' }] },
    ];
    for (const input of cases) {
      const { isError, body } = callTool(addOpportunityTool, db, input);
      expect(isError, JSON.stringify(input)).toBe(true);
      expect(body.error.code).toBe('invalid_input');
    }
    expect(count(db, 'opportunities')).toBe(0);
    db.close();
  });

  it('rejects duplicate document or referee names (case-insensitive) and writes nothing', () => {
    const db = memoryDb();
    const dupDoc = callTool(addOpportunityTool, db, {
      ...minimal,
      documents: [{ name: 'CV' }, { name: 'cv' }],
    });
    expect(dupDoc.isError).toBe(true);
    expect(dupDoc.body.summary).toContain('Duplicate document name');

    const dupRef = callTool(addOpportunityTool, db, {
      ...minimal,
      referees: [{ name: 'Dr. Ada Example' }, { name: 'dr. ada example' }],
    });
    expect(dupRef.isError).toBe(true);
    expect(dupRef.body.summary).toContain('Duplicate referee name');

    expect(count(db, 'opportunities')).toBe(0);
    expect(count(db, 'documents')).toBe(0);
    expect(count(db, 'referees')).toBe(0);
    db.close();
  });

  it('validates referee asked_at against status and today', () => {
    const db = memoryDb();
    const notAskedWithDate = callTool(addOpportunityTool, db, {
      ...minimal,
      referees: [{ name: 'Dr. A', status: 'not_asked', asked_at: '2026-03-01' }],
    });
    expect(notAskedWithDate.isError).toBe(true);
    expect(notAskedWithDate.body.summary).toContain('asked_at must be null when status is not_asked');

    const future = callTool(addOpportunityTool, db, {
      ...minimal,
      referees: [{ name: 'Dr. A', status: 'asked', asked_at: '2026-03-11' }],
    });
    expect(future.isError).toBe(true);
    expect(future.body.summary).toContain('in the future');

    // today is allowed
    const today = callTool(addOpportunityTool, db, {
      ...minimal,
      referees: [{ name: 'Dr. A', status: 'asked', asked_at: '2026-03-10' }],
      dry_run: true,
    });
    expect(today.isError).toBe(false);
    db.close();
  });

  it('allows past deadlines (they are facts, not input errors) and unknown deadlines', () => {
    const db = memoryDb();
    const past = callTool(addOpportunityTool, db, { ...minimal, deadline: '2026-03-01' });
    expect(past.isError).toBe(false);
    expect(past.body.opportunity.deadline).toBe('2026-03-01');
    expect(past.body.summary).toContain('deadline 2026-03-01');

    const unknown = callTool(addOpportunityTool, db, { ...minimal, title: 'No deadline yet' });
    expect(unknown.body.summary).toContain('deadline unknown');
    db.close();
  });

  it('validates asked_at against the injected server clock rather than a fixed date', () => {
    const db = memoryDb();
    const args = {
      ...minimal,
      referees: [{ name: 'Dr. A', status: 'asked', asked_at: '2026-03-11' }],
    };
    expect(callTool(addOpportunityTool, db, args).isError).toBe(true);
    expect(callTool(addOpportunityTool, db, args, ctxAt('2026-03-12')).isError).toBe(false);
    db.close();
  });

  it('is declared as a write tool', () => {
    expect(addOpportunityTool.name).toBe('add_opportunity');
    expect(addOpportunityTool.readOnly).toBe(false);
  });
});
