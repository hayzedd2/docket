import { z } from 'zod';
import {
  ENGLISH_TESTS,
  PROFILE_FIELDS,
  getProfileRow,
  profileSummary,
  toProfile,
  type Profile,
  type ProfileField,
} from '../domain/profile.js';
import { isoDateSchema } from '../domain/schemas.js';
import { DocketError, ok } from '../result.js';
import { defineTool } from './define.js';

export const getProfileTool = defineTool({
  name: 'get_profile',
  description:
    'Read the saved profile: gpa, gpa_scale, graduation_date, work_experience_months, english_test (none|ielts|toefl), english_score, english_test_date. Null means not recorded (unknown).',
  inputSchema: z.object({}).strict(),
  readOnly: true,
  handler(db) {
    const profile = toProfile(getProfileRow(db));
    return ok(profileSummary(profile), { profile });
  },
});

const updateProfileSchema = z
  .strictObject({
    gpa: z.number().min(0, 'gpa cannot be negative').nullable().optional(),
    gpa_scale: z.number().positive('gpa_scale must be greater than 0').max(100, 'gpa_scale looks too large').nullable().optional(),
    graduation_date: isoDateSchema.nullable().optional(),
    work_experience_months: z
      .number()
      .int('work_experience_months must be a whole number of months')
      .min(0, 'work_experience_months cannot be negative')
      .max(720, 'work_experience_months looks too large')
      .nullable()
      .optional(),
    english_test: z.enum(ENGLISH_TESTS).nullable().optional(),
    english_score: z.number().min(0, 'english_score cannot be negative').nullable().optional(),
    english_test_date: isoDateSchema.nullable().optional(),
    dry_run: z.boolean().default(false),
  })
  .refine((patch) => PROFILE_FIELDS.some((field) => patch[field] !== undefined), {
    message: 'Provide at least one profile field to update',
  });

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

/** Cross-field rules checked against the profile as it would look after the update. */
export function validateProfile(profile: Profile, today: string): string[] {
  const errors: string[] = [];
  if (profile.gpa !== null && profile.gpa_scale !== null && profile.gpa > profile.gpa_scale) {
    errors.push(`gpa ${profile.gpa} cannot exceed gpa_scale ${profile.gpa_scale}`);
  }
  const test = profile.english_test;
  if (test === null || test === 'none') {
    const label = test === null ? 'unknown (null)' : '"none"';
    if (profile.english_score !== null) errors.push(`english_score cannot be set when english_test is ${label}`);
    if (profile.english_test_date !== null) errors.push(`english_test_date cannot be set when english_test is ${label}`);
  } else {
    if (profile.english_score !== null) {
      const max = test === 'toefl' ? 120 : 9;
      if (profile.english_score > max) {
        errors.push(`english_score ${profile.english_score} is above the ${test} maximum of ${max}`);
      }
    }
    if (profile.english_test_date !== null && profile.english_test_date > today) {
      errors.push(`english_test_date ${profile.english_test_date} is in the future (today is ${today})`);
    }
  }
  return errors;
}

function formatValue(value: string | number | null): string {
  return value === null ? 'null' : typeof value === 'string' ? JSON.stringify(value) : String(value);
}

export interface ProfileChange {
  field: ProfileField;
  from: string | number | null;
  to: string | number | null;
}

export const updateProfileTool = defineTool({
  name: 'update_profile',
  description:
    'Update one or more profile fields (gpa, gpa_scale, graduation_date, work_experience_months, english_test, english_score, english_test_date). Use null to clear a field back to unknown. Changing english_test to none/null, or switching between ielts and toefl, clears the old score and date unless new ones are given. Supports dry_run.',
  inputSchema: updateProfileSchema,
  readOnly: false,
  handler(db, patch, ctx) {
    const current = toProfile(getProfileRow(db));
    const desired: Profile = { ...current };

    // When the test type changes, the old score/date no longer describe the new test.
    if (patch.english_test !== undefined && patch.english_test !== current.english_test) {
      const target = patch.english_test;
      if (target === null || target === 'none') {
        if (patch.english_score != null || patch.english_test_date != null) {
          throw new DocketError(
            'invalid_input',
            `english_score and english_test_date cannot be set when english_test is ${target === null ? 'null (unknown)' : '"none"'}`,
          );
        }
        desired.english_score = null;
        desired.english_test_date = null;
      } else {
        if (patch.english_score === undefined) desired.english_score = null;
        if (patch.english_test_date === undefined) desired.english_test_date = null;
      }
    }

    for (const field of PROFILE_FIELDS) {
      const value = patch[field];
      if (value !== undefined) Object.assign(desired, { [field]: value });
    }

    const errors = validateProfile(desired, ctx.today);
    if (errors.length > 0) {
      throw new DocketError('invalid_input', errors.join('; '), {
        issues: errors.map((message) => ({ path: '', message })),
      });
    }

    const changed: ProfileChange[] = [];
    for (const field of PROFILE_FIELDS) {
      if (!Object.is(current[field], desired[field])) {
        changed.push({ field, from: current[field], to: desired[field] });
      }
    }

    const dryRun = patch.dry_run;
    if (changed.length === 0) {
      return ok(dryRun ? 'Dry run: no changes; profile already matches.' : 'No changes; profile already matches.', {
        dry_run: dryRun,
        changed,
        profile: desired,
      });
    }

    if (!dryRun) {
      db.prepare(
        `UPDATE profile SET gpa = @gpa, gpa_scale = @gpa_scale, graduation_date = @graduation_date,
           work_experience_months = @work_experience_months, english_test = @english_test,
           english_score = @english_score, english_test_date = @english_test_date,
           updated_at = @updated_at
         WHERE id = 1`,
      ).run({ ...desired, updated_at: ctx.now });
    }

    const description = changed.map((c) => `${c.field} ${formatValue(c.from)} -> ${formatValue(c.to)}`).join(', ');
    const summary = dryRun ? `Dry run: would update profile: ${description}.` : `Updated profile: ${description}.`;
    return ok(summary, { dry_run: dryRun, changed, profile: desired });
  },
});
