import { describe, expect, it } from 'vitest';
import { addOpportunityTool } from '../src/tools/opportunities.js';
import { nextDeadlinesTool } from '../src/tools/deadlines.js';
import { callTool, ctxAt, memoryDb } from './helpers.js';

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

describe('next_deadlines', () => {
  it('returns an empty, clearly summarized result when there is nothing due', () => {
    const db = memoryDb();
    const { body, isError } = callTool(nextDeadlinesTool, db);
    expect(isError).toBe(false);
    expect(body).toEqual({
      summary: 'No upcoming deadlines in the next 14 days (2026-03-10 to 2026-03-24).',
      today: '2026-03-10',
      days: 14,
      until: '2026-03-24',
      count: 0,
      deadlines: [],
    });
    db.close();
  });

  it('defaults to 14 days and sorts soonest first, with server-computed days_left', () => {
    const db = memoryDb();
    const late = add(db, 'Late', '2026-03-24'); // exactly 14 days: boundary included
    const soon = add(db, 'Soon', '2026-03-11');
    const today = add(db, 'Today', '2026-03-10'); // 0 days: included

    const { body } = callTool(nextDeadlinesTool, db);

    expect(body.count).toBe(3);
    expect(body.deadlines).toEqual([
      {
        id: today,
        title: 'Today',
        organization: null,
        type: 'job',
        status: 'saved',
        source_kind: 'unknown',
        deadline: '2026-03-10',
        days_left: 0,
      },
      {
        id: soon,
        title: 'Soon',
        organization: null,
        type: 'job',
        status: 'saved',
        source_kind: 'unknown',
        deadline: '2026-03-11',
        days_left: 1,
      },
      {
        id: late,
        title: 'Late',
        organization: null,
        type: 'job',
        status: 'saved',
        source_kind: 'unknown',
        deadline: '2026-03-24',
        days_left: 14,
      },
    ]);
    expect(body.summary).toBe(
      '3 deadlines in the next 14 days (2026-03-10 to 2026-03-24): #3 "Today" due today, #2 "Soon" in 1 day, #1 "Late" in 14 days.',
    );
    db.close();
  });

  it('excludes past deadlines, deadlines beyond the window, and undated opportunities', () => {
    const db = memoryDb();
    add(db, 'Past', '2026-03-09');
    add(db, 'Way past', '2025-12-31');
    add(db, 'Just outside', '2026-03-25');
    add(db, 'No deadline', null);
    const inside = add(db, 'Inside', '2026-03-20');

    const { body } = callTool(nextDeadlinesTool, db);

    expect(body.count).toBe(1);
    expect(body.deadlines.map((d: { id: number }) => d.id)).toEqual([inside]);
    expect(body.deadlines[0].days_left).toBe(10);
    db.close();
  });

  it('widens the window with a custom days value', () => {
    const db = memoryDb();
    const past = add(db, 'Past', '2026-03-09');
    const boundary = add(db, 'Boundary', '2026-04-09'); // today + 30
    add(db, 'Too far', '2026-04-10');

    const { body } = callTool(nextDeadlinesTool, db, { days: 30 });

    expect(body.days).toBe(30);
    expect(body.until).toBe('2026-04-09');
    expect(body.deadlines.map((d: { id: number }) => d.id)).toEqual([boundary]);
    expect(body.deadlines[0].days_left).toBe(30);
    expect(body.deadlines.some((d: { id: number }) => d.id === past)).toBe(false);
    expect(body.summary).toBe('1 deadline in the next 30 days (2026-03-10 to 2026-04-09): #2 "Boundary" in 30 days.');
    db.close();
  });

  it('supports days = 0 for "due today" only', () => {
    const db = memoryDb();
    add(db, 'Yesterday', '2026-03-09');
    const today = add(db, 'Today', '2026-03-10');
    add(db, 'Tomorrow', '2026-03-11');

    const { body } = callTool(nextDeadlinesTool, db, { days: 0 });

    expect(body.until).toBe('2026-03-10');
    expect(body.deadlines.map((d: { id: number }) => d.id)).toEqual([today]);
    expect(body.deadlines[0].days_left).toBe(0);
    expect(body.summary).toBe('1 deadline in today (2026-03-10): #2 "Today" due today.');
    db.close();
  });

  it('breaks deadline ties by id and only lists actionable statuses', () => {
    const db = memoryDb();
    const first = add(db, 'First', '2026-03-15');
    const second = add(db, 'Second', '2026-03-15');
    add(db, 'Preparing', '2026-03-16', { status: 'preparing' });
    add(db, 'Submitted', '2026-03-13', { status: 'submitted' });
    add(db, 'Waiting', '2026-03-14', { status: 'waiting' });
    add(db, 'Rejected', '2026-03-12', { status: 'rejected' });
    add(db, 'Accepted', '2026-03-11', { status: 'accepted' });

    const { body } = callTool(nextDeadlinesTool, db);

    expect(body.deadlines.map((d: { id: number; status: string }) => [d.id, d.status])).toEqual([
      [first, 'saved'],
      [second, 'saved'],
      [3, 'preparing'],
    ]);
    db.close();
  });

  it('computes days_left from the injected clock, not from stored values', () => {
    const db = memoryDb();
    add(db, 'Fixed', '2026-03-24');

    const earlier = callTool(nextDeadlinesTool, db, {}, ctxAt('2026-03-10')).body;
    const later = callTool(nextDeadlinesTool, db, {}, ctxAt('2026-03-20')).body;
    const after = callTool(nextDeadlinesTool, db, {}, ctxAt('2026-03-25')).body;

    expect(earlier.deadlines[0].days_left).toBe(14);
    expect(later.deadlines[0].days_left).toBe(4);
    expect(after.count).toBe(0); // now in the past
    db.close();
  });

  it('caps the summary list for many deadlines while returning them all', () => {
    const db = memoryDb();
    for (let i = 1; i <= 7; i++) add(db, `Role ${i}`, `2026-03-${String(10 + i).padStart(2, '0')}`);

    const { body } = callTool(nextDeadlinesTool, db);

    expect(body.count).toBe(7);
    expect(body.deadlines).toHaveLength(7);
    expect(body.summary).toContain('#1 "Role 1" in 1 day');
    expect(body.summary).toContain('#5 "Role 5" in 5 days');
    expect(body.summary).not.toContain('#6');
    expect(body.summary).toContain('+2 more');
    db.close();
  });

  it('rejects invalid days values and unknown fields', () => {
    const db = memoryDb();
    for (const args of [{ days: -1 }, { days: 1.5 }, { days: 3651 }, { days: '14' }, { days: null }, { window: 14 }]) {
      const { isError, body } = callTool(nextDeadlinesTool, db, args);
      expect(isError, JSON.stringify(args)).toBe(true);
      expect(body.error.code).toBe('invalid_input');
    }
    db.close();
  });

  it('is declared as a read-only tool', () => {
    expect(nextDeadlinesTool.name).toBe('next_deadlines');
    expect(nextDeadlinesTool.readOnly).toBe(true);
  });
});
