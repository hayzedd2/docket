import { describe, expect, it } from 'vitest';
import { addOpportunityTool } from '../src/tools/opportunities.js';
import { getStatusTool } from '../src/tools/status.js';
import { callTool, ctxAt, memoryDb } from './helpers.js';

type Db = ReturnType<typeof memoryDb>;

const base = {
  title: 'Global Futures Scholarship',
  organization: 'Meridian Foundation (fictional)',
  type: 'scholarship',
  deadline: '2026-03-24',
  status: 'preparing',
  funding: 'Full tuition + stipend',
  source_url: 'https://example.org/scholarships/global-futures',
  source_kind: 'official',
  fetched_at: '2026-03-01T09:00:00Z',
  min_gpa: 3.5,
  min_work_experience_months: 12,
  english_requirement: 'IELTS 6.5 or TOEFL 90',
  notes: 'Two references required.',
  documents: [
    { name: 'CV', status: 'ready' },
    { name: 'Transcript', status: 'drafting' },
  ],
  referees: [
    { name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-01' },
    { name: 'Prof. Ben Sample', status: 'confirmed', asked_at: '2026-02-20' },
    { name: 'Dr. Cleo Test', status: 'submitted', asked_at: '2026-01-15' },
  ],
} as const;

function add(db: Db, extra: Record<string, unknown> = {}): number {
  const { body, isError } = callTool(addOpportunityTool, db, { ...base, ...extra });
  if (isError) throw new Error(body.summary);
  return body.id as number;
}

describe('get_status', () => {
  it('returns status, deadline math, documents, referees, last event and last submission', () => {
    const db = memoryDb();
    const id = add(db);
    db.prepare("INSERT INTO submissions (opportunity_id, cv_version, sop_version, submitted_at) VALUES (?, 'cv-2', 'sop-1', '2026-03-05')").run(id);
    db.prepare("INSERT INTO submissions (opportunity_id, cv_version, sop_version, submitted_at) VALUES (?, 'cv-3', 'sop-2', '2026-03-08')").run(id);
    db.prepare("INSERT INTO events (opportunity_id, type, note, created_at) VALUES (?, 'document_update', 'Transcript ready', '2026-03-09T10:00:00.000Z')").run(id);

    const { body, isError } = callTool(getStatusTool, db, { opportunity: id });

    expect(isError).toBe(false);
    expect(body.summary).toBe(
      '"Global Futures Scholarship" (scholarship): preparing; deadline 2026-03-24 (in 14 days); documents 1/2 ready; referees 1/3 submitted; last event: document_update (2026-03-09T10:00:00.000Z).',
    );
    expect(body.opportunity).toEqual({
      id,
      title: 'Global Futures Scholarship',
      organization: 'Meridian Foundation (fictional)',
      type: 'scholarship',
      status: 'preparing',
      deadline: '2026-03-24',
      days_left: 14,
      overdue: false,
      funding: 'Full tuition + stipend',
      source_url: 'https://example.org/scholarships/global-futures',
      source_kind: 'official',
      aggregator: false,
      fetched_at: '2026-03-01T09:00:00.000Z',
      min_gpa: 3.5,
      min_work_experience_months: 12,
      english_requirement: 'IELTS 6.5 or TOEFL 90',
      notes: 'Two references required.',
    });
    expect(body.documents).toEqual({
      ready: 1,
      total: 2,
      items: [
        { name: 'CV', status: 'ready' },
        { name: 'Transcript', status: 'drafting' },
      ],
    });
    expect(body.referees).toEqual({
      submitted: 1,
      total: 3,
      items: [
        { name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-01' },
        { name: 'Prof. Ben Sample', status: 'confirmed', asked_at: '2026-02-20' },
        { name: 'Dr. Cleo Test', status: 'submitted', asked_at: '2026-01-15' },
      ],
    });
    expect(body.last_event).toEqual({ type: 'document_update', note: 'Transcript ready', created_at: '2026-03-09T10:00:00.000Z' });
    expect(body.last_submission).toEqual({ cv_version: 'cv-3', sop_version: 'sop-2', submitted_at: '2026-03-08' });
    db.close();
  });

  it('returns the creation event as last_event and null submission right after add_opportunity', () => {
    const db = memoryDb();
    const id = add(db);
    const { body } = callTool(getStatusTool, db, { opportunity: id });
    expect(body.last_event).toEqual({ type: 'created', note: 'Added from official source', created_at: '2026-03-10T12:00:00.000Z' });
    expect(body.last_submission).toBeNull();
    expect(body.opportunity.days_left).toBe(14);
    db.close();
  });

  it('reports null last_event and "none" when an opportunity has no events at all', () => {
    const db = memoryDb();
    const info = db
      .prepare(
        `INSERT INTO opportunities (title, type, source_url, fetched_at, created_at, updated_at)
         VALUES ('Bare row', 'job', 'https://example.com/bare', '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')`,
      )
      .run();
    const { body } = callTool(getStatusTool, db, { opportunity: Number(info.lastInsertRowid) });
    expect(body.last_event).toBeNull();
    expect(body.summary).toContain('last event: none.');
    expect(body.documents).toEqual({ ready: 0, total: 0, items: [] });
    expect(body.referees).toEqual({ submitted: 0, total: 0, items: [] });
    db.close();
  });

  it('handles unknown deadlines and due-today deadlines', () => {
    const db = memoryDb();
    const undated = add(db, { deadline: null, documents: [], referees: [] });
    const undatedBody = callTool(getStatusTool, db, { opportunity: undated }).body;
    expect(undatedBody.opportunity.deadline).toBeNull();
    expect(undatedBody.opportunity.days_left).toBeNull();
    expect(undatedBody.opportunity.overdue).toBe(false);
    expect(undatedBody.summary).toContain('; deadline unknown;');

    const today = add(db, { title: 'Due today', deadline: '2026-03-10', documents: [], referees: [] });
    const todayBody = callTool(getStatusTool, db, { opportunity: today }).body;
    expect(todayBody.opportunity.days_left).toBe(0);
    expect(todayBody.opportunity.overdue).toBe(false);
    expect(todayBody.summary).toContain('deadline 2026-03-10 (due today)');
    db.close();
  });

  it('reports negative days_left for past deadlines and flags overdue only while still actionable', () => {
    const db = memoryDb();
    const preparing = add(db, { title: 'Preparing past', deadline: '2026-03-01', documents: [], referees: [], status: 'preparing' });
    const saving = add(db, { title: 'Saved past', deadline: '2026-03-01', documents: [], referees: [], status: 'saved' });
    const submitted = add(db, { title: 'Submitted past', deadline: '2026-03-01', documents: [], referees: [], status: 'submitted' });
    const rejected = add(db, { title: 'Rejected past', deadline: '2026-02-20', documents: [], referees: [], status: 'rejected' });
    const accepted = add(db, { title: 'Accepted past', deadline: '2026-02-20', documents: [], referees: [], status: 'accepted' });
    const waiting = add(db, { title: 'Waiting past', deadline: '2026-02-20', documents: [], referees: [], status: 'waiting' });

    const one = callTool(getStatusTool, db, { opportunity: preparing }).body;
    expect(one.opportunity.days_left).toBe(-9);
    expect(one.opportunity.overdue).toBe(true);
    expect(one.summary).toContain('deadline 2026-03-01 (9 days ago, overdue)');

    const two = callTool(getStatusTool, db, { opportunity: saving }).body;
    expect(two.opportunity.days_left).toBe(-9);
    expect(two.opportunity.overdue).toBe(true);
    expect(two.summary).toContain('(9 days ago, overdue)');

    for (const id of [submitted, rejected, accepted, waiting]) {
      const { body } = callTool(getStatusTool, db, { opportunity: id });
      expect(body.opportunity.days_left).toBeLessThan(0);
      expect(body.opportunity.overdue, body.opportunity.title).toBe(false);
      expect(body.summary).not.toContain('overdue');
    }
    db.close();
  });

  it('computes deadline math from the injected clock', () => {
    const db = memoryDb();
    const id = add(db);
    const earlier = callTool(getStatusTool, db, { opportunity: id }, ctxAt('2026-03-01')).body;
    const later = callTool(getStatusTool, db, { opportunity: id }, ctxAt('2026-03-25')).body;
    expect(earlier.opportunity.days_left).toBe(23);
    expect(earlier.summary).toContain('in 23 days');
    expect(later.opportunity.days_left).toBe(-1);
    expect(later.opportunity.overdue).toBe(true);
    expect(later.summary).toContain('1 day ago, overdue');
    db.close();
  });

  it('flags aggregator sources in the data and the summary, and does not flag official or unknown ones', () => {
    const db = memoryDb();
    const agg = add(db, { title: 'Aggregated', source_kind: 'aggregator', source_url: 'https://example.net/listing/1', documents: [], referees: [] });
    const official = add(db, { title: 'Official', source_kind: 'official', documents: [], referees: [] });
    const unknown = add(db, { title: 'Unknown', source_kind: 'unknown', documents: [], referees: [] });

    const aggBody = callTool(getStatusTool, db, { opportunity: agg }).body;
    expect(aggBody.opportunity.aggregator).toBe(true);
    expect(aggBody.opportunity.source_url).toBe('https://example.net/listing/1');
    expect(aggBody.summary).toContain('Flag: aggregator source - verify details on the official page.');

    expect(callTool(getStatusTool, db, { opportunity: official }).body.summary).not.toContain('Flag');
    expect(callTool(getStatusTool, db, { opportunity: unknown }).body.opportunity.aggregator).toBe(false);
    expect(callTool(getStatusTool, db, { opportunity: unknown }).body.summary).not.toContain('Flag');
    db.close();
  });

  it('resolves by id or title and reports not_found / ambiguous with candidates', () => {
    const db = memoryDb();
    add(db, { title: 'Data Science Masters', documents: [], referees: [] });
    add(db, { title: 'Data Engineering Masters', documents: [], referees: [] });

    const byTitle = callTool(getStatusTool, db, { opportunity: 'data science masters' });
    expect(byTitle.isError).toBe(false);
    expect(byTitle.body.opportunity.id).toBe(1);

    const ambiguous = callTool(getStatusTool, db, { opportunity: 'Masters' });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.body.error.code).toBe('ambiguous');
    expect(ambiguous.body.error.candidates).toHaveLength(2);

    const missing = callTool(getStatusTool, db, { opportunity: 'Missing thing' });
    expect(missing.isError).toBe(true);
    expect(missing.body.error.code).toBe('not_found');

    const invalid = callTool(getStatusTool, db, {});
    expect(invalid.isError).toBe(true);
    expect(invalid.body.error.code).toBe('invalid_input');
    db.close();
  });

  it('is declared as a read-only tool', () => {
    expect(getStatusTool.name).toBe('get_status');
    expect(getStatusTool.readOnly).toBe(true);
  });
});
