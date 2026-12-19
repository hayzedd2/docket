import type { Db } from '../db/connection.js';

export const ENGLISH_TESTS = ['none', 'ielts', 'toefl'] as const;
export type EnglishTest = (typeof ENGLISH_TESTS)[number];

export const PROFILE_FIELDS = [
  'gpa',
  'gpa_scale',
  'graduation_date',
  'work_experience_months',
  'english_test',
  'english_score',
  'english_test_date',
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

export interface Profile {
  gpa: number | null;
  gpa_scale: number | null;
  graduation_date: string | null;
  work_experience_months: number | null;
  english_test: EnglishTest | null;
  english_score: number | null;
  english_test_date: string | null;
}

export interface ProfileRow extends Profile {
  id: number;
  updated_at: string;
}

export function getProfileRow(db: Db): ProfileRow {
  const row = db
    .prepare(
      `SELECT id, gpa, gpa_scale, graduation_date, work_experience_months,
              english_test, english_score, english_test_date, updated_at
       FROM profile WHERE id = 1`,
    )
    .get() as ProfileRow | undefined;
  if (!row) throw new Error('profile row is missing; database was not migrated');
  return row;
}

export function toProfile(row: ProfileRow): Profile {
  return {
    gpa: row.gpa,
    gpa_scale: row.gpa_scale,
    graduation_date: row.graduation_date,
    work_experience_months: row.work_experience_months,
    english_test: row.english_test,
    english_score: row.english_score,
    english_test_date: row.english_test_date,
  };
}

/** Profile fields that are still unknown (null). Score/date are skipped when no test applies. */
export function unknownProfileFields(profile: Profile): ProfileField[] {
  const unknown: ProfileField[] = [];
  if (profile.gpa === null) unknown.push('gpa');
  if (profile.gpa_scale === null) unknown.push('gpa_scale');
  if (profile.graduation_date === null) unknown.push('graduation_date');
  if (profile.work_experience_months === null) unknown.push('work_experience_months');
  if (profile.english_test === null) {
    unknown.push('english_test');
  } else if (profile.english_test === 'ielts' || profile.english_test === 'toefl') {
    if (profile.english_score === null) unknown.push('english_score');
    if (profile.english_test_date === null) unknown.push('english_test_date');
  }
  return unknown;
}

/** One-line, human-readable profile state for the response summary. */
export function profileSummary(profile: Profile): string {
  const parts: string[] = [];
  if (profile.gpa !== null) {
    parts.push(profile.gpa_scale !== null ? `gpa ${profile.gpa}/${profile.gpa_scale}` : `gpa ${profile.gpa}`);
  } else if (profile.gpa_scale !== null) {
    parts.push(`gpa_scale ${profile.gpa_scale}`);
  }
  if (profile.graduation_date !== null) parts.push(`graduation_date ${profile.graduation_date}`);
  if (profile.work_experience_months !== null) {
    parts.push(`work_experience_months ${profile.work_experience_months}`);
  }
  if (profile.english_test === 'none') {
    parts.push('english_test none');
  } else if (profile.english_test !== null) {
    let text = `english_test ${profile.english_test}`;
    if (profile.english_score !== null) text += ` ${profile.english_score}`;
    if (profile.english_test_date !== null) text += ` (${profile.english_test_date})`;
    parts.push(text);
  }
  const unknown = unknownProfileFields(profile);
  if (parts.length === 0) {
    return `Profile is empty: all fields unknown (${unknown.join(', ') || 'none'}). Use update_profile to set them.`;
  }
  const known = `Profile: ${parts.join(', ')}`;
  return unknown.length > 0 ? `${known}; unknown: ${unknown.join(', ')}.` : `${known}.`;
}
