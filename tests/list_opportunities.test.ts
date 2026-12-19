import { describe, expect, it } from 'vitest';
import { addOpportunityTool } from '../src/tools/opportunities.js';
import { listOpportunitiesTool } from '../src/tools/list.js';
import { logEventTool } from '../src/tools/events.js';
import { callTool, ctxAt, memoryDb, TEST_CTX } from './helpers.js';

type Db = ReturnType<typeof memoryDb>;

function add(db: Db, title: string, deadline: string | null, extra: Record<string, unknown> = {}): number {
  const { body, isError } = callTool(addOpportunityTool, db, {
    title,
    type: 'job',
    source_url: `https://example.com/${encodeURIComponent(title)}`,
    deadline,
    ...extra,
  });
  if (isError) throw new Error(`fixture failed: ${body.summary}`);
  return body.id as number;
}

describe('list_opportunities', () => {
  it('is read-only and clearly summarizes an empty database', () => {
    expect(listOpportunitiesTool.readOnly).toBe(true);
    const db = memoryDb();
    const { body, isError } = callTool(listOpportunitiesTool, db);
    expect(isError).toBe(false);
    expect(body).toEqual({
      summary: 'No opportunities tracked yet. Use add_opportunity to add one.',
      today: '2026-03-10',
      count: 0,
      total: 0,
      limit: 50,
      opportunities: [],
    });
    db.close();
  });

  it('includes every status by default and sorts by deadline ascending with nulls last, then id', () => {
    const db = memoryDb();
    const accepted = add(db, 'Accepted Role', '2026-04-01', { status: 'accepted', organization: 'Acme (fictional)' });
    const noDeadlineA = add(db, 'Rolling A', null, { status: 'waiting' });
    const past = add(db, 'Past Rejected', '2026-03-01', { status: 'rejected' });
    const soonA = add(db, 'Soon A', '2026-03-15', { status: 'preparing' });
    const soonB = add(db, 'Soon B', '2026-03-15', { type: 'scholarship', source_kind: 'aggregator' });
    const noDeadlineB = add(db, 'Rolling B', null, { type: 'program', source_kind: 'official' });

    const { body } = callTool(listOpportunitiesTool, db);

    expect(body).toMatchObject({ today: '2026-03-10', count: 6, total: 6, limit: 50 });
    expect(body.opportunities).toEqual([
      {
        id: past,
        title: 'Past Rejected',
        organization: null,
        type: 'job',
        status: 'rejected',
        deadline: '2026-03-01',
        days_left: -9,
        overdue: false,
        source_kind: 'unknown',
        days_since_last_event: 0,
      },
      {
        id: soonA,
        title: 'Soon A',
        organization: null,
        type: 'job',
        status: 'preparing',
        deadline: '2026-03-15',
        days_left: 5,
        overdue: false,
        source_kind: 'unknown',
        days_since_last_event: 0,
      },
      {
        id: soonB,
        title: 'Soon B',
        organization: null,
        type: 'scholarship',
        status: 'saved',
        deadline: '2026-03-15',
        days_left: 5,
        overdue: false,
        source_kind: 'aggregator',
        days_since_last_event: 0,
      },
      {
        id: accepted,
        title: 'Accepted Role',
        organization: 'Acme (fictional)',
        type: 'job',
        status: 'accepted',
        deadline: '2026-04-01',
        days_left: 22,
        overdue: false,
        source_kind: 'unknown',
        days_since_last_event: 0,
      },
      {
        id: noDeadlineA,
        title: 'Rolling A',
        organization: null,
        type: 'job',
        status: 'waiting',
        deadline: null,
        days_left: null,
        overdue: false,
        source_kind: 'unknown',
        days_since_last_event: 0,
      },
      {
        id: noDeadlineB,
        title: 'Rolling B',
        organization: null,
        type: 'program',
        status: 'saved',
        deadline: null,
        days_left: null,
        overdue: false,
        source_kind: 'official',
        days_since_last_event: 0,
      },
    ]);
    expect(body.summary).toBe(
      '6 opportunities: #3 "Past Rejected" (rejected, deadline 2026-03-01, 9 days ago), #4 "Soon A" (preparing, deadline 2026-03-15, in 5 days), #5 "Soon B" (saved, deadline 2026-03-15, in 5 days), #1 "Accepted Role" (accepted, deadline 2026-04-01, in 22 days), #2 "Rolling A" (waiting, no deadline), +1 more.',
    );
    db.close();
  });

  it('computes days_left, today deadlines and overdue only for saved/preparing', () => {
    const db = memoryDb();
    const todayDue = add(db, 'Due Today', '2026-03-10');
    const overduePreparing = add(db, 'Overdue Preparing', '2026-03-09', { status: 'preparing' });
    const overdueSaved = add(db, 'Overdue Saved', '2026-03-08', { status: 'saved' });
    const overdueSubmitted = add(db, 'Overdue Submitted', '2026-03-08', { status: 'submitted' });
    const overdueWaiting = add(db, 'Overdue Waiting', '2026-03-08', { status: 'waiting' });
    const overdueAccepted = add(db, 'Overdue Accepted', '2026-03-08', { status: 'accepted' });
    const overdueRejected = add(db, 'Overdue Rejected', '2026-03-08', { status: 'rejected' });

    const { body } = callTool(listOpportunitiesTool, db);
    const byId = new Map<number, any>(body.opportunities.map((row: any) => [row.id, row]));

    expect(byId.get(todayDue)).toMatchObject({ days_left: 0, overdue: false });
    expect(byId.get(overduePreparing)).toMatchObject({ days_left: -1, overdue: true });
    expect(byId.get(overdueSaved)).toMatchObject({ days_left: -2, overdue: true });
    expect(byId.get(overdueSubmitted)).toMatchObject({ days_left: -2, overdue: false });
    expect(byId.get(overdueWaiting)).toMatchObject({ days_left: -2, overdue: false });
    expect(byId.get(overdueAccepted)).toMatchObject({ days_left: -2, overdue: false });
    expect(byId.get(overdueRejected)).toMatchObject({ days_left: -2, overdue: false });
    db.close();
  });

  it('filters by one status or an array of statuses (deduplicated)', () => {
    const db = memoryDb();
    const submitted = add(db, 'Submitted One', '2026-03-20', { status: 'submitted' });
    add(db, 'Saved One', '2026-03-12', { status: 'saved' });
    const waiting = add(db, 'Waiting One', null, { status: 'waiting' });
    add(db, 'Rejected One', '2026-03-11', { status: 'rejected' });

    const single = callTool(listOpportunitiesTool, db, { status: 'submitted' }).body;
    expect(single.count).toBe(1);
    expect(single.opportunities.map((row: any) => row.id)).toEqual([submitted]);
    expect(single.summary).toContain('status submitted');

    const multiple = callTool(listOpportunitiesTool, db, {
      status: ['waiting', 'submitted', 'waiting'],
    }).body;
    expect(multiple.count).toBe(2);
    expect(multiple.opportunities.map((row: any) => row.id)).toEqual([submitted, waiting]);
    expect(multiple.summary).toContain('status waiting/submitted');

    const none = callTool(listOpportunitiesTool, db, { status: 'accepted' }).body;
    expect(none).toMatchObject({ count: 0, total: 0, opportunities: [] });
    expect(none.summary).toBe('No opportunities match the filters (status accepted).');
    db.close();
  });

  it('filters by type and source_kind, alone and combined', () => {
    const db = memoryDb();
    const jobAgg = add(db, 'Job Agg', '2026-03-12', { type: 'job', source_kind: 'aggregator' });
    const jobOff = add(db, 'Job Off', '2026-03-13', { type: 'job', source_kind: 'official' });
    const scholAgg = add(db, 'Scholarship Agg', '2026-03-11', { type: 'scholarship', source_kind: 'aggregator' });
    const programUnknown = add(db, 'Program Unknown', '2026-03-14', { type: 'program' });

    const jobs = callTool(listOpportunitiesTool, db, { type: 'job' }).body;
    expect(jobs.opportunities.map((row: any) => row.id)).toEqual([jobAgg, jobOff]);
    expect(jobs.summary).toContain('type job');

    const aggregators = callTool(listOpportunitiesTool, db, { source_kind: 'aggregator' }).body;
    expect(aggregators.opportunities.map((row: any) => row.id)).toEqual([scholAgg, jobAgg]);
    expect(aggregators.summary).toContain('source_kind aggregator');

    const combined = callTool(listOpportunitiesTool, db, {
      type: 'job',
      source_kind: 'official',
      status: ['saved', 'preparing'],
    }).body;
    expect(combined.opportunities.map((row: any) => row.id)).toEqual([jobOff]);
    expect(combined.summary).toBe(
      '1 opportunity matching status saved/preparing, type job, source_kind official: #2 "Job Off" (saved, deadline 2026-03-13, in 3 days).',
    );

    const unknownOnly = callTool(listOpportunitiesTool, db, { source_kind: 'unknown' }).body;
    expect(unknownOnly.opportunities.map((row: any) => row.id)).toEqual([programUnknown]);

    const empty = callTool(listOpportunitiesTool, db, { type: 'program', source_kind: 'aggregator' }).body;
    expect(empty.summary).toBe('No opportunities match the filters (type program, source_kind aggregator).');
    db.close();
  });

  it('filters by stale_for_days using the latest event and includes the boundary', () => {
    const db = memoryDb();
    // Created on 2026-03-10. At test time (also 2026-03-10) its only event is today.
    const fresh = add(db, 'Fresh', '2026-03-20');
    const touched = add(db, 'Touched', '2026-03-20');
    // Add an event on 2026-03-08 for `touched` directly so the latest event is 2 days old.
    db.prepare(
      "INSERT INTO events (opportunity_id, type, note, created_at) VALUES (?, 'note', 'follow-up', '2026-03-08T09:00:00.000Z')",
    ).run(touched);

    const all = callTool(listOpportunitiesTool, db).body;
    expect(all.opportunities.find((row: any) => row.id === fresh).days_since_last_event).toBe(0);
    expect(all.opportunities.find((row: any) => row.id === touched).days_since_last_event).toBe(2);

    const stale2 = callTool(listOpportunitiesTool, db, { stale_for_days: 2 }).body;
    expect(stale2.count).toBe(1);
    expect(stale2.opportunities[0].id).toBe(touched);
    expect(stale2.summary).toBe(
      '1 opportunity matching stale_for_days 2: #2 "Touched" (saved, deadline 2026-03-20, in 10 days, quiet 2 days).',
    );
    expect(stale2.summary).toContain('stale_for_days 2');

    const stale3 = callTool(listOpportunitiesTool, db, { stale_for_days: 3 }).body;
    expect(stale3).toMatchObject({ count: 0, total: 0, opportunities: [] });
    expect(stale3.summary).toBe('No opportunities match the filters (stale_for_days 3).');

    const stale0 = callTool(listOpportunitiesTool, db, { stale_for_days: 0 }).body;
    expect(stale0.count).toBe(2);

    // A newer event resets the staleness.
    callTool(
      logEventTool,
      db,
      { opportunity: touched, type: 'note', note: 'called office' },
      ctxAt('2026-03-09T12:00:00.000Z'),
    );
    expect(callTool(listOpportunitiesTool, db, { stale_for_days: 2 }).body.count).toBe(0);
    expect(callTool(listOpportunitiesTool, db, { stale_for_days: 1 }).body.opportunities[0].id).toBe(touched);
    db.close();
  });

  it('computes days_since_last_event on calendar dates in the configured timezone', () => {
    const db = memoryDb();
    // Event created at 23:30 UTC on 2026-03-10 = 00:30 on 2026-03-11 in Africa/Lagos.
    const id = add(db, 'Midnight Event', '2026-03-20');
    db.prepare("UPDATE events SET created_at = '2026-03-10T23:30:00.000Z' WHERE opportunity_id = ?").run(id);

    // Later the same local day in Lagos (11:00 on 2026-03-11), and same UTC date.
    const later = '2026-03-11T10:00:00.000Z';
    const lagos = callTool(listOpportunitiesTool, db, {}, ctxAt(later, 'Africa/Lagos')).body;
    expect(lagos.today).toBe('2026-03-11');
    expect(lagos.opportunities[0].days_since_last_event).toBe(0);

    const utc = callTool(listOpportunitiesTool, db, {}, ctxAt(later, 'UTC')).body;
    expect(utc.today).toBe('2026-03-11');
    expect(utc.opportunities[0].days_since_last_event).toBe(1);

    // ...and stale filtering follows the same calendar-day count.
    expect(callTool(listOpportunitiesTool, db, { stale_for_days: 1 }, ctxAt(later, 'Africa/Lagos')).body.count).toBe(0);
    expect(callTool(listOpportunitiesTool, db, { stale_for_days: 1 }, ctxAt(later, 'UTC')).body.count).toBe(1);
    db.close();
  });

  it('applies limit after filtering and reports truncation in count, total and summary', () => {
    const db = memoryDb();
    const ids = [
      add(db, 'One', '2026-03-11'),
      add(db, 'Two', '2026-03-12'),
      add(db, 'Three', '2026-03-13'),
      add(db, 'Four', '2026-03-14'),
      add(db, 'Five', '2026-03-15'),
      add(db, 'Six', '2026-03-16'),
      add(db, 'Seven', '2026-03-17', { status: 'rejected' }),
    ];

    const limited = callTool(listOpportunitiesTool, db, { limit: 2 }).body;
    expect(limited.count).toBe(2);
    expect(limited.total).toBe(7);
    expect(limited.limit).toBe(2);
    expect(limited.opportunities.map((row: any) => row.id)).toEqual(ids.slice(0, 2));
    expect(limited.summary).toBe(
      'Showing 2 of 7 opportunities (limit 2): #1 "One" (saved, deadline 2026-03-11, in 1 day), #2 "Two" (saved, deadline 2026-03-12, in 2 days).',
    );

    // A filter is applied before the limit: the rejected row is included when filtering on it.
    const filtered = callTool(listOpportunitiesTool, db, { status: 'rejected', limit: 1 }).body;
    expect(filtered).toMatchObject({ count: 1, total: 1, limit: 1 });
    expect(filtered.opportunities[0].id).toBe(ids[6]);
    expect(filtered.summary).toBe(
      '1 opportunity matching status rejected: #7 "Seven" (rejected, deadline 2026-03-17, in 7 days).',
    );

    const five = callTool(listOpportunitiesTool, db, { limit: 5 }).body;
    expect(five.count).toBe(5);
    expect(five.total).toBe(7);
    expect(five.summary).toContain('Showing 5 of 7 opportunities (limit 5): ');

    const fiveFiltered = callTool(listOpportunitiesTool, db, { status: ['saved', 'rejected'], limit: 5 }).body;
    expect(fiveFiltered.summary).toContain(
      'Showing 5 of 7 opportunities matching status saved/rejected (limit 5): ',
    );
    expect(five.summary).not.toContain('+');

    const exact = callTool(listOpportunitiesTool, db, { limit: 7 }).body;
    expect(exact.count).toBe(7);
    expect(exact.total).toBe(7);
    // summary lists the first 5 rows and counts the rest
    expect(exact.summary).toMatch(/^7 opportunities: #1 "One" .*#5 "Five" .*\+2 more\.$/);
    db.close();
  });

  it('returns all rows when total is under the summary cap even if over 5 with limit 50', () => {
    const db = memoryDb();
    for (let i = 1; i <= 6; i += 1) add(db, `Row ${i}`, `2026-03-1${i}`);
    const { body } = callTool(listOpportunitiesTool, db);
    expect(body.count).toBe(6);
    expect(body.total).toBe(6);
    expect(body.opportunities).toHaveLength(6);
    expect(body.summary).toContain('+1 more');
    db.close();
  });

  it('rejects invalid filters with an invalid_input envelope', () => {
    const db = memoryDb();
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ status: 'pending' }, /status/],
      [{ status: [] }, /at least one status/],
      [{ status: ['saved', 'nope'] }, /status/],
      [{ type: 'internship' }, /type/],
      [{ source_kind: 'scraped' }, /source_kind/],
      [{ stale_for_days: -1 }, /stale_for_days/],
      [{ stale_for_days: 1.5 }, /stale_for_days/],
      [{ stale_for_days: 3651 }, /stale_for_days/],
      [{ limit: 0 }, /limit/],
      [{ limit: 201 }, /limit/],
      [{ limit: 2.5 }, /limit/],
      [{ limit: '10' }, /limit/],
      [{ unexpected: true }, /unexpected|Unrecognized/],
    ];
    for (const [args, pattern] of cases) {
      const { body, isError } = callTool(listOpportunitiesTool, db, args);
      expect(isError, JSON.stringify(args)).toBe(true);
      expect(body.error.code, JSON.stringify(args)).toBe('invalid_input');
      expect(body.summary, JSON.stringify(args)).toMatch(pattern);
    }
    // Boundary values are accepted.
    for (const args of [
      { stale_for_days: 0 },
      { stale_for_days: 3650 },
      { limit: 1 },
      { limit: 200 },
      { status: ['saved'] },
      { type: 'program' },
      { source_kind: 'unknown' },
    ]) {
      expect(callTool(listOpportunitiesTool, db, args).isError, JSON.stringify(args)).toBe(false);
    }
    db.close();
  });

  it('returns compact single-line summaries and the documented response shape', () => {
    const db = memoryDb();
    add(db, 'Shape Check', '2026-03-12');
    const { body } = callTool(listOpportunitiesTool, db, {}, TEST_CTX);
    expect(Object.keys(body)).toEqual(['summary', 'today', 'count', 'total', 'limit', 'opportunities']);
    expect(body.summary).not.toContain('\n');
    expect(Object.keys(body.opportunities[0])).toEqual([
      'id',
      'title',
      'organization',
      'type',
      'status',
      'deadline',
      'days_left',
      'overdue',
      'source_kind',
      'days_since_last_event',
    ]);
    db.close();
  });
});
