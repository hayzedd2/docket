import { describe, expect, it } from 'vitest';
import { addOpportunityTool, updateOpportunityTool } from '../src/tools/opportunities.js';
import { getStatusTool } from '../src/tools/status.js';
import { callTool, ctxAt, memoryDb } from './helpers.js';

type Db = ReturnType<typeof memoryDb>;

interface Fixture {
  id: number;
  db: Db;
}

function fixture(extra: Record<string, unknown> = {}): Fixture {
  const db = memoryDb();
  const { body, isError } = callTool(addOpportunityTool, db, {
    title: 'Graduate Data Analyst',
    organization: 'Northwind Analytics (fictional)',
    type: 'job',
    deadline: '2026-04-15',
    funding: 'Paid internship',
    source_url: 'https://example.com/jobs/data-analyst',
    source_kind: 'official',
    fetched_at: '2026-03-01T09:00:00Z',
    min_gpa: 3.0,
    min_work_experience_months: 6,
    english_requirement: 'IELTS 6.5',
    notes: 'Initial listing notes',
    ...extra,
    dry_run: false,
  });
  if (isError) throw new Error(`fixture failed: ${body.summary}`);
  return { id: body.id as number, db };
}

function eventsFor(db: Db, id: number) {
  return db
    .prepare('SELECT type, note, created_at FROM events WHERE opportunity_id = ? ORDER BY id')
    .all(id) as Array<{ type: string; note: string | null; created_at: string }>;
}

function rawRow(db: Db, id: number) {
  return db.prepare('SELECT * FROM opportunities WHERE id = ?').get(id) as Record<string, any>;
}

describe('update_opportunity', () => {
  it('is a write tool that updates fields, logs a note event and bumps updated_at', () => {
    expect(updateOpportunityTool.readOnly).toBe(false);
    const { db, id } = fixture();
    const when = ctxAt('2026-03-12T08:15:00.000Z');

    const { body, isError } = callTool(
      updateOpportunityTool,
      db,
      { opportunity: id, deadline: '2026-03-20', notes: null },
      when,
    );

    expect(isError).toBe(false);
    expect(body.dry_run).toBe(false);
    expect(body.changed).toEqual([
      { field: 'deadline', from: '2026-04-15', to: '2026-03-20' },
      { field: 'notes', from: 'Initial listing notes', to: null },
    ]);
    expect(body.flags).toEqual([]);
    expect(body.event).toEqual({
      type: 'note',
      note: '[deadline: 2026-04-15 -> 2026-03-20; notes: Initial listing notes -> null]',
      created_at: '2026-03-12T08:15:00.000Z',
    });
    expect(body.summary).toBe(
      'Updated #1 "Graduate Data Analyst": deadline 2026-04-15 -> 2026-03-20; notes Initial listing notes -> null. Reminder: re-confirm the changed deadline/requirements with the source (source_url/fetched_at were not updated).',
    );
    expect(Object.keys(body)).toEqual(['summary', 'dry_run', 'opportunity', 'changed', 'flags', 'event']);
    expect(body.opportunity).toEqual({
      id,
      title: 'Graduate Data Analyst',
      organization: 'Northwind Analytics (fictional)',
      type: 'job',
      status: 'saved',
      deadline: '2026-03-20',
      days_left: 8,
      overdue: false,
      funding: 'Paid internship',
      source_url: 'https://example.com/jobs/data-analyst',
      source_kind: 'official',
      aggregator: false,
      fetched_at: '2026-03-01T09:00:00.000Z',
      min_gpa: 3.0,
      min_work_experience_months: 6,
      english_requirement: 'IELTS 6.5',
      notes: null,
    });

    const row = rawRow(db, id);
    expect(row.deadline).toBe('2026-03-20');
    expect(row.notes).toBeNull();
    expect(row.created_at).toBe('2026-03-10T12:00:00.000Z');
    expect(row.updated_at).toBe('2026-03-12T08:15:00.000Z');
    expect(eventsFor(db, id).at(-1)).toEqual({
      type: 'note',
      note: '[deadline: 2026-04-15 -> 2026-03-20; notes: Initial listing notes -> null]',
      created_at: '2026-03-12T08:15:00.000Z',
    });
    expect(callTool(getStatusTool, db, { opportunity: id }, when).body.last_event).toEqual({
      type: 'note',
      note: '[deadline: 2026-04-15 -> 2026-03-20; notes: Initial listing notes -> null]',
      created_at: '2026-03-12T08:15:00.000Z',
    });
    db.close();
  });

  it('updates every supported field in one call and reports changes in field order', () => {
    const { db, id } = fixture();
    const { body } = callTool(updateOpportunityTool, db, {
      opportunity: id,
      title: 'Senior Data Analyst',
      organization: 'Contoso Labs (fictional)',
      type: 'program',
      deadline: '2026-05-01',
      funding: 'Full scholarship',
      source_url: 'https://example.edu/programs/data',
      source_kind: 'official',
      fetched_at: '2026-03-09T10:00:00+02:00',
      min_gpa: 3.5,
      min_work_experience_months: 12,
      english_requirement: 'TOEFL 100',
      notes: 'Updated details',
    });

    expect(body.changed).toEqual([
      { field: 'title', from: 'Graduate Data Analyst', to: 'Senior Data Analyst' },
      { field: 'organization', from: 'Northwind Analytics (fictional)', to: 'Contoso Labs (fictional)' },
      { field: 'type', from: 'job', to: 'program' },
      { field: 'deadline', from: '2026-04-15', to: '2026-05-01' },
      { field: 'funding', from: 'Paid internship', to: 'Full scholarship' },
      { field: 'source_url', from: 'https://example.com/jobs/data-analyst', to: 'https://example.edu/programs/data' },
      { field: 'fetched_at', from: '2026-03-01T09:00:00.000Z', to: '2026-03-09T08:00:00.000Z' },
      { field: 'min_gpa', from: 3.0, to: 3.5 },
      { field: 'min_work_experience_months', from: 6, to: 12 },
      { field: 'english_requirement', from: 'IELTS 6.5', to: 'TOEFL 100' },
      { field: 'notes', from: 'Initial listing notes', to: 'Updated details' },
    ]);
    // source_url/fetched_at were updated, so no re-confirmation reminder
    expect(body.summary).not.toContain('Reminder');
    expect(body.summary).toContain('source_url https://example.com/jobs/data-analyst -> https://example.edu/programs/data');
    expect(body.event.note).toContain('[title: Graduate Data Analyst -> Senior Data Analyst;');
    expect(body.event.note).toContain('fetched_at: 2026-03-01T09:00:00.000Z -> 2026-03-09T08:00:00.000Z');
    expect(body.opportunity).toMatchObject({
      title: 'Senior Data Analyst',
      organization: 'Contoso Labs (fictional)',
      type: 'program',
      deadline: '2026-05-01',
      days_left: 52,
      funding: 'Full scholarship',
      source_url: 'https://example.edu/programs/data',
      source_kind: 'official',
      aggregator: false,
      fetched_at: '2026-03-09T08:00:00.000Z',
      min_gpa: 3.5,
      min_work_experience_months: 12,
      english_requirement: 'TOEFL 100',
      notes: 'Updated details',
    });
    expect(rawRow(db, id).fetched_at).toBe('2026-03-09T08:00:00.000Z');
    db.close();
  });

  it('null clears nullable fields and null on a non-nullable field is rejected', () => {
    const { db, id } = fixture();
    const cleared = callTool(updateOpportunityTool, db, {
      opportunity: id,
      organization: null,
      deadline: null,
      funding: null,
      min_gpa: null,
      min_work_experience_months: null,
      english_requirement: null,
      notes: null,
    }).body;
    expect(cleared.changed).toEqual([
      { field: 'organization', from: 'Northwind Analytics (fictional)', to: null },
      { field: 'deadline', from: '2026-04-15', to: null },
      { field: 'funding', from: 'Paid internship', to: null },
      { field: 'min_gpa', from: 3.0, to: null },
      { field: 'min_work_experience_months', from: 6, to: null },
      { field: 'english_requirement', from: 'IELTS 6.5', to: null },
      { field: 'notes', from: 'Initial listing notes', to: null },
    ]);
    expect(cleared.opportunity).toMatchObject({
      organization: null,
      deadline: null,
      days_left: null,
      overdue: false,
      funding: null,
      min_gpa: null,
      min_work_experience_months: null,
      english_requirement: null,
      notes: null,
    });
    expect(cleared.summary).toContain('Updated #1 "Graduate Data Analyst": organization Northwind Analytics (fictional) -> null');
    expect(cleared.summary).toContain('Reminder: re-confirm the changed deadline/requirements');

    for (const field of ['title', 'type', 'source_url', 'source_kind', 'fetched_at']) {
      const res = callTool(updateOpportunityTool, db, { opportunity: id, [field]: null });
      expect(res.isError, field).toBe(true);
      expect(res.body.error.code, field).toBe('invalid_input');
    }
    db.close();
  });

  it('does not allow changing status here', () => {
    const { db, id } = fixture();
    const res = callTool(updateOpportunityTool, db, { opportunity: id, status: 'submitted' });
    expect(res.isError).toBe(true);
    expect(res.body.error.code).toBe('invalid_input');
    expect(res.body.summary).toMatch(/status/);
    expect(rawRow(db, id).status).toBe('saved');
    expect(eventsFor(db, id)).toHaveLength(1);
    db.close();
  });

  it('allows moving a deadline into the past and recomputes days_left/overdue while keeping status', () => {
    const { db, id } = fixture({ status: 'preparing' });
    const { body } = callTool(updateOpportunityTool, db, { opportunity: id, deadline: '2026-03-05' });
    expect(body.opportunity).toMatchObject({
      deadline: '2026-03-05',
      days_left: -5,
      overdue: true,
      status: 'preparing',
    });
    expect(body.summary).toContain('deadline 2026-04-15 -> 2026-03-05');
    db.close();
  });

  it('allows clearing the deadline on an overdue saved/preparing opportunity', () => {
    const { db, id } = fixture({ deadline: '2026-03-01', status: 'saved' });
    const { body } = callTool(updateOpportunityTool, db, { opportunity: id, deadline: null });
    expect(body.opportunity).toMatchObject({ deadline: null, days_left: null, overdue: false });
    db.close();
  });

  it('returns no changes and writes nothing for a no-op update (including dry_run)', () => {
    const { db, id } = fixture();
    const before = rawRow(db, id);
    const later = ctxAt('2026-03-15T12:00:00.000Z');

    const same = callTool(
      updateOpportunityTool,
      db,
      {
        opportunity: id,
        title: 'Graduate Data Analyst',
        deadline: '2026-04-15',
        min_gpa: 3.0,
        notes: 'Initial listing notes',
      },
      later,
    );
    expect(same.isError).toBe(false);
    expect(same.body).toMatchObject({
      dry_run: false,
      changed: [],
      flags: [],
      event: null,
    });
    expect(same.body.summary).toBe('No changes; opportunity #1 "Graduate Data Analyst" already matches.');
    expect(same.body.opportunity).toMatchObject({ deadline: '2026-04-15', days_left: 31 });

    const dry = callTool(updateOpportunityTool, db, { opportunity: id, deadline: '2026-04-15', dry_run: true }, later);
    expect(dry.body).toMatchObject({ dry_run: true, changed: [], event: null });
    expect(dry.body.summary).toBe('Dry run: no changes; opportunity #1 "Graduate Data Analyst" already matches.');

    const after = rawRow(db, id);
    expect(after.updated_at).toBe(before.updated_at);
    expect(after.deadline).toBe(before.deadline);
    expect(eventsFor(db, id)).toHaveLength(1); // only the creation event
    db.close();
  });

  it('treats equivalent timestamp spellings as a no-op when the normalized fetched_at matches', () => {
    const { db, id } = fixture({ fetched_at: '2026-03-01T09:00:00.000Z' });
    const res = callTool(updateOpportunityTool, db, {
      opportunity: id,
      fetched_at: '2026-03-01T10:00:00+01:00',
    });
    expect(res.body.changed).toEqual([]);
    expect(res.body.event).toBeNull();
    expect(eventsFor(db, id)).toHaveLength(1);
    db.close();
  });

  it('dry_run previews the change without touching the row or logging an event', () => {
    const { db, id } = fixture();
    const before = rawRow(db, id);
    const { body, isError } = callTool(updateOpportunityTool, db, {
      opportunity: 'graduate data',
      deadline: '2026-05-01',
      source_kind: 'aggregator',
      dry_run: true,
    });
    expect(isError).toBe(false);
    expect(body.dry_run).toBe(true);
    expect(body.changed).toEqual([
      { field: 'deadline', from: '2026-04-15', to: '2026-05-01' },
      { field: 'source_kind', from: 'official', to: 'aggregator' },
    ]);
    expect(body.flags).toEqual(['aggregator_source']);
    expect(body.event).toBeNull();
    expect(body.opportunity).toMatchObject({
      deadline: '2026-05-01',
      days_left: 52,
      source_kind: 'aggregator',
      aggregator: true,
    });
    expect(body.summary).toContain('Dry run: would update #1 "Graduate Data Analyst": deadline 2026-04-15 -> 2026-05-01; source_kind official -> aggregator.');
    expect(body.summary).toContain('Reminder: re-confirm the changed deadline/requirements');
    expect(body.summary).toContain('Flag: aggregator source - verify details on the official page.');

    expect(rawRow(db, id)).toEqual(before);
    expect(eventsFor(db, id)).toHaveLength(1);
    db.close();
  });

  it('recomputes aggregator and unknown-source flags when source_kind changes', () => {
    const { db, id } = fixture({ source_kind: 'unknown' });
    expect(rawRow(db, id).source_kind).toBe('unknown');

    const toAggregator = callTool(updateOpportunityTool, db, { opportunity: id, source_kind: 'aggregator' }).body;
    expect(toAggregator.flags).toEqual(['aggregator_source']);
    expect(toAggregator.opportunity).toMatchObject({ source_kind: 'aggregator', aggregator: true });
    expect(toAggregator.summary).toContain('Flag: aggregator source - verify details on the official page.');
    expect(toAggregator.summary).not.toContain('Reminder');

    const toOfficial = callTool(updateOpportunityTool, db, { opportunity: id, source_kind: 'official' }).body;
    expect(toOfficial.flags).toEqual([]);
    expect(toOfficial.opportunity).toMatchObject({ source_kind: 'official', aggregator: false });
    expect(toOfficial.summary).not.toContain('Flag:');

    const toUnknown = callTool(updateOpportunityTool, db, { opportunity: id, source_kind: 'unknown' }).body;
    expect(toUnknown.flags).toEqual(['unknown_source']);
    expect(toUnknown.opportunity).toMatchObject({ source_kind: 'unknown', aggregator: false });
    expect(toUnknown.summary).toContain('Flag: source_kind unknown.');
    db.close();
  });

  it('keeps the flag text on no-op updates for aggregator/unknown sources', () => {
    const { db, id } = fixture({ source_kind: 'aggregator' });
    const res = callTool(updateOpportunityTool, db, { opportunity: id, title: 'Graduate Data Analyst' }).body;
    expect(res.changed).toEqual([]);
    expect(res.flags).toEqual(['aggregator_source']);
    expect(res.summary).toBe(
      'No changes; opportunity #1 "Graduate Data Analyst" already matches. Flag: aggregator source - verify details on the official page.',
    );
    db.close();
  });

  it('adds the re-confirm reminder only when a deadline/requirement changed without source_url/fetched_at', () => {
    const reminderText =
      'Reminder: re-confirm the changed deadline/requirements with the source (source_url/fetched_at were not updated).';
    const cases: Array<{
      args: Record<string, unknown>;
      expectReminder: boolean;
      label: string;
    }> = [
      { label: 'deadline only', args: { deadline: '2026-06-01' }, expectReminder: true },
      { label: 'min_gpa only', args: { min_gpa: 3.4 }, expectReminder: true },
      { label: 'work months only', args: { min_work_experience_months: 24 }, expectReminder: true },
      { label: 'english only', args: { english_requirement: 'TOEFL 90' }, expectReminder: true },
      {
        label: 'deadline plus source_url',
        args: { deadline: '2026-06-01', source_url: 'https://example.org/jobs/data-analyst' },
        expectReminder: false,
      },
      {
        label: 'min_gpa plus fetched_at',
        args: { min_gpa: 3.4, fetched_at: '2026-03-10T10:00:00Z' },
        expectReminder: false,
      },
      {
        label: 'deadline plus source_url and fetched_at',
        args: { deadline: '2026-06-01', source_url: 'https://example.org/x', fetched_at: '2026-03-10T10:00:00Z' },
        expectReminder: false,
      },
      { label: 'notes only', args: { notes: 'new note' }, expectReminder: false },
      { label: 'title only', args: { title: 'Renamed' }, expectReminder: false },
      { label: 'funding only', args: { funding: 'Unpaid' }, expectReminder: false },
      { label: 'organization only', args: { organization: 'Other Org' }, expectReminder: false },
      { label: 'type only', args: { type: 'scholarship' }, expectReminder: false },
      { label: 'source_kind only', args: { source_kind: 'aggregator' }, expectReminder: false },
      { label: 'fetched_at only', args: { fetched_at: '2026-03-10T10:00:00Z' }, expectReminder: false },
    ];

    for (const testCase of cases) {
      const { db, id } = fixture();
      const real = callTool(updateOpportunityTool, db, { opportunity: id, ...testCase.args }).body;
      expect(real.changed.length, testCase.label).toBeGreaterThan(0);
      expect(real.summary.includes(reminderText), `real: ${testCase.label}`).toBe(testCase.expectReminder);
      db.close();

      const dryFixture = fixture();
      const dry = callTool(updateOpportunityTool, dryFixture.db, {
        opportunity: dryFixture.id,
        ...testCase.args,
        dry_run: true,
      }).body;
      expect(dry.summary.includes(reminderText), `dry: ${testCase.label}`).toBe(testCase.expectReminder);
      dryFixture.db.close();
    }
  });

  it('treats a fetched_at change to the same instant as unchanged, so the reminder still applies', () => {
    const { db, id } = fixture();
    const res = callTool(updateOpportunityTool, db, {
      opportunity: id,
      deadline: '2026-06-01',
      fetched_at: '2026-03-01T10:00:00+01:00', // same instant as stored 09:00Z
    }).body;
    expect(res.changed.map((c: any) => c.field)).toEqual(['deadline']);
    expect(res.summary).toContain('Reminder: re-confirm');
    db.close();
  });

  it('resolves opportunities by id, title and unique substring; case-insensitively', () => {
    const { db, id } = fixture();
    const when = ctxAt('2026-03-12T00:00:00.000Z');

    const byTitle = callTool(updateOpportunityTool, db, { opportunity: 'GRADUATE DATA ANALYST', notes: 'via title' }, when);
    expect(byTitle.isError).toBe(false);
    expect(byTitle.body.opportunity.id).toBe(id);

    const bySubstring = callTool(updateOpportunityTool, db, { opportunity: 'data analyst', notes: 'via substring' }, when);
    expect(bySubstring.isError).toBe(false);
    expect(bySubstring.body.opportunity.id).toBe(id);

    const byIdString = callTool(updateOpportunityTool, db, { opportunity: String(id), notes: 'via id string' }, when);
    expect(byIdString.isError).toBe(false);
    expect(byIdString.body.opportunity.id).toBe(id);
    db.close();
  });

  it('returns not_found and ambiguous resolver errors without changing anything', () => {
    const { db, id } = fixture({ title: 'Data Analyst' });
    callTool(addOpportunityTool, db, {
      title: 'Data Scientist',
      type: 'job',
      source_url: 'https://example.com/jobs/data-scientist',
    });

    const missingId = callTool(updateOpportunityTool, db, { opportunity: 999, deadline: '2026-05-01' });
    expect(missingId.isError).toBe(true);
    expect(missingId.body.error.code).toBe('not_found');
    expect(missingId.body.error.opportunity).toBe('999');

    const missingTitle = callTool(updateOpportunityTool, db, { opportunity: 'No Such Role', deadline: '2026-05-01' });
    expect(missingTitle.isError).toBe(true);
    expect(missingTitle.body.error.code).toBe('not_found');

    const ambiguous = callTool(updateOpportunityTool, db, { opportunity: 'Data', deadline: '2026-05-01' });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.body.error.code).toBe('ambiguous');
    expect(ambiguous.body.error.candidates).toEqual([
      { id: 1, title: 'Data Analyst' },
      { id: 2, title: 'Data Scientist' },
    ]);

    // A numeric-looking string is only ever an id, never a title.
    const numericString = callTool(updateOpportunityTool, db, { opportunity: '999', deadline: '2026-05-01' });
    expect(numericString.body.error.code).toBe('not_found');

    expect(rawRow(db, id).deadline).toBe('2026-04-15');
    expect(rawRow(db, 2).deadline).toBeNull();
    expect(eventsFor(db, id)).toHaveLength(1);
    expect(eventsFor(db, 2)).toHaveLength(1);
    db.close();
  });

  it('validates fields like add_opportunity and requires at least one update field', () => {
    const { db, id } = fixture();
    const cases: Array<[Record<string, unknown>, RegExp, string]> = [
      [{ title: '' }, /must not be empty/, 'empty title'],
      [{ title: '   ' }, /must not be empty/, 'blank title'],
      [{ organization: '' }, /must not be empty/, 'empty organization'],
      [{ type: 'internship' }, /type/, 'bad type'],
      [{ deadline: '2026-02-30' }, /real calendar date/, 'impossible date'],
      [{ deadline: '15/01/2027' }, /real calendar date/, 'wrong date format'],
      [{ deadline: 20270115 }, /deadline/, 'numeric deadline'],
      [{ funding: '' }, /must not be empty/, 'empty funding'],
      [{ source_url: 'ftp://example.com/x' }, /http\(s\) URL/, 'ftp url'],
      [{ source_url: 'not a url' }, /http\(s\) URL/, 'bad url'],
      [{ source_kind: 'scraped' }, /source_kind/, 'bad source_kind'],
      [{ fetched_at: '2026-03-10' }, /ISO-8601 timestamp/, 'date as timestamp'],
      [{ fetched_at: '2026-03-10T12:00:00' }, /ISO-8601 timestamp/, 'timestamp without zone'],
      [{ min_gpa: -0.1 }, /min_gpa|>=|greater|0/, 'negative gpa'],
      [{ min_gpa: 101 }, /min_gpa|<=|less|100/, 'huge gpa'],
      [{ min_gpa: '3.5' }, /min_gpa/, 'string gpa'],
      [{ min_work_experience_months: -1 }, /min_work_experience_months/, 'negative months'],
      [{ min_work_experience_months: 1.5 }, /whole number/, 'fractional months'],
      [{ min_work_experience_months: 721 }, /min_work_experience_months/, 'huge months'],
      [{ english_requirement: '' }, /must not be empty/, 'empty english'],
      [{ notes: 'x'.repeat(2001) }, /notes|2000|too big/i, 'too long notes'],
      [{ dry_run: 'yes' }, /dry_run/, 'string dry_run'],
      [{ status: 'accepted' }, /status/, 'status forbidden'],
      [{ priority: 'high' }, /priority|Unrecognized/, 'unknown key'],
      [{ dry_run: true }, /at least one field/, 'only dry_run'],
      [{ opportunity: id }, /at least one field/, 'only opportunity'],
    ];
    for (const [args, pattern, label] of cases) {
      const res = callTool(updateOpportunityTool, db, { opportunity: id, ...args });
      expect(res.isError, label).toBe(true);
      expect(res.body.error.code, label).toBe('invalid_input');
      expect(res.body.summary, label).toMatch(pattern);
    }

    const emptyObject = callTool(updateOpportunityTool, db, {});
    expect(emptyObject.isError).toBe(true);
    expect(emptyObject.body.error.code).toBe('invalid_input');

    expect(rawRow(db, id).title).toBe('Graduate Data Analyst');
    expect(eventsFor(db, id)).toHaveLength(1);
    db.close();
  });

  it('accepts boundary values for numeric requirements and gpa', () => {
    const { db, id } = fixture();
    const zero = callTool(updateOpportunityTool, db, {
      opportunity: id,
      min_gpa: 0,
      min_work_experience_months: 0,
      dry_run: true,
    });
    expect(zero.isError).toBe(false);
    expect(zero.body.changed).toEqual([
      { field: 'min_gpa', from: 3.0, to: 0 },
      { field: 'min_work_experience_months', from: 6, to: 0 },
    ]);

    const max = callTool(updateOpportunityTool, db, {
      opportunity: id,
      min_gpa: 100,
      min_work_experience_months: 720,
      dry_run: true,
    });
    expect(max.isError).toBe(false);

    // 0001-01-01 and 9999-12-31 are valid calendar dates
    for (const deadline of ['0001-01-01', '9999-12-31']) {
      expect(callTool(updateOpportunityTool, db, { opportunity: id, deadline, dry_run: true }).isError).toBe(false);
    }
    db.close();
  });

  it('trims text fields and stores the trimmed values', () => {
    const { db, id } = fixture();
    const res = callTool(updateOpportunityTool, db, {
      opportunity: id,
      title: '  Trimmed Title  ',
      organization: '  Trimmed Org  ',
      source_url: '  https://example.org/trimmed  ',
      notes: '  spaced note  ',
    }).body;
    expect(res.opportunity).toMatchObject({
      title: 'Trimmed Title',
      organization: 'Trimmed Org',
      source_url: 'https://example.org/trimmed',
      notes: 'spaced note',
    });
    expect(res.changed[0]).toEqual({ field: 'title', from: 'Graduate Data Analyst', to: 'Trimmed Title' });
    db.close();
  });

  it('rolls back the update if logging the note event fails', () => {
    const { db, id } = fixture();
    const before = rawRow(db, id);
    db.exec(
      "CREATE TRIGGER fail_event_insert BEFORE INSERT ON events WHEN NEW.note LIKE '[deadline:%' BEGIN SELECT RAISE(ABORT, 'event insert failed'); END;",
    );
    expect(() => callTool(updateOpportunityTool, db, { opportunity: id, deadline: '2026-05-01' }, ctxAt('2026-03-12T00:00:00Z'))).toThrow(
      /event insert failed/,
    );
    expect(rawRow(db, id)).toEqual(before);
    expect(eventsFor(db, id)).toHaveLength(1);
    db.close();
  });

  it('does not touch other opportunities, documents, referees or submissions', () => {
    const { db, id } = fixture({
      documents: [{ name: 'CV', status: 'ready' }],
      referees: [{ name: 'Dr. Ada Example', status: 'confirmed', asked_at: '2026-03-01' }],
    });
    const other = callTool(addOpportunityTool, db, {
      title: 'Other Role',
      type: 'job',
      source_url: 'https://example.com/jobs/other',
      deadline: '2026-04-01',
    }).body.id as number;
    callTool(updateOpportunityTool, db, { opportunity: id, deadline: '2026-05-01' });

    expect(rawRow(db, other).deadline).toBe('2026-04-01');
    expect(eventsFor(db, other)).toHaveLength(1);
    expect(db.prepare('SELECT name, status FROM documents WHERE opportunity_id = ?').all(id)).toEqual([
      { name: 'CV', status: 'ready' },
    ]);
    expect(db.prepare('SELECT name, status, asked_at FROM referees WHERE opportunity_id = ?').all(id)).toEqual([
      { name: 'Dr. Ada Example', status: 'confirmed', asked_at: '2026-03-01' },
    ]);
    db.close();
  });

  it('returns a compact single-line summary on every outcome', () => {
    const { db, id } = fixture({ source_kind: 'unknown' });
    const summaries = [
      callTool(updateOpportunityTool, db, { opportunity: id, deadline: '2026-05-01' }).body.summary,
      callTool(updateOpportunityTool, db, { opportunity: id, deadline: '2026-05-01' }).body.summary,
      callTool(updateOpportunityTool, db, { opportunity: id, deadline: '2026-06-01', dry_run: true }).body.summary,
      callTool(updateOpportunityTool, db, { opportunity: id, deadline: 'bad' }).body.summary,
    ];
    for (const summary of summaries) {
      expect(typeof summary).toBe('string');
      expect(summary).not.toContain('\n');
    }
    db.close();
  });
});
