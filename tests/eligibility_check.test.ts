import { describe, expect, it } from 'vitest';
import { addOpportunityTool } from '../src/tools/opportunities.js';
import { updateProfileTool } from '../src/tools/profile.js';
import { eligibilityCheckTool } from '../src/tools/eligibility.js';
import { callTool, memoryDb } from './helpers.js';

type Db = ReturnType<typeof memoryDb>;

const FULL_PROFILE = {
  gpa: 3.6,
  gpa_scale: 4.0,
  graduation_date: '2027-06-30',
  work_experience_months: 24,
  english_test: 'ielts',
  english_score: 7.5,
  english_test_date: '2025-11-20',
};

interface RequirementInput {
  min_gpa?: number | null;
  min_work_experience_months?: number | null;
  english_requirement?: string | null;
}

const ALL_REQUIREMENTS: RequirementInput = {
  min_gpa: 3.5,
  min_work_experience_months: 12,
  english_requirement: 'IELTS 6.5 or TOEFL 90',
};

function setup(
  db: Db,
  options: { profile?: Record<string, unknown> | null; requirements?: RequirementInput; title?: string } = {},
): number {
  const profile = options.profile === undefined ? FULL_PROFILE : options.profile;
  if (profile && Object.keys(profile).length > 0) {
    const profileResult = callTool(updateProfileTool, db, profile);
    if (profileResult.isError) throw new Error(`profile fixture failed: ${profileResult.body.summary}`);
  }
  const result = callTool(addOpportunityTool, db, {
    title: options.title ?? 'MSc Applied Data Science',
    type: 'program',
    source_url: 'https://example.edu/programs/applied-data-science',
    ...ALL_REQUIREMENTS,
    ...options.requirements,
  });
  if (result.isError) throw new Error(`opportunity fixture failed: ${result.body.summary}`);
  return result.body.id as number;
}

function check(db: Db, id: number) {
  return callTool(eligibilityCheckTool, db, { opportunity: id });
}

function results(body: any): Record<string, string> {
  return Object.fromEntries(
    (body.checks as Array<{ requirement: string; result: string }>).map((c) => [c.requirement, c.result]),
  );
}

/** The documented overall rule, applied to the per-requirement results. */
function expectedOverall(values: string[]): string {
  if (values.includes('not_met')) return 'no';
  if (values.every((value) => value === 'met')) return 'eligible';
  if (values.includes('met')) return 'borderline';
  return 'unknown';
}

describe('eligibility_check — overall verdicts', () => {
  it('returns eligible with full per-requirement detail when everything is met', () => {
    const db = memoryDb();
    const id = setup(db);
    const { body, isError } = check(db, id);

    expect(isError).toBe(false);
    expect(body.overall).toBe('eligible');
    expect(body.overall_reason).toBe('All recorded requirements are met.');
    expect(body.opportunity).toEqual({ id, title: 'MSc Applied Data Science' });
    expect(body.summary).toBe(
      'Eligibility for "MSc Applied Data Science": eligible (met: min_gpa, min_work_experience_months, english_requirement; not_met: none; unknown: none). All recorded requirements are met.',
    );
    expect(body.checks).toEqual([
      { requirement: 'min_gpa', required: 3.5, profile: 3.6, result: 'met', reason: 'GPA 3.6/4 meets minimum 3.5.' },
      {
        requirement: 'min_work_experience_months',
        required: 12,
        profile: 24,
        result: 'met',
        reason: '24 months work experience meets the required 12 months.',
      },
      {
        requirement: 'english_requirement',
        required: 'IELTS 6.5 or TOEFL 90',
        profile: 'ielts 7.5',
        result: 'met',
        reason: 'IELTS 7.5 meets the required IELTS 6.5.',
      },
    ]);
    db.close();
  });

  it('returns no as soon as any requirement is not_met, even if others are unknown', () => {
    const db = memoryDb();
    const id = setup(db, {
      profile: { english_test: 'none' },
      requirements: { min_gpa: 3.5, min_work_experience_months: null, english_requirement: 'IELTS 6.5' },
    });
    const { body } = check(db, id);
    expect(results(body)).toEqual({ min_gpa: 'unknown', min_work_experience_months: 'unknown', english_requirement: 'not_met' });
    expect(body.overall).toBe('no');
    expect(body.overall_reason).toBe('At least one recorded requirement is not met.');
    expect(body.summary).toBe(
      'Eligibility for "MSc Applied Data Science": no (met: none; not_met: english_requirement; unknown: min_gpa, min_work_experience_months). At least one recorded requirement is not met.',
    );
    db.close();
  });

  it('returns no when the GPA or work-experience requirement is missed', () => {
    const db = memoryDb();
    const gpa = setup(db, { profile: { ...FULL_PROFILE, gpa: 3.2 } });
    const gpaBody = check(db, gpa).body;
    expect(gpaBody.overall).toBe('no');
    expect(results(gpaBody)).toEqual({ min_gpa: 'not_met', min_work_experience_months: 'met', english_requirement: 'met' });
    expect(gpaBody.checks[0].reason).toBe('GPA 3.2/4 is below minimum 3.5.');

    const work = setup(db, { profile: { ...FULL_PROFILE, work_experience_months: 11 } });
    const workBody = check(db, work).body;
    expect(workBody.overall).toBe('no');
    expect(results(workBody)).toEqual({ min_gpa: 'met', min_work_experience_months: 'not_met', english_requirement: 'met' });
    expect(workBody.checks[1].reason).toBe('11 months work experience is below the required 12 months.');

    const english = setup(db, { profile: { ...FULL_PROFILE, english_score: 6.0 } });
    const englishBody = check(db, english).body;
    expect(englishBody.overall).toBe('no');
    expect(results(englishBody)).toEqual({ min_gpa: 'met', min_work_experience_months: 'met', english_requirement: 'not_met' });
    expect(englishBody.checks[2].reason).toBe('IELTS 6 is below the required IELTS 6.5.');
    db.close();
  });

  it('returns borderline when verified requirements are met but another is unknown (unknown is not "not required")', () => {
    const db = memoryDb();
    const id = setup(db, { requirements: { english_requirement: null } });
    const { body } = check(db, id);

    expect(results(body)).toEqual({ min_gpa: 'met', min_work_experience_months: 'met', english_requirement: 'unknown' });
    expect(body.overall).toBe('borderline');
    expect(body.overall_reason).toBe('Meets every verified requirement, but at least one requirement is unknown.');
    expect(body.checks[2]).toEqual({
      requirement: 'english_requirement',
      required: null,
      profile: 'ielts 7.5',
      result: 'unknown',
      reason: 'No English requirement recorded (unknown, not treated as not required).',
    });
    expect(body.summary).toContain('borderline (met: min_gpa, min_work_experience_months; not_met: none; unknown: english_requirement)');
    db.close();
  });

  it('returns borderline when one requirement is met and the rest are unknown', () => {
    const db = memoryDb();
    const id = setup(db, {
      profile: { gpa: 3.6, gpa_scale: 4.0 },
      requirements: ALL_REQUIREMENTS,
    });
    const { body } = check(db, id);
    expect(results(body)).toEqual({ min_gpa: 'met', min_work_experience_months: 'unknown', english_requirement: 'unknown' });
    expect(body.overall).toBe('borderline');
    db.close();
  });

  it('returns unknown when nothing can be verified: empty profile or unrecorded requirements', () => {
    const db = memoryDb();
    const emptyProfile = setup(db, { profile: null });
    const emptyProfileBody = check(db, emptyProfile).body;
    expect(results(emptyProfileBody)).toEqual({
      min_gpa: 'unknown',
      min_work_experience_months: 'unknown',
      english_requirement: 'unknown',
    });
    expect(emptyProfileBody.overall).toBe('unknown');
    expect(emptyProfileBody.checks[0].reason).toBe('Minimum GPA 3.5 recorded, but profile GPA is not recorded.');
    expect(emptyProfileBody.checks[1].reason).toBe(
      'Minimum 12 months work experience recorded, but profile work_experience_months is not recorded.',
    );
    expect(emptyProfileBody.checks[2].reason).toBe(
      'Requirement "IELTS 6.5 or TOEFL 90" recorded, but profile has no English test recorded.',
    );
    expect(emptyProfileBody.summary).toContain('unknown (met: none; not_met: none; unknown: min_gpa, min_work_experience_months, english_requirement)');

    const noRequirements = setup(db, {
      requirements: { min_gpa: null, min_work_experience_months: null, english_requirement: null },
    });
    const noReqBody = check(db, noRequirements).body;
    expect(results(noReqBody)).toEqual({ min_gpa: 'unknown', min_work_experience_months: 'unknown', english_requirement: 'unknown' });
    expect(noReqBody.overall).toBe('unknown');
    expect(noReqBody.overall_reason).toBe('No requirement could be verified because requirement or profile data is missing.');
    expect(noReqBody.checks[0].reason).toContain('not treated as not required');
    expect(noReqBody.checks[1].reason).toContain('not treated as not required');
    expect(noReqBody.checks[2].reason).toContain('not treated as not required');
    db.close();
  });
});

describe('eligibility_check — GPA rules', () => {
  it('treats an exact match with the minimum as met', () => {
    const db = memoryDb();
    const id = setup(db, { profile: { ...FULL_PROFILE, gpa: 3.5 }, requirements: { ...ALL_REQUIREMENTS, min_gpa: 3.5 } });
    const { body } = check(db, id);
    expect(results(body).min_gpa).toBe('met');
    expect(body.checks[0].reason).toBe('GPA 3.5/4 meets minimum 3.5.');
    db.close();
  });

  it('returns unknown when the profile GPA has no scale, and compares using the profile scale', () => {
    const db = memoryDb();
    const noScale = setup(db, { profile: { ...FULL_PROFILE, gpa: 3.6, gpa_scale: null } });
    const noScaleBody = check(db, noScale).body;
    expect(results(noScaleBody).min_gpa).toBe('unknown');
    expect(noScaleBody.checks[0]).toEqual({
      requirement: 'min_gpa',
      required: 3.5,
      profile: 3.6,
      result: 'unknown',
      reason: 'Profile GPA 3.6 has no gpa_scale recorded, so it cannot be compared with minimum 3.5.',
    });
    expect(noScaleBody.overall).toBe('borderline'); // the other two are met

    const otherScale = setup(db, { profile: { ...FULL_PROFILE, gpa: 8.2, gpa_scale: 10 }, requirements: { ...ALL_REQUIREMENTS, min_gpa: 3.5 } });
    const otherScaleBody = check(db, otherScale).body;
    expect(results(otherScaleBody).min_gpa).toBe('met');
    expect(otherScaleBody.checks[0].reason).toBe('GPA 8.2/10 meets minimum 3.5.');
    db.close();
  });

  it('returns unknown when a minimum is recorded but the profile GPA is missing', () => {
    const db = memoryDb();
    const id = setup(db, { profile: { gpa_scale: 4.0 } });
    const { body } = check(db, id);
    expect(body.checks[0].result).toBe('unknown');
    expect(body.checks[0].profile).toBeNull();
    expect(body.checks[0].reason).toBe('Minimum GPA 3.5 recorded, but profile GPA is not recorded.');
    db.close();
  });
});

describe('eligibility_check — work experience rules', () => {
  it('handles exact matches, zero months and missing values', () => {
    const db = memoryDb();

    const exact = setup(db, {
      profile: { ...FULL_PROFILE, work_experience_months: 12 },
      requirements: { ...ALL_REQUIREMENTS, min_work_experience_months: 12 },
    });
    const exactBody = check(db, exact).body;
    expect(results(exactBody).min_work_experience_months).toBe('met');
    expect(exactBody.checks[1].reason).toBe('12 months work experience meets the required 12 months.');

    const zero = setup(db, {
      profile: { ...FULL_PROFILE, work_experience_months: 0 },
      requirements: { ...ALL_REQUIREMENTS, min_work_experience_months: 0 },
    });
    expect(results(check(db, zero).body).min_work_experience_months).toBe('met');

    const missing = setup(db, {
      profile: { ...FULL_PROFILE, work_experience_months: 0 },
      requirements: { ...ALL_REQUIREMENTS, min_work_experience_months: 1 },
    });
    expect(results(check(db, missing).body).min_work_experience_months).toBe('not_met');
    db.close();
  });
});

describe('eligibility_check — English rules', () => {
  interface Case {
    name: string;
    requirement: string | null;
    profile: Record<string, unknown> | null;
    result: 'met' | 'not_met' | 'unknown';
    reason: string | RegExp;
  }

  const cases: Case[] = [
    {
      name: 'IELTS meets an IELTS-or-TOEFL requirement',
      requirement: 'IELTS 6.5 or TOEFL 90',
      profile: { ...FULL_PROFILE, english_score: 6.5 },
      result: 'met',
      reason: 'IELTS 6.5 meets the required IELTS 6.5.',
    },
    {
      name: 'TOEFL meets the TOEFL alternative',
      requirement: 'IELTS 6.5 or TOEFL 90',
      profile: { ...FULL_PROFILE, english_test: 'toefl', english_score: 95 },
      result: 'met',
      reason: 'TOEFL 95 meets the required TOEFL 90.',
    },
    {
      name: 'TOEFL below the TOEFL alternative fails even though IELTS would be easier',
      requirement: 'IELTS 6.5 or TOEFL 90',
      profile: { ...FULL_PROFILE, english_test: 'toefl', english_score: 85 },
      result: 'not_met',
      reason: 'TOEFL 85 is below the required TOEFL 90.',
    },
    {
      name: 'IELTS below the IELTS alternative fails',
      requirement: 'IELTS 6.5 or TOEFL 90',
      profile: { ...FULL_PROFILE, english_score: 6.0 },
      result: 'not_met',
      reason: 'IELTS 6 is below the required IELTS 6.5.',
    },
    {
      name: 'TOEFL 100 against an IELTS-only requirement is unknown (no cross-test conversion)',
      requirement: 'IELTS 6.5',
      profile: { ...FULL_PROFILE, english_test: 'toefl', english_score: 100 },
      result: 'unknown',
      reason: 'Profile has TOEFL 100, but the requirement only gives IELTS thresholds; no cross-test conversion is assumed.',
    },
    {
      name: 'TOEFL iBT wording with exact boundary',
      requirement: 'TOEFL iBT 100',
      profile: { ...FULL_PROFILE, english_test: 'toefl', english_score: 100 },
      result: 'met',
      reason: 'TOEFL 100 meets the required TOEFL 100.',
    },
    {
      name: 'Minimum ... score of ... wording',
      requirement: 'Minimum TOEFL score of 90',
      profile: { ...FULL_PROFILE, english_test: 'toefl', english_score: 110 },
      result: 'met',
      reason: 'TOEFL 110 meets the required TOEFL 90.',
    },
    {
      name: 'overall band wording',
      requirement: 'IELTS overall band 7.0',
      profile: { ...FULL_PROFILE, english_score: 7.0 },
      result: 'met',
      reason: 'IELTS 7 meets the required IELTS 7.',
    },
    {
      name: 'band conditions cannot be verified from an overall score',
      requirement: 'IELTS 6.5 overall, no band below 6.0',
      profile: { ...FULL_PROFILE, english_score: 7.5 },
      result: 'unknown',
      reason: 'Requirement "IELTS 6.5 overall, no band below 6.0" includes band/section conditions that profile data cannot verify; check manually.',
    },
    {
      name: 'section conditions cannot be verified from an overall score',
      requirement: 'TOEFL 100 with minimum 25 in each section',
      profile: { ...FULL_PROFILE, english_test: 'toefl', english_score: 110 },
      result: 'unknown',
      reason: /band\/section conditions/,
    },
    {
      name: 'unparseable requirement with a recorded test is unknown',
      requirement: 'English proficiency required',
      profile: FULL_PROFILE,
      result: 'unknown',
      reason: 'Could not compare requirement "English proficiency required" automatically; check manually.',
    },
    {
      name: 'unparseable requirement with an explicit "none" profile is not_met',
      requirement: 'English proficiency required',
      profile: { ...FULL_PROFILE, english_test: 'none', english_score: null, english_test_date: null },
      result: 'not_met',
      reason: 'Profile records no English test (none), so requirement "English proficiency required" is not met.',
    },
    {
      name: 'explicitly no English test required is met even with profile none',
      requirement: 'No English test required',
      profile: { ...FULL_PROFILE, english_test: 'none', english_score: null, english_test_date: null },
      result: 'met',
      reason: 'Requirement states that no English test is required.',
    },
    {
      name: 'explicitly no English test required is met even with an empty profile',
      requirement: 'none',
      profile: null,
      result: 'met',
      reason: 'Requirement states that no English test is required.',
    },
    {
      name: 'test recorded but score missing is unknown',
      requirement: 'IELTS 6.5',
      profile: { english_test: 'ielts' },
      result: 'unknown',
      reason: 'Profile IELTS score is not recorded; requirement minimum is IELTS 6.5.',
    },
    {
      name: 'no test recorded in profile is unknown',
      requirement: 'IELTS 6.5',
      profile: null,
      result: 'unknown',
      reason: 'Requirement "IELTS 6.5" recorded, but profile has no English test recorded.',
    },
    {
      name: 'no requirement recorded is unknown even with a strong profile',
      requirement: null,
      profile: FULL_PROFILE,
      result: 'unknown',
      reason: 'No English requirement recorded (unknown, not treated as not required).',
    },
    {
      name: 'conflicting thresholds in one text are unknown',
      requirement: 'IELTS 6.5 or IELTS 7.0',
      profile: FULL_PROFILE,
      result: 'unknown',
      reason: 'Could not compare requirement "IELTS 6.5 or IELTS 7.0" automatically; check manually.',
    },
    {
      name: 'implausible threshold is unknown',
      requirement: 'IELTS 19',
      profile: FULL_PROFILE,
      result: 'unknown',
      reason: 'Could not compare requirement "IELTS 19" automatically; check manually.',
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      const db = memoryDb();
      const id = setup(db, {
        profile: testCase.profile,
        requirements: { ...ALL_REQUIREMENTS, english_requirement: testCase.requirement },
      });
      const { body } = check(db, id);
      const english = body.checks[2];
      expect(english.requirement).toBe('english_requirement');
      expect(english.required).toBe(testCase.requirement);
      expect(english.result).toBe(testCase.result);
      if (typeof testCase.reason === 'string') {
        expect(english.reason).toBe(testCase.reason);
      } else {
        expect(english.reason).toMatch(testCase.reason);
      }
      expect(body.overall).toBe(expectedOverall(Object.values(results(body))));
      db.close();
    });
  }

  it('reports the profile English summary string in the check', () => {
    const profileText = (profile: Record<string, unknown> | null): string | null => {
      const db = memoryDb();
      const id = setup(db, { profile });
      const text = check(db, id).body.checks[2].profile;
      db.close();
      return text;
    };
    expect(profileText(FULL_PROFILE)).toBe('ielts 7.5');
    expect(profileText({ english_test: 'toefl' })).toBe('toefl (score unknown)');
    expect(profileText({ english_test: 'none' })).toBe('none');
    expect(profileText(null)).toBeNull();
  });
});

describe('eligibility_check — response contract', () => {
  it('keeps every check reason on one line and always returns the three checks in order', () => {
    const db = memoryDb();
    const id = setup(db);
    const { body, result } = check(db, id);
    expect(body.checks.map((c: { requirement: string }) => c.requirement)).toEqual([
      'min_gpa',
      'min_work_experience_months',
      'english_requirement',
    ]);
    for (const c of body.checks) {
      expect(c.reason.length).toBeGreaterThan(0);
      expect(c.reason).not.toContain('\n');
    }
    expect(body.summary).not.toContain('\n');
    expect(Object.keys(body)).toEqual(['summary', 'opportunity', 'overall', 'overall_reason', 'checks']);
    expect(result.content).toHaveLength(1);
    db.close();
  });

  it('resolves by title and reports missing or ambiguous opportunities without guessing', () => {
    const db = memoryDb();
    const id = setup(db);
    const byTitle = callTool(eligibilityCheckTool, db, { opportunity: 'msc applied data science' });
    expect(byTitle.isError).toBe(false);
    expect(byTitle.body.opportunity.id).toBe(id);

    setup(db, { title: 'MSc Applied Analytics' });
    const ambiguous = callTool(eligibilityCheckTool, db, { opportunity: 'Applied' });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.body.error.code).toBe('ambiguous');
    expect(ambiguous.body.error.candidates).toHaveLength(2);

    const missing = callTool(eligibilityCheckTool, db, { opportunity: 42 });
    expect(missing.isError).toBe(true);
    expect(missing.body.error.code).toBe('not_found');

    const invalid = callTool(eligibilityCheckTool, db, {});
    expect(invalid.isError).toBe(true);
    expect(invalid.body.error.code).toBe('invalid_input');
    db.close();
  });

  it('is declared as a read-only tool', () => {
    expect(eligibilityCheckTool.name).toBe('eligibility_check');
    expect(eligibilityCheckTool.readOnly).toBe(true);
  });
});
