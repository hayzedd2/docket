import { describe, expect, it } from 'vitest';
import { getProfileTool } from '../src/tools/profile.js';
import { callTool, memoryDb } from './helpers.js';

describe('get_profile', () => {
  it('returns an all-null profile (unknown, not zero) on a fresh database', () => {
    const db = memoryDb();
    const { body, isError, result } = callTool(getProfileTool, db);

    expect(isError).toBe(false);
    expect(result.content).toHaveLength(1);
    expect(body.profile).toEqual({
      gpa: null,
      gpa_scale: null,
      graduation_date: null,
      work_experience_months: null,
      english_test: null,
      english_score: null,
      english_test_date: null,
    });
    expect(body.summary).toMatch(/empty/i);
    expect(body.summary).toMatch(/unknown/i);
    db.close();
  });

  it('returns stored values and a compact one-line summary', () => {
    const db = memoryDb();
    db.prepare(
      `UPDATE profile SET gpa = 3.6, gpa_scale = 4.0, graduation_date = '2027-06-30',
         work_experience_months = 18, english_test = 'ielts', english_score = 7.5,
         english_test_date = '2025-05-01' WHERE id = 1`,
    ).run();

    const { body, result } = callTool(getProfileTool, db);

    expect(body.profile).toEqual({
      gpa: 3.6,
      gpa_scale: 4,
      graduation_date: '2027-06-30',
      work_experience_months: 18,
      english_test: 'ielts',
      english_score: 7.5,
      english_test_date: '2025-05-01',
    });
    expect(body.summary).toBe(
      'Profile: gpa 3.6/4, graduation_date 2027-06-30, work_experience_months 18, english_test ielts 7.5 (2025-05-01).',
    );
    expect(result.content[0]!.text).not.toContain('\n');
    expect(Object.keys(body)).toEqual(['summary', 'profile']);
    db.close();
  });

  it('reports partial profiles without inventing values for unknown fields', () => {
    const db = memoryDb();
    db.prepare(`UPDATE profile SET gpa = 3.5, english_test = 'toefl' WHERE id = 1`).run();

    const { body } = callTool(getProfileTool, db);

    expect(body.profile.gpa).toBe(3.5);
    expect(body.profile.gpa_scale).toBeNull();
    expect(body.profile.english_score).toBeNull();
    expect(body.profile.english_test_date).toBeNull();
    expect(body.summary).toContain('gpa 3.5');
    expect(body.summary).toContain('english_test toefl');
    expect(body.summary).toContain('gpa_scale');
    expect(body.summary).toContain('english_score');
    expect(body.summary).toContain('english_test_date');
    db.close();
  });

  it('treats an explicit "none" English test as known, without listing score/date as unknown', () => {
    const db = memoryDb();
    db.prepare(`UPDATE profile SET gpa = 3.2, gpa_scale = 4, graduation_date = '2026-05-01', work_experience_months = 0, english_test = 'none' WHERE id = 1`).run();

    const { body } = callTool(getProfileTool, db);

    expect(body.profile.english_test).toBe('none');
    expect(body.summary).toContain('english_test none');
    expect(body.summary).not.toContain('unknown');
    db.close();
  });

  it('rejects unexpected input fields instead of ignoring them', () => {
    const db = memoryDb();
    const { body, isError } = callTool(getProfileTool, db, { gpa: 4.0 });
    expect(isError).toBe(true);
    expect(body.error.code).toBe('invalid_input');
    expect(JSON.stringify(body.error.issues)).toContain('gpa');
    db.close();
  });

  it('is declared as a read-only tool', () => {
    expect(getProfileTool.name).toBe('get_profile');
    expect(getProfileTool.readOnly).toBe(true);
  });
});
