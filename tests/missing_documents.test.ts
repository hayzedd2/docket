import { describe, expect, it } from 'vitest';
import { addOpportunityTool } from '../src/tools/opportunities.js';
import { missingDocumentsTool } from '../src/tools/documents.js';
import { callTool, ctxAt, memoryDb } from './helpers.js';

type Db = ReturnType<typeof memoryDb>;

function addScholarship(db: Db, extra: Record<string, unknown> = {}, title = 'Global Futures Scholarship'): number {
  const { body, isError } = callTool(addOpportunityTool, db, {
    title,
    type: 'scholarship',
    source_url: 'https://example.org/scholarships/global-futures',
    documents: [
      { name: 'CV', status: 'ready' },
      { name: 'Transcript', status: 'drafting' },
      { name: 'Statement of Purpose', status: 'needed' },
    ],
    referees: [
      { name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-01' },
      { name: 'Prof. Ben Sample', status: 'confirmed', asked_at: '2026-02-20' },
      { name: 'Dr. Cleo Test', status: 'submitted', asked_at: '2026-01-15' },
      { name: 'Dr. Dan Pending', status: 'not_asked' },
    ],
    ...extra,
  });
  if (isError) throw new Error(body.summary);
  return body.id as number;
}

describe('missing_documents', () => {
  it('lists only documents not ready and referees not submitted, with server-computed waiting days', () => {
    const db = memoryDb();
    const id = addScholarship(db);

    const { body, isError } = callTool(missingDocumentsTool, db, { opportunity: id });

    expect(isError).toBe(false);
    expect(body).toEqual({
      summary:
        '"Global Futures Scholarship" still needs 2 documents (Transcript: drafting, Statement of Purpose: needed) and 3 referees (Dr. Ada Example: asked 9 days ago; Prof. Ben Sample: confirmed (asked 18 days ago); Dr. Dan Pending: not asked).',
      opportunity: { id, title: 'Global Futures Scholarship' },
      documents: [
        { name: 'Transcript', status: 'drafting' },
        { name: 'Statement of Purpose', status: 'needed' },
      ],
      referees: [
        { name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-01', days_waiting: 9 },
        { name: 'Prof. Ben Sample', status: 'confirmed', asked_at: '2026-02-20', days_waiting: 18 },
        { name: 'Dr. Dan Pending', status: 'not_asked', asked_at: null, days_waiting: null },
      ],
      counts: { documents_missing: 2, documents_ready: 1, referees_missing: 3, referees_submitted: 1 },
    });
    db.close();
  });

  it('returns empty lists when everything tracked is ready or submitted', () => {
    const db = memoryDb();
    const id = addScholarship(db, {
      documents: [
        { name: 'CV', status: 'ready' },
        { name: 'Transcript', status: 'ready' },
      ],
      referees: [{ name: 'Dr. Ada Example', status: 'submitted', asked_at: '2026-01-10' }],
    });

    const { body } = callTool(missingDocumentsTool, db, { opportunity: id });

    expect(body.documents).toEqual([]);
    expect(body.referees).toEqual([]);
    expect(body.counts).toEqual({ documents_missing: 0, documents_ready: 2, referees_missing: 0, referees_submitted: 1 });
    expect(body.summary).toBe('Nothing missing for "Global Futures Scholarship": 2/2 documents ready, 1/1 referees submitted.');
    db.close();
  });

  it('does not claim everything is ready when no documents or referees are tracked', () => {
    const db = memoryDb();
    const id = addScholarship(db, { documents: [], referees: [] });

    const { body } = callTool(missingDocumentsTool, db, { opportunity: id });

    expect(body.documents).toEqual([]);
    expect(body.referees).toEqual([]);
    expect(body.counts).toEqual({ documents_missing: 0, documents_ready: 0, referees_missing: 0, referees_submitted: 0 });
    expect(body.summary).toContain('Nothing missing');
    expect(body.summary).toContain('no documents or referees are tracked yet');
    db.close();
  });

  it('handles only documents missing, or only referees missing', () => {
    const db = memoryDb();
    const docsOnly = addScholarship(
      db,
      { referees: [], documents: [{ name: 'CV', status: 'needed' }] },
      'Docs only',
    );
    const docsBody = callTool(missingDocumentsTool, db, { opportunity: docsOnly }).body;
    expect(docsBody.summary).toBe('"Docs only" still needs 1 document (CV: needed).');
    expect(docsBody.referees).toEqual([]);

    const refsOnly = addScholarship(
      db,
      { documents: [{ name: 'CV', status: 'ready' }], referees: [{ name: 'Dr. Ada Example', status: 'not_asked' }] },
      'Refs only',
    );
    const refsBody = callTool(missingDocumentsTool, db, { opportunity: refsOnly }).body;
    expect(refsBody.summary).toBe('"Refs only" still needs 1 referee (Dr. Ada Example: not asked).');
    expect(refsBody.documents).toEqual([]);
    db.close();
  });

  it('computes days_waiting from the injected clock and handles asked today or unknown ask date', () => {
    const db = memoryDb();
    const id = addScholarship(db, {
      documents: [],
      referees: [
        { name: 'Asked today', status: 'asked', asked_at: '2026-03-10' },
        { name: 'Date unknown', status: 'asked' },
      ],
    });

    const { body } = callTool(missingDocumentsTool, db, { opportunity: id });
    expect(body.referees).toEqual([
      { name: 'Asked today', status: 'asked', asked_at: '2026-03-10', days_waiting: 0 },
      { name: 'Date unknown', status: 'asked', asked_at: null, days_waiting: null },
    ]);
    expect(body.summary).toContain('Asked today: asked today');
    expect(body.summary).toContain('Date unknown: asked, date unknown');

    const later = callTool(missingDocumentsTool, db, { opportunity: id }, ctxAt('2026-03-25')).body;
    expect(later.referees[0].days_waiting).toBe(15);
    expect(later.summary).toContain('Asked today: asked 15 days ago');
    db.close();
  });

  it('resolves the opportunity by numeric string, exact title, or unique substring (case-insensitive)', () => {
    const db = memoryDb();
    const id = addScholarship(db);

    for (const ref of [String(id), 'global futures scholarship', 'Futures', '  futures  ']) {
      const { body, isError } = callTool(missingDocumentsTool, db, { opportunity: ref });
      expect(isError, ref).toBe(false);
      expect(body.opportunity).toEqual({ id, title: 'Global Futures Scholarship' });
    }
    db.close();
  });

  it('returns not_found and ambiguous errors instead of guessing', () => {
    const db = memoryDb();
    addScholarship(db, { documents: [], referees: [] }, 'Data Science Masters');
    addScholarship(db, { documents: [], referees: [] }, 'Data Engineering Masters');

    const missing = callTool(missingDocumentsTool, db, { opportunity: 99 });
    expect(missing.isError).toBe(true);
    expect(missing.body.error.code).toBe('not_found');
    expect(missing.body.summary).toContain('No opportunity with id 99');

    const missingTitle = callTool(missingDocumentsTool, db, { opportunity: 'Nonexistent' });
    expect(missingTitle.body.error.code).toBe('not_found');
    expect(missingTitle.body.summary).toContain('No opportunity matches "Nonexistent"');

    const ambiguous = callTool(missingDocumentsTool, db, { opportunity: 'Data' });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.body.error.code).toBe('ambiguous');
    expect(ambiguous.body.error.candidates).toEqual([
      { id: 1, title: 'Data Science Masters' },
      { id: 2, title: 'Data Engineering Masters' },
    ]);
    expect(ambiguous.body.summary).toContain('matches 2 opportunities');

    // an exact title wins even though it is also a substring of the other title
    const exact = callTool(missingDocumentsTool, db, { opportunity: 'data science masters' });
    expect(exact.isError).toBe(false);
    expect(exact.body.opportunity.id).toBe(1);
    db.close();
  });

  it('validates the opportunity reference', () => {
    const db = memoryDb();
    for (const args of [{}, { opportunity: '' }, { opportunity: '   ' }, { opportunity: 0 }, { opportunity: -2 }, { opportunity: 1.5 }, { opportunity: null }, { opportunity: 1, extra: true }]) {
      const { isError, body } = callTool(missingDocumentsTool, db, args);
      expect(isError, JSON.stringify(args)).toBe(true);
      expect(body.error.code).toBe('invalid_input');
    }
    db.close();
  });

  it('caps the summary list while returning every missing item', () => {
    const db = memoryDb();
    const id = addScholarship(db, {
      documents: ['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, status: 'needed' })),
      referees: [],
    });

    const { body } = callTool(missingDocumentsTool, db, { opportunity: id });
    expect(body.documents).toHaveLength(5);
    expect(body.summary).toBe('"Global Futures Scholarship" still needs 5 documents (A: needed, B: needed, C: needed, +2 more).');
    db.close();
  });

  it('is declared as a read-only tool', () => {
    expect(missingDocumentsTool.name).toBe('missing_documents');
    expect(missingDocumentsTool.readOnly).toBe(true);
  });
});
