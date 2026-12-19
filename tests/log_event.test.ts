import { describe, expect, it } from 'vitest';
import { addOpportunityTool } from '../src/tools/opportunities.js';
import { logEventTool } from '../src/tools/events.js';
import { getStatusTool } from '../src/tools/status.js';
import { callTool, ctxAt, memoryDb, TEST_CTX, TEST_NOW } from './helpers.js';

type Db = ReturnType<typeof memoryDb>;

const LOG_NOW = '2026-03-12T09:00:00.000Z';
const LOG_CTX = ctxAt(LOG_NOW); // today = 2026-03-12

const base = {
  title: 'Global Futures Scholarship',
  type: 'scholarship',
  source_url: 'https://example.org/scholarships/global-futures',
  deadline: '2026-03-24',
  status: 'preparing',
  documents: [
    { name: 'CV', status: 'needed' },
    { name: 'Transcript', status: 'drafting' },
  ],
  referees: [
    { name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-01' },
    { name: 'Prof. Ben Sample', status: 'not_asked' },
  ],
} as const;

function fixture(db: Db, extra: Record<string, unknown> = {}): number {
  const res = callTool(addOpportunityTool, db, { ...base, ...extra }, TEST_CTX);
  if (res.isError) throw new Error(`fixture failed: ${res.body.summary}`);
  return res.body.id as number;
}

function count(db: Db, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function opp(db: Db, id: number) {
  return db.prepare('SELECT status, updated_at FROM opportunities WHERE id = ?').get(id) as {
    status: string;
    updated_at: string;
  };
}

function docs(db: Db, id: number) {
  return db.prepare('SELECT name, status FROM documents WHERE opportunity_id = ? ORDER BY id').all(id);
}

function refs(db: Db, id: number) {
  return db.prepare('SELECT name, status, asked_at FROM referees WHERE opportunity_id = ? ORDER BY id').all(id);
}

function log(db: Db, args: Record<string, unknown>, ctx = LOG_CTX) {
  return callTool(logEventTool, db, args, ctx);
}

describe('log_event — note', () => {
  it('logs a free-text note without changing opportunity state', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body, isError } = log(db, { opportunity: id, type: 'note', note: '  Called admissions office  ' });

    expect(isError).toBe(false);
    expect(body).toEqual({
      summary: 'Logged note on #1 "Global Futures Scholarship": "Called admissions office".',
      dry_run: false,
      opportunity: { id, title: 'Global Futures Scholarship' },
      changes: [{ kind: 'note' }],
      event: { type: 'note', note: 'Called admissions office', created_at: LOG_NOW },
    });
    expect(count(db, 'events')).toBe(2);
    expect(opp(db, id)).toEqual({ status: 'preparing', updated_at: TEST_NOW });

    const status = callTool(getStatusTool, db, { opportunity: id }, LOG_CTX).body;
    expect(status.last_event).toEqual({ type: 'note', note: 'Called admissions office', created_at: LOG_NOW });
    db.close();
  });

  it('supports dry_run for notes', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body, isError } = log(db, { opportunity: id, type: 'note', note: 'Not saved yet', dry_run: true });

    expect(isError).toBe(false);
    expect(body.dry_run).toBe(true);
    expect(body.summary).toBe('Dry run: would log note on #1 "Global Futures Scholarship": "Not saved yet".');
    expect(body.event).toEqual({ type: 'note', note: 'Not saved yet', created_at: LOG_NOW });
    expect(count(db, 'events')).toBe(1);
    db.close();
  });

  it('truncates very long notes only in the summary, not in the stored event', () => {
    const db = memoryDb();
    const id = fixture(db);
    const long = 'x'.repeat(200);
    const { body } = log(db, { opportunity: id, type: 'note', note: long });
    expect(body.summary.length).toBeLessThan(220);
    expect(body.summary).toContain('...');
    expect(body.event.note).toBe(long);
    db.close();
  });

  it('rejects a note event without a note, or with unrelated payload fields', () => {
    const db = memoryDb();
    const id = fixture(db);
    const missing = log(db, { opportunity: id, type: 'note' });
    expect(missing.isError).toBe(true);
    expect(missing.body.summary).toContain('requires a non-empty "note"');

    const empty = log(db, { opportunity: id, type: 'note', note: '   ' });
    expect(empty.isError).toBe(true);
    expect(empty.body.error.code).toBe('invalid_input');

    const nullNote = log(db, { opportunity: id, type: 'note', note: null });
    expect(nullNote.isError).toBe(true);

    const withStatus = log(db, { opportunity: id, type: 'note', note: 'hi', status: 'submitted' });
    expect(withStatus.isError).toBe(true);
    expect(withStatus.body.summary).toContain('type "note" does not accept "status"');
    expect(withStatus.body.summary).toContain('use type "status_change"');
    expect(count(db, 'events')).toBe(1);
    db.close();
  });
});

describe('log_event — status_change', () => {
  it('updates the opportunity status and records what changed', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body, isError } = log(db, { opportunity: id, type: 'status_change', status: 'submitted' });

    expect(isError).toBe(false);
    expect(body).toEqual({
      summary: 'Updated #1 "Global Futures Scholarship": status preparing -> submitted.',
      dry_run: false,
      opportunity: { id, title: 'Global Futures Scholarship' },
      changes: [{ kind: 'status', from: 'preparing', to: 'submitted', changed: true }],
      status: 'submitted',
      previous_status: 'preparing',
      event: { type: 'status_change', note: 'status preparing -> submitted', created_at: LOG_NOW },
    });
    expect(opp(db, id)).toEqual({ status: 'submitted', updated_at: LOG_NOW });
    const last = db.prepare('SELECT opportunity_id, type, note, created_at FROM events ORDER BY id DESC LIMIT 1').get();
    expect(last).toEqual({ opportunity_id: id, type: 'status_change', note: 'status preparing -> submitted', created_at: LOG_NOW });
    expect(callTool(getStatusTool, db, { opportunity: id }, LOG_CTX).body.opportunity.status).toBe('submitted');
    db.close();
  });

  it('keeps a custom note alongside the automatic change description', () => {
    const db = memoryDb();
    const id = fixture(db);
    log(db, { opportunity: id, type: 'status_change', status: 'submitted' });
    const { body } = log(db, { opportunity: id, type: 'status_change', status: 'waiting', note: 'Interview done' });
    expect(body.summary).toBe('Updated #1 "Global Futures Scholarship": status submitted -> waiting.');
    expect(body.event.note).toBe('Interview done [status submitted -> waiting]');
    expect(opp(db, id).status).toBe('waiting');
    db.close();
  });

  it('logs the event but changes nothing when the status is already the requested one', () => {
    const db = memoryDb();
    const id = fixture(db);
    log(db, { opportunity: id, type: 'status_change', status: 'submitted' });
    const before = opp(db, id);

    const later = ctxAt('2026-03-13T10:00:00Z');
    const { body, isError } = log(db, { opportunity: id, type: 'status_change', status: 'submitted' }, later);

    expect(isError).toBe(false);
    expect(body.summary).toBe('No state change: #1 "Global Futures Scholarship" is already submitted; event logged.');
    expect(body.changes).toEqual([{ kind: 'status', from: 'submitted', to: 'submitted', changed: false }]);
    expect(body.event).toEqual({ type: 'status_change', note: 'status unchanged (submitted)', created_at: '2026-03-13T10:00:00.000Z' });
    expect(opp(db, id)).toEqual(before); // updated_at not bumped
    expect(count(db, 'events')).toBe(3);
    db.close();
  });

  it('supports dry_run without changing status, updated_at or events', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body, isError } = log(db, { opportunity: id, type: 'status_change', status: 'accepted', note: 'Offer!', dry_run: true });

    expect(isError).toBe(false);
    expect(body.summary).toBe('Dry run: would update #1 "Global Futures Scholarship": status preparing -> accepted.');
    expect(body.dry_run).toBe(true);
    expect(body.status).toBe('accepted');
    expect(body.event.note).toBe('Offer! [status preparing -> accepted]');
    expect(opp(db, id)).toEqual({ status: 'preparing', updated_at: TEST_NOW });
    expect(count(db, 'events')).toBe(1);
    db.close();
  });

  it('accepts every documented status value', () => {
    const db = memoryDb();
    const id = fixture(db);
    for (const status of ['saved', 'preparing', 'submitted', 'waiting', 'rejected', 'accepted']) {
      const { isError } = log(db, { opportunity: id, type: 'status_change', status, dry_run: true });
      expect(isError, status).toBe(false);
    }
    db.close();
  });

  it('requires status and rejects payloads from other event types', () => {
    const db = memoryDb();
    const id = fixture(db);
    const missing = log(db, { opportunity: id, type: 'status_change' });
    expect(missing.isError).toBe(true);
    expect(missing.body.summary).toContain('type "status_change" requires "status"');

    const wrongPayload = log(db, {
      opportunity: id,
      type: 'status_change',
      status: 'submitted',
      document: { name: 'CV', status: 'ready' },
    });
    expect(wrongPayload.isError).toBe(true);
    expect(wrongPayload.body.summary).toContain('type "status_change" does not accept "document"');
    expect(wrongPayload.body.summary).toContain('use type "document_update"');

    const badStatus = log(db, { opportunity: id, type: 'status_change', status: 'offered' });
    expect(badStatus.isError).toBe(true);
    expect(badStatus.body.error.code).toBe('invalid_input');

    expect(opp(db, id).status).toBe('preparing');
    expect(count(db, 'events')).toBe(1);
    db.close();
  });
});

describe('log_event — document_update', () => {
  it('updates an existing document, matching its name case-insensitively and keeping the stored spelling', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body, isError } = log(db, {
      opportunity: id,
      type: 'document_update',
      document: { name: 'cv', status: 'ready' },
    });

    expect(isError).toBe(false);
    expect(body).toEqual({
      summary: 'Updated document "CV" on #1 "Global Futures Scholarship": needed -> ready.',
      dry_run: false,
      opportunity: { id, title: 'Global Futures Scholarship' },
      changes: [{ kind: 'document', action: 'updated', name: 'CV', from: 'needed', to: 'ready' }],
      document: { name: 'CV', status: 'ready' },
      event: { type: 'document_update', note: 'document "CV": needed -> ready', created_at: LOG_NOW },
    });
    expect(docs(db, id)).toEqual([
      { name: 'CV', status: 'ready' },
      { name: 'Transcript', status: 'drafting' },
    ]);
    expect(opp(db, id)).toEqual({ status: 'preparing', updated_at: LOG_NOW });
    db.close();
  });

  it('creates a document that does not exist yet', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body, isError } = log(db, {
      opportunity: id,
      type: 'document_update',
      document: { name: 'Portfolio', status: 'needed' },
    });

    expect(isError).toBe(false);
    expect(body.summary).toBe('Added document "Portfolio" (needed) to #1 "Global Futures Scholarship".');
    expect(body.changes).toEqual([{ kind: 'document', action: 'created', name: 'Portfolio', from: null, to: 'needed' }]);
    expect(body.document).toEqual({ name: 'Portfolio', status: 'needed' });
    expect(body.event.note).toBe('document "Portfolio" added (needed)');
    expect(docs(db, id)).toHaveLength(3);
    expect(opp(db, id).updated_at).toBe(LOG_NOW);
    db.close();
  });

  it('logs an event but makes no state change when the document already has that status', () => {
    const db = memoryDb();
    const id = fixture(db);
    log(db, { opportunity: id, type: 'document_update', document: { name: 'CV', status: 'ready' } });
    const before = opp(db, id);

    const later = ctxAt('2026-03-13T10:00:00Z');
    const { body, isError } = log(
      db,
      { opportunity: id, type: 'document_update', document: { name: 'CV', status: 'ready' } },
      later,
    );

    expect(isError).toBe(false);
    expect(body.summary).toBe('No state change: document "CV" on #1 "Global Futures Scholarship" is already ready; event logged.');
    expect(body.changes).toEqual([{ kind: 'document', action: 'unchanged', name: 'CV', from: 'ready', to: 'ready' }]);
    expect(body.event.note).toBe('document "CV" unchanged (ready)');
    expect(opp(db, id)).toEqual(before);
    db.close();
  });

  it('appends an optional note to the automatic event description', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body } = log(db, {
      opportunity: id,
      type: 'document_update',
      note: 'Uploaded revised file',
      document: { name: 'CV', status: 'ready' },
    });
    expect(body.event.note).toBe('Uploaded revised file [document "CV": needed -> ready]');
    expect(body.summary).toBe('Updated document "CV" on #1 "Global Futures Scholarship": needed -> ready.');
    db.close();
  });

  it('supports dry_run for updates and creations', () => {
    const db = memoryDb();
    const id = fixture(db);
    const update = log(db, {
      opportunity: id,
      type: 'document_update',
      document: { name: 'CV', status: 'ready' },
      dry_run: true,
    });
    expect(update.body.summary).toBe('Dry run: would update document "CV" on #1 "Global Futures Scholarship": needed -> ready.');
    expect(update.body.document).toEqual({ name: 'CV', status: 'ready' });

    const create = log(db, {
      opportunity: id,
      type: 'document_update',
      document: { name: 'Portfolio', status: 'drafting' },
      dry_run: true,
    });
    expect(create.body.summary).toBe('Dry run: would add document "Portfolio" (drafting) to #1 "Global Futures Scholarship".');

    expect(docs(db, id)).toEqual([
      { name: 'CV', status: 'needed' },
      { name: 'Transcript', status: 'drafting' },
    ]);
    expect(count(db, 'events')).toBe(1);
    expect(opp(db, id).updated_at).toBe(TEST_NOW);
    db.close();
  });

  it('requires a valid document payload and rejects other payload fields', () => {
    const db = memoryDb();
    const id = fixture(db);
    const missing = log(db, { opportunity: id, type: 'document_update', note: 'no payload' });
    expect(missing.isError).toBe(true);
    expect(missing.body.summary).toContain('requires "document"');

    const noStatus = log(db, { opportunity: id, type: 'document_update', document: { name: 'CV' } });
    expect(noStatus.isError).toBe(true);
    const badStatus = log(db, { opportunity: id, type: 'document_update', document: { name: 'CV', status: 'done' } });
    expect(badStatus.isError).toBe(true);
    const emptyName = log(db, { opportunity: id, type: 'document_update', document: { name: ' ', status: 'ready' } });
    expect(emptyName.isError).toBe(true);
    const wrongPayload = log(db, {
      opportunity: id,
      type: 'document_update',
      document: { name: 'CV', status: 'ready' },
      status: 'submitted',
    });
    expect(wrongPayload.isError).toBe(true);
    expect(wrongPayload.body.summary).toContain('does not accept "status"');

    expect(count(db, 'events')).toBe(1);
    db.close();
  });
});

describe('log_event — referee_update', () => {
  it('moves a not_asked referee to asked and records today as asked_at', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body, isError } = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Prof. Ben Sample', status: 'asked' },
    });

    expect(isError).toBe(false);
    expect(body).toEqual({
      summary: 'Updated referee "Prof. Ben Sample" on #1 "Global Futures Scholarship": not_asked -> asked, asked_at unknown -> 2026-03-12.',
      dry_run: false,
      opportunity: { id, title: 'Global Futures Scholarship' },
      changes: [
        {
          kind: 'referee',
          action: 'updated',
          name: 'Prof. Ben Sample',
          from: { status: 'not_asked', asked_at: null },
          to: { status: 'asked', asked_at: '2026-03-12' },
        },
      ],
      referee: { name: 'Prof. Ben Sample', status: 'asked', asked_at: '2026-03-12' },
      event: {
        type: 'referee_update',
        note: 'referee "Prof. Ben Sample": not_asked -> asked, asked_at unknown -> 2026-03-12',
        created_at: LOG_NOW,
      },
    });
    expect(refs(db, id)).toEqual([
      { name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-01' },
      { name: 'Prof. Ben Sample', status: 'asked', asked_at: '2026-03-12' },
    ]);
    expect(opp(db, id).updated_at).toBe(LOG_NOW);
    db.close();
  });

  it('keeps the existing asked_at when only the status advances', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body } = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'dr. ada example', status: 'confirmed' },
    });

    expect(body.summary).toBe(
      'Updated referee "Dr. Ada Example" on #1 "Global Futures Scholarship": asked -> confirmed (asked_at 2026-03-01).',
    );
    expect(body.referee).toEqual({ name: 'Dr. Ada Example', status: 'confirmed', asked_at: '2026-03-01' });
    expect(body.changes).toEqual([
      {
        kind: 'referee',
        action: 'updated',
        name: 'Dr. Ada Example',
        from: { status: 'asked', asked_at: '2026-03-01' },
        to: { status: 'confirmed', asked_at: '2026-03-01' },
      },
    ]);
    expect(body.event.note).toBe('referee "Dr. Ada Example": asked -> confirmed (asked_at 2026-03-01)');
    expect(refs(db, id)[0]).toEqual({ name: 'Dr. Ada Example', status: 'confirmed', asked_at: '2026-03-01' });

    const submitted = log(db, { opportunity: id, type: 'referee_update', referee: { name: 'Dr. Ada Example', status: 'submitted' } });
    expect(submitted.body.referee).toEqual({ name: 'Dr. Ada Example', status: 'submitted', asked_at: '2026-03-01' });
    db.close();
  });

  it('never invents an ask date when one was never recorded', () => {
    const db = memoryDb();
    const id = fixture(db, {
      referees: [{ name: 'Dr. No Date', status: 'asked' }],
      documents: [],
    });
    const { body } = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Dr. No Date', status: 'confirmed' },
    });
    expect(body.referee).toEqual({ name: 'Dr. No Date', status: 'confirmed', asked_at: null });
    expect(body.summary).toBe(
      'Updated referee "Dr. No Date" on #1 "Global Futures Scholarship": asked -> confirmed (asked_at unknown).',
    );
    expect(refs(db, id)).toEqual([{ name: 'Dr. No Date', status: 'confirmed', asked_at: null }]);
    db.close();
  });

  it('applies an explicit asked_at, and clears it when the referee goes back to not_asked', () => {
    const db = memoryDb();
    const id = fixture(db);
    const corrected = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Dr. Ada Example', status: 'submitted', asked_at: '2026-02-15' },
    });
    expect(corrected.body.summary).toBe(
      'Updated referee "Dr. Ada Example" on #1 "Global Futures Scholarship": asked -> submitted, asked_at 2026-03-01 -> 2026-02-15.',
    );
    expect(corrected.body.referee).toEqual({ name: 'Dr. Ada Example', status: 'submitted', asked_at: '2026-02-15' });

    const cleared = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Dr. Ada Example', status: 'asked', asked_at: null },
    });
    expect(cleared.body.summary).toBe(
      'Updated referee "Dr. Ada Example" on #1 "Global Futures Scholarship": submitted -> asked, asked_at 2026-02-15 -> unknown.',
    );
    expect(cleared.body.referee.asked_at).toBeNull();

    const reverted = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Dr. Ada Example', status: 'not_asked' },
    });
    expect(reverted.body.referee).toEqual({ name: 'Dr. Ada Example', status: 'not_asked', asked_at: null });
    db.close();
  });

  it('creates a referee that was not tracked yet', () => {
    const db = memoryDb();
    const id = fixture(db);
    const asked = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Dr. New Referee', status: 'asked' },
    });
    expect(asked.body.summary).toBe(
      'Added referee "Dr. New Referee" (asked, asked_at 2026-03-12) to #1 "Global Futures Scholarship".',
    );
    expect(asked.body.changes).toEqual([
      { kind: 'referee', action: 'created', name: 'Dr. New Referee', from: null, to: { status: 'asked', asked_at: '2026-03-12' } },
    ]);

    const notAsked = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Dr. Later', status: 'not_asked' },
    });
    expect(notAsked.body.summary).toBe(
      'Added referee "Dr. Later" (not_asked, asked_at unknown) to #1 "Global Futures Scholarship".',
    );
    expect(notAsked.body.referee).toEqual({ name: 'Dr. Later', status: 'not_asked', asked_at: null });
    expect(count(db, 'referees')).toBe(4);
    db.close();
  });

  it('logs an event but makes no state change when nothing differs', () => {
    const db = memoryDb();
    const id = fixture(db);
    const before = opp(db, id);
    const later = ctxAt('2026-03-13T10:00:00Z');
    const { body, isError } = log(
      db,
      { opportunity: id, type: 'referee_update', referee: { name: 'Dr. Ada Example', status: 'asked' } },
      later,
    );
    expect(isError).toBe(false);
    expect(body.summary).toBe(
      'No state change: referee "Dr. Ada Example" on #1 "Global Futures Scholarship" is already asked (asked_at 2026-03-01); event logged.',
    );
    expect(body.changes[0].action).toBe('unchanged');
    expect(opp(db, id)).toEqual(before);
    expect(count(db, 'events')).toBe(2);
    db.close();
  });

  it('rejects non-null asked_at with not_asked, and future asked_at dates', () => {
    const db = memoryDb();
    const id = fixture(db);
    const conflict = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Dr. Ada Example', status: 'not_asked', asked_at: '2026-03-01' },
    });
    expect(conflict.isError).toBe(true);
    expect(conflict.body.summary).toContain('asked_at must be null when status is not_asked');

    const future = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Dr. Ada Example', status: 'confirmed', asked_at: '2026-03-13' },
    });
    expect(future.isError).toBe(true);
    expect(future.body.summary).toBe('referee "Dr. Ada Example": asked_at 2026-03-13 is in the future (today is 2026-03-12).');

    // the same future date is valid when the injected clock has moved past it
    const later = log(
      db,
      { opportunity: id, type: 'referee_update', referee: { name: 'Dr. Ada Example', status: 'confirmed', asked_at: '2026-03-13' }, dry_run: true },
      ctxAt('2026-03-14T09:00:00Z'),
    );
    expect(later.isError).toBe(false);

    expect(refs(db, id)[0]).toEqual({ name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-01' });
    expect(count(db, 'events')).toBe(1);
    db.close();
  });

  it('supports dry_run without writing referee, event or updated_at', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body, isError } = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Prof. Ben Sample', status: 'confirmed' },
      dry_run: true,
    });
    expect(isError).toBe(false);
    expect(body.summary).toBe(
      'Dry run: would update referee "Prof. Ben Sample" on #1 "Global Futures Scholarship": not_asked -> confirmed, asked_at unknown -> 2026-03-12.',
    );
    expect(body.referee).toEqual({ name: 'Prof. Ben Sample', status: 'confirmed', asked_at: '2026-03-12' });
    expect(refs(db, id)[1]).toEqual({ name: 'Prof. Ben Sample', status: 'not_asked', asked_at: null });
    expect(count(db, 'events')).toBe(1);
    expect(opp(db, id).updated_at).toBe(TEST_NOW);
    db.close();
  });

  it('requires a valid referee payload and rejects other payload fields', () => {
    const db = memoryDb();
    const id = fixture(db);
    expect(log(db, { opportunity: id, type: 'referee_update' }).body.summary).toContain('requires "referee"');
    expect(log(db, { opportunity: id, type: 'referee_update', referee: { name: 'Dr. A' } }).isError).toBe(true);
    expect(log(db, { opportunity: id, type: 'referee_update', referee: { status: 'asked' } }).isError).toBe(true);
    expect(log(db, { opportunity: id, type: 'referee_update', referee: { name: 'Dr. A', status: 'done' } }).isError).toBe(true);
    const wrong = log(db, {
      opportunity: id,
      type: 'referee_update',
      referee: { name: 'Dr. A', status: 'asked' },
      status: 'waiting',
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.body.summary).toContain('does not accept "status"');
    expect(count(db, 'events')).toBe(1);
    db.close();
  });
});

describe('log_event — submission', () => {
  it('records a submission and moves preparing -> submitted', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body, isError } = log(db, {
      opportunity: id,
      type: 'submission',
      submission: { cv_version: 'cv-3', sop_version: 'sop-2', submitted_at: '2026-03-11' },
    });

    expect(isError).toBe(false);
    expect(body).toEqual({
      summary:
        'Logged submission for #1 "Global Futures Scholarship" (cv cv-3, sop sop-2, submitted 2026-03-11); status preparing -> submitted.',
      dry_run: false,
      opportunity: { id, title: 'Global Futures Scholarship' },
      changes: [
        { kind: 'status', from: 'preparing', to: 'submitted', changed: true },
        { kind: 'submission', action: 'recorded', cv_version: 'cv-3', sop_version: 'sop-2', submitted_at: '2026-03-11' },
      ],
      status: 'submitted',
      previous_status: 'preparing',
      submission: { cv_version: 'cv-3', sop_version: 'sop-2', submitted_at: '2026-03-11' },
      event: {
        type: 'submission',
        note: 'submission 2026-03-11 (cv cv-3, sop sop-2), status preparing -> submitted',
        created_at: LOG_NOW,
      },
    });
    expect(opp(db, id)).toEqual({ status: 'submitted', updated_at: LOG_NOW });
    expect(db.prepare('SELECT opportunity_id, cv_version, sop_version, submitted_at FROM submissions').all()).toEqual([
      { opportunity_id: id, cv_version: 'cv-3', sop_version: 'sop-2', submitted_at: '2026-03-11' },
    ]);
    const status = callTool(getStatusTool, db, { opportunity: id }, LOG_CTX).body;
    expect(status.opportunity.status).toBe('submitted');
    expect(status.last_submission).toEqual({ cv_version: 'cv-3', sop_version: 'sop-2', submitted_at: '2026-03-11' });
    expect(status.last_event.type).toBe('submission');
    db.close();
  });

  it('defaults submitted_at to today and versions to unknown when the submission payload is omitted', () => {
    const db = memoryDb();
    const id = fixture(db, { title: 'Saved one', status: 'saved', documents: [], referees: [] });
    const { body, isError } = log(db, { opportunity: id, type: 'submission' });

    expect(isError).toBe(false);
    expect(body.summary).toBe(
      'Logged submission for #1 "Saved one" (cv unknown, sop unknown, submitted 2026-03-12); status saved -> submitted.',
    );
    expect(body.submission).toEqual({ cv_version: null, sop_version: null, submitted_at: '2026-03-12' });
    expect(body.status).toBe('submitted');
    expect(body.event.note).toBe('submission 2026-03-12 (cv unknown, sop unknown), status saved -> submitted');
    expect(opp(db, id).status).toBe('submitted');
    db.close();
  });

  it('records the submission but leaves status untouched when it is no longer saved/preparing', () => {
    for (const status of ['waiting', 'submitted', 'rejected', 'accepted']) {
      const db = memoryDb();
      const id = fixture(db, { status, documents: [], referees: [] });
      const { body, isError } = log(db, {
        opportunity: id,
        type: 'submission',
        submission: { cv_version: 'cv-4' },
      });
      expect(isError, status).toBe(false);
      expect(body.status, status).toBe(status);
      expect(body.previous_status, status).toBe(status);
      expect(body.summary, status).toBe(
        `Logged submission for #1 "Global Futures Scholarship" (cv cv-4, sop unknown, submitted 2026-03-12); status unchanged (${status}).`,
      );
      expect(body.changes, status).toEqual([
        { kind: 'submission', action: 'recorded', cv_version: 'cv-4', sop_version: null, submitted_at: '2026-03-12' },
      ]);
      expect(body.event.note, status).toBe(`submission 2026-03-12 (cv cv-4, sop unknown)`);
      expect(opp(db, id).status, status).toBe(status);
      expect(count(db, 'submissions')).toBe(1);
      db.close();
    }
  });

  it('appends an optional note and keeps every submission as history', () => {
    const db = memoryDb();
    const id = fixture(db);
    log(db, {
      opportunity: id,
      type: 'submission',
      note: 'Final upload',
      submission: { cv_version: 'cv-1', sop_version: 'sop-1', submitted_at: '2026-03-11' },
    });
    const second = log(db, {
      opportunity: id,
      type: 'submission',
      submission: { cv_version: 'cv-2', sop_version: 'sop-2', submitted_at: '2026-03-12' },
    });
    expect(second.body.event.note).toBe('submission 2026-03-12 (cv cv-2, sop sop-2)');
    const rows = db.prepare('SELECT cv_version, sop_version, submitted_at FROM submissions ORDER BY id').all();
    expect(rows).toEqual([
      { cv_version: 'cv-1', sop_version: 'sop-1', submitted_at: '2026-03-11' },
      { cv_version: 'cv-2', sop_version: 'sop-2', submitted_at: '2026-03-12' },
    ]);
    const firstEvent = db.prepare("SELECT note FROM events WHERE type = 'submission' ORDER BY id LIMIT 1").get() as { note: string };
    expect(firstEvent.note).toBe('Final upload [submission 2026-03-11 (cv cv-1, sop sop-1), status preparing -> submitted]');
    expect(callTool(getStatusTool, db, { opportunity: id }, LOG_CTX).body.last_submission).toEqual({
      cv_version: 'cv-2',
      sop_version: 'sop-2',
      submitted_at: '2026-03-12',
    });
    db.close();
  });

  it('rejects a future submitted_at and invalid dates, writing nothing', () => {
    const db = memoryDb();
    const id = fixture(db);
    const future = log(db, {
      opportunity: id,
      type: 'submission',
      submission: { submitted_at: '2026-03-13' },
    });
    expect(future.isError).toBe(true);
    expect(future.body.summary).toBe('submission.submitted_at 2026-03-13 is in the future (today is 2026-03-12).');

    const badDate = log(db, { opportunity: id, type: 'submission', submission: { submitted_at: '2026-02-30' } });
    expect(badDate.isError).toBe(true);
    expect(badDate.body.error.code).toBe('invalid_input');

    expect(count(db, 'submissions')).toBe(0);
    expect(opp(db, id)).toEqual({ status: 'preparing', updated_at: TEST_NOW });
    expect(count(db, 'events')).toBe(1);
    db.close();
  });

  it('supports dry_run without inserting a submission or changing status', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { body, isError } = log(db, {
      opportunity: id,
      type: 'submission',
      submission: { cv_version: 'cv-3', sop_version: 'sop-2', submitted_at: '2026-03-11' },
      dry_run: true,
    });
    expect(isError).toBe(false);
    expect(body.dry_run).toBe(true);
    expect(body.summary).toBe(
      'Dry run: would log submission for #1 "Global Futures Scholarship" (cv cv-3, sop sop-2, submitted 2026-03-11); status preparing -> submitted.',
    );
    expect(body.status).toBe('submitted');
    expect(body.event.type).toBe('submission');
    expect(count(db, 'submissions')).toBe(0);
    expect(opp(db, id)).toEqual({ status: 'preparing', updated_at: TEST_NOW });
    expect(count(db, 'events')).toBe(1);
    db.close();
  });

  it('rejects unrelated payload fields on a submission', () => {
    const db = memoryDb();
    const id = fixture(db);
    const wrong = log(db, { opportunity: id, type: 'submission', document: { name: 'CV', status: 'ready' } });
    expect(wrong.isError).toBe(true);
    expect(wrong.body.summary).toContain('type "submission" does not accept "document"');
    expect(log(db, { opportunity: id, type: 'submission', submission: { cv_version: '' } }).isError).toBe(true);
    expect(count(db, 'submissions')).toBe(0);
    db.close();
  });
});

describe('log_event — shared validation and resolution', () => {
  it('resolves the opportunity by title and by unique substring', () => {
    const db = memoryDb();
    const id = fixture(db);
    for (const ref of ['global futures scholarship', 'Futures', String(id)]) {
      const { body, isError } = log(db, { opportunity: ref, type: 'note', note: `via ${ref}`, dry_run: true });
      expect(isError, ref).toBe(false);
      expect(body.opportunity).toEqual({ id, title: 'Global Futures Scholarship' });
    }
    db.close();
  });

  it('reports not_found and ambiguous references without writing anything, even for dry_run', () => {
    const db = memoryDb();
    fixture(db);
    fixture(db, { title: 'Global Futures Fellowship' });

    const missing = log(db, { opportunity: 99, type: 'note', note: 'x' });
    expect(missing.isError).toBe(true);
    expect(missing.body.error.code).toBe('not_found');

    const ambiguous = log(db, { opportunity: 'Global Futures', type: 'note', note: 'x', dry_run: true });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.body.error.code).toBe('ambiguous');
    expect(ambiguous.body.error.candidates).toHaveLength(2);

    expect(count(db, 'events')).toBe(2);
    db.close();
  });

  it('rejects unknown event types, missing references and unexpected fields', () => {
    const db = memoryDb();
    const id = fixture(db);
    const cases: Array<Record<string, unknown>> = [
      { opportunity: id, type: 'deleted' },
      { type: 'note', note: 'no opportunity' },
      { opportunity: 0, type: 'note', note: 'zero id' },
      { opportunity: id, type: 'note', note: 'x', dryRun: true },
      { opportunity: id, type: 'status_change', status: 'submitted', extra: 1 },
    ];
    for (const args of cases) {
      const { isError, body } = log(db, args);
      expect(isError, JSON.stringify(args)).toBe(true);
      expect(body.error.code).toBe('invalid_input');
    }
    expect(count(db, 'events')).toBe(1);
    db.close();
  });

  it('returns compact JSON with a one-line summary and is declared as a write tool', () => {
    const db = memoryDb();
    const id = fixture(db);
    const { result, body } = log(db, { opportunity: id, type: 'note', note: 'line one\nline two' });
    expect(result.content).toHaveLength(1);
    expect(result.content[0]!.text).not.toContain('\n');
    expect(Object.keys(body)).toEqual(['summary', 'dry_run', 'opportunity', 'changes', 'event']);
    expect(logEventTool.name).toBe('log_event');
    expect(logEventTool.readOnly).toBe(false);
    db.close();
  });
});
