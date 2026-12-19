import { describe, expect, it } from 'vitest';
import { getProfileTool, updateProfileTool } from '../src/tools/profile.js';
import { callTool, ctxAt, memoryDb, TEST_NOW } from './helpers.js';

function readProfile(db: ReturnType<typeof memoryDb>) {
  return callTool(getProfileTool, db).body.profile;
}

describe('update_profile', () => {
  it('updates a subset of fields and reports from/to for each change', () => {
    const db = memoryDb();
    const { body, isError } = callTool(updateProfileTool, db, {
      gpa: 3.6,
      gpa_scale: 4.0,
      graduation_date: '2027-06-30',
      work_experience_months: 18,
    });

    expect(isError).toBe(false);
    expect(body.dry_run).toBe(false);
    expect(body.changed).toEqual([
      { field: 'gpa', from: null, to: 3.6 },
      { field: 'gpa_scale', from: null, to: 4 },
      { field: 'graduation_date', from: null, to: '2027-06-30' },
      { field: 'work_experience_months', from: null, to: 18 },
    ]);
    expect(body.summary).toBe(
      'Updated profile: gpa null -> 3.6, gpa_scale null -> 4, graduation_date null -> "2027-06-30", work_experience_months null -> 18.',
    );
    expect(readProfile(db)).toMatchObject({
      gpa: 3.6,
      gpa_scale: 4,
      graduation_date: '2027-06-30',
      work_experience_months: 18,
      english_test: null,
    });
    const updatedAt = db.prepare('SELECT updated_at FROM profile WHERE id = 1').get() as { updated_at: string };
    expect(updatedAt.updated_at).toBe(TEST_NOW);
    db.close();
  });

  it('supports dry_run without touching the database', () => {
    const db = memoryDb();
    const { body, isError } = callTool(updateProfileTool, db, { gpa: 3.9, gpa_scale: 4, dry_run: true });

    expect(isError).toBe(false);
    expect(body.dry_run).toBe(true);
    expect(body.summary).toMatch(/^Dry run: would update profile: gpa null -> 3.9, gpa_scale null -> 4\.$/);
    expect(body.changed).toHaveLength(2);
    expect(body.profile.gpa).toBe(3.9);
    expect(readProfile(db).gpa).toBeNull();
    const row = db.prepare('SELECT updated_at FROM profile WHERE id = 1').get() as { updated_at: string };
    expect(row.updated_at).not.toBe(TEST_NOW);
    db.close();
  });

  it('reports no changes for an identical patch and keeps updated_at untouched', () => {
    const db = memoryDb();
    callTool(updateProfileTool, db, { gpa: 3.5, gpa_scale: 4 }, ctxAt('2026-01-01T00:00:00Z'));
    const before = db.prepare('SELECT updated_at FROM profile WHERE id = 1').get() as { updated_at: string };

    const { body } = callTool(updateProfileTool, db, { gpa: 3.5, dry_run: false }, ctxAt('2026-05-05T00:00:00Z'));
    expect(body.changed).toEqual([]);
    expect(body.summary).toBe('No changes; profile already matches.');
    expect((db.prepare('SELECT updated_at FROM profile WHERE id = 1').get() as { updated_at: string }).updated_at).toBe(before.updated_at);

    const dry = callTool(updateProfileTool, db, { gpa: 3.5, dry_run: true }).body;
    expect(dry.summary).toBe('Dry run: no changes; profile already matches.');
    db.close();
  });

  it('clears a field back to unknown (null) when explicitly passed null', () => {
    const db = memoryDb();
    callTool(updateProfileTool, db, { work_experience_months: 12 });
    const { body } = callTool(updateProfileTool, db, { work_experience_months: null });
    expect(body.changed).toEqual([{ field: 'work_experience_months', from: 12, to: null }]);
    expect(readProfile(db).work_experience_months).toBeNull();
    db.close();
  });

  it('accepts an English test with score and past date', () => {
    const db = memoryDb();
    const { body, isError } = callTool(updateProfileTool, db, {
      english_test: 'ielts',
      english_score: 7.5,
      english_test_date: '2025-11-20',
    });
    expect(isError).toBe(false);
    expect(body.changed.map((c: { field: string }) => c.field)).toEqual(['english_test', 'english_score', 'english_test_date']);
    expect(readProfile(db)).toMatchObject({ english_test: 'ielts', english_score: 7.5, english_test_date: '2025-11-20' });
    db.close();
  });

  it('accepts an English test with score/date left unknown', () => {
    const db = memoryDb();
    const { isError } = callTool(updateProfileTool, db, { english_test: 'toefl' });
    expect(isError).toBe(false);
    expect(readProfile(db)).toMatchObject({ english_test: 'toefl', english_score: null, english_test_date: null });
    db.close();
  });

  it('setting english_test to "none" clears score and date', () => {
    const db = memoryDb();
    callTool(updateProfileTool, db, { english_test: 'ielts', english_score: 7, english_test_date: '2025-01-10' });
    const { body, isError } = callTool(updateProfileTool, db, { english_test: 'none' });
    expect(isError).toBe(false);
    expect(body.changed).toEqual([
      { field: 'english_test', from: 'ielts', to: 'none' },
      { field: 'english_score', from: 7, to: null },
      { field: 'english_test_date', from: '2025-01-10', to: null },
    ]);
    expect(readProfile(db)).toMatchObject({ english_test: 'none', english_score: null, english_test_date: null });
    db.close();
  });

  it('setting english_test to null clears score and date back to unknown', () => {
    const db = memoryDb();
    callTool(updateProfileTool, db, { english_test: 'toefl', english_score: 100, english_test_date: '2025-02-02' });
    const { body, isError } = callTool(updateProfileTool, db, { english_test: null });
    expect(isError).toBe(false);
    expect(body.changed).toEqual([
      { field: 'english_test', from: 'toefl', to: null },
      { field: 'english_score', from: 100, to: null },
      { field: 'english_test_date', from: '2025-02-02', to: null },
    ]);
    db.close();
  });

  it('switching test type drops the stale score/date unless replacements are supplied', () => {
    const db = memoryDb();
    callTool(updateProfileTool, db, { english_test: 'ielts', english_score: 7, english_test_date: '2025-01-10' });

    const dropped = callTool(updateProfileTool, db, { english_test: 'toefl' }).body;
    expect(dropped.changed).toEqual([
      { field: 'english_test', from: 'ielts', to: 'toefl' },
      { field: 'english_score', from: 7, to: null },
      { field: 'english_test_date', from: '2025-01-10', to: null },
    ]);

    const replaced = callTool(updateProfileTool, db, {
      english_test: 'ielts',
      english_score: 8,
      english_test_date: '2026-01-15',
    }).body;
    expect(replaced.changed).toEqual([
      { field: 'english_test', from: 'toefl', to: 'ielts' },
      { field: 'english_score', from: null, to: 8 },
      { field: 'english_test_date', from: null, to: '2026-01-15' },
    ]);
    expect(readProfile(db)).toMatchObject({ english_test: 'ielts', english_score: 8, english_test_date: '2026-01-15' });
    db.close();
  });

  it('rejects an empty patch and unknown fields', () => {
    const db = memoryDb();
    const empty = callTool(updateProfileTool, db, {});
    expect(empty.isError).toBe(true);
    expect(empty.body.error.code).toBe('invalid_input');
    expect(empty.body.summary).toContain('at least one profile field');

    const onlyDry = callTool(updateProfileTool, db, { dry_run: true });
    expect(onlyDry.isError).toBe(true);

    const unknownKey = callTool(updateProfileTool, db, { gpa: 3.5, gpaScale: 4 });
    expect(unknownKey.isError).toBe(true);
    expect(JSON.stringify(unknownKey.body.error.issues)).toContain('gpaScale');
    db.close();
  });

  it('rejects invalid values per field', () => {
    const db = memoryDb();
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ gpa: -0.1 }, /gpa/],
      [{ gpa_scale: 0 }, /greater than 0/],
      [{ gpa_scale: 1000 }, /too large/],
      [{ work_experience_months: 1.5 }, /whole number/],
      [{ work_experience_months: -3 }, /negative/],
      [{ graduation_date: '2026-02-30' }, /YYYY-MM-DD/],
      [{ english_test: 'duolingo' }, /english_test/],
      [{ english_score: -1 }, /negative/],
      [{ english_test_date: '10/03/2026' }, /YYYY-MM-DD/],
    ];
    for (const [patch, expected] of cases) {
      const { isError, body } = callTool(updateProfileTool, db, patch);
      expect(isError, JSON.stringify(patch)).toBe(true);
      expect(body.error.code).toBe('invalid_input');
      expect(body.summary).toMatch(expected);
    }
    expect(readProfile(db).gpa).toBeNull();
    db.close();
  });

  it('rejects cross-field inconsistencies against the resulting profile', () => {
    const db = memoryDb();
    // gpa above scale in a single patch
    expect(callTool(updateProfileTool, db, { gpa: 4.2, gpa_scale: 4 }).body.summary).toContain('cannot exceed gpa_scale');
    // lowering scale below an existing gpa
    callTool(updateProfileTool, db, { gpa: 3.6, gpa_scale: 4 });
    const lowered = callTool(updateProfileTool, db, { gpa_scale: 3.0 });
    expect(lowered.isError).toBe(true);
    expect(lowered.body.summary).toContain('gpa 3.6 cannot exceed gpa_scale 3');

    // score/date without a test
    expect(callTool(updateProfileTool, db, { english_score: 7 }).isError).toBe(true);
    expect(callTool(updateProfileTool, db, { english_test: 'none', english_score: 7 }).isError).toBe(true);
    expect(callTool(updateProfileTool, db, { english_test: null, english_test_date: '2025-01-01' }).isError).toBe(true);
    // test-specific maxima
    expect(callTool(updateProfileTool, db, { english_test: 'ielts', english_score: 9.5 }).body.summary).toContain('ielts maximum of 9');
    expect(callTool(updateProfileTool, db, { english_test: 'toefl', english_score: 121 }).body.summary).toContain('toefl maximum of 120');
    // boundary scores are accepted
    expect(callTool(updateProfileTool, db, { english_test: 'toefl', english_score: 120, dry_run: true }).isError).toBe(false);
    expect(callTool(updateProfileTool, db, { english_test: 'ielts', english_score: 9, dry_run: true }).isError).toBe(false);

    // future test date (today in tests is 2026-03-10)
    const future = callTool(updateProfileTool, db, { english_test: 'ielts', english_test_date: '2026-03-11' });
    expect(future.isError).toBe(true);
    expect(future.body.summary).toContain('in the future');
    // today itself is fine
    expect(callTool(updateProfileTool, db, { english_test: 'ielts', english_test_date: '2026-03-10', dry_run: true }).isError).toBe(false);

    // nothing invalid was persisted
    expect(readProfile(db)).toMatchObject({
      gpa: 3.6,
      gpa_scale: 4,
      english_test: null,
      english_score: null,
      english_test_date: null,
    });
    db.close();
  });

  it('is declared as a write tool', () => {
    expect(updateProfileTool.name).toBe('update_profile');
    expect(updateProfileTool.readOnly).toBe(false);
  });
});
