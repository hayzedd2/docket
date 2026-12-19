import type { OpportunityRow } from './opportunities.js';
import type { Profile } from './profile.js';

export type RequirementKey = 'min_gpa' | 'min_work_experience_months' | 'english_requirement';
export type CheckResult = 'met' | 'not_met' | 'unknown';
export type OverallEligibility = 'eligible' | 'borderline' | 'no' | 'unknown';

export interface EligibilityCheck {
  requirement: RequirementKey;
  /** The requirement as stored; null means it was never recorded. */
  required: number | string | null;
  /** The profile value compared against it; null means not recorded. */
  profile: number | string | null;
  result: CheckResult;
  reason: string;
}

export interface EligibilityReport {
  overall: OverallEligibility;
  overall_reason: string;
  checks: EligibilityCheck[];
}

export interface EnglishTarget {
  test: 'ielts' | 'toefl';
  min_score: number;
}

export type RequirementFields = Pick<
  OpportunityRow,
  'min_gpa' | 'min_work_experience_months' | 'english_requirement'
>;

const NO_ENGLISH_REQUIREMENT = [
  /^(?:none|n\/?a|not applicable|not required|no requirement|no english requirement)$/,
  /^no english(?: proficiency)?(?: test| exam)?(?: is)? required$/,
  /^no (?:english )?(?:test|exam)(?: is)? required$/,
  /^english(?: proficiency)?(?: test| exam)?(?: is)? not required$/,
];

/** True only for explicit "no English test needed" wording, never for an empty value. */
export function isNoEnglishRequirement(text: string): boolean {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, '')
    .replace(/\s+/g, ' ');
  return NO_ENGLISH_REQUIREMENT.some((pattern) => pattern.test(normalized));
}

/**
 * Requirements that add conditions on per-band / per-section scores, which the
 * profile (one overall score) cannot verify. Those must stay "unknown".
 */
const SUBSCORE_CONDITION = new RegExp(
  [
    String.raw`\bno\s+(?:band|section|component|sub-?score|skill)`,
    String.raw`\beach\s+(?:band|section|component|sub-?score|skill)`,
    String.raw`\bevery\s+(?:band|section|component|sub-?score|skill)`,
    String.raw`\b(?:band|section|component|sub-?score|skill)s?\s+(?:scores?\s+)?(?:of\s+)?(?:at\s+least|minimum|min|no\s+less|no\s+lower|below|under|above|over)\b`,
    String.raw`\b(?:at\s+least|minimum|min)\s+(?:of\s+)?(?:band|section|component|sub-?score)\b`,
    String.raw`\bsub-?scores?\b`,
  ].join('|'),
  'i',
);

const QUALIFIER = String.raw`\(?\s*(?:academic|general\s+training|overall|total|band|score|scores|minimum|min|required|at\s+least|of|internet[\s-]based|ibt|cbt|pbt)\s*\)?`;
const TEST_SCORE_SOURCE = String.raw`\b(IELTS|TOEFL(?:\s+iBT)?)\b(?:\s*${QUALIFIER}){0,6}[\s:=\-–]*(\d+(?:\.\d+)?)\b`;

/**
 * Extracts IELTS / TOEFL minimum scores from requirement text. Only accepts
 * patterns like "IELTS 6.5", "IELTS Academic 6.5", "TOEFL iBT 90",
 * "minimum TOEFL score of 90". Multiple tests are alternatives (OR). Returns
 * null when nothing reliable can be extracted, when a score is outside the
 * test's range, or when the same test is given two different thresholds.
 */
export function parseEnglishTargets(text: string): EnglishTarget[] | null {
  const pattern = new RegExp(TEST_SCORE_SOURCE, 'gi');
  const found = new Map<'ielts' | 'toefl', number>();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const test: 'ielts' | 'toefl' = match[1]!.toUpperCase().startsWith('IELTS') ? 'ielts' : 'toefl';
    const score = Number(match[2]);
    const max = test === 'ielts' ? 9 : 120;
    if (!Number.isFinite(score) || score <= 0 || score > max) return null;
    const existing = found.get(test);
    if (existing !== undefined && existing !== score) return null;
    found.set(test, score);
  }
  if (found.size === 0) return null;
  return [...found.entries()].map(([test, min_score]) => ({ test, min_score }));
}

export function formatEnglishProfile(profile: Profile): string | null {
  if (profile.english_test === null) return null;
  if (profile.english_test === 'none') return 'none';
  return profile.english_score === null
    ? `${profile.english_test} (score unknown)`
    : `${profile.english_test} ${profile.english_score}`;
}

function checkGpa(row: RequirementFields, profile: Profile): EligibilityCheck {
  const required = row.min_gpa;
  const value = profile.gpa;
  const base = { requirement: 'min_gpa' as const, required, profile: value };
  if (required === null) {
    return { ...base, result: 'unknown', reason: 'No minimum GPA recorded (unknown, not treated as not required).' };
  }
  if (value === null) {
    return { ...base, result: 'unknown', reason: `Minimum GPA ${required} recorded, but profile GPA is not recorded.` };
  }
  if (profile.gpa_scale === null) {
    return {
      ...base,
      result: 'unknown',
      reason: `Profile GPA ${value} has no gpa_scale recorded, so it cannot be compared with minimum ${required}.`,
    };
  }
  if (value >= required) {
    return { ...base, result: 'met', reason: `GPA ${value}/${profile.gpa_scale} meets minimum ${required}.` };
  }
  return { ...base, result: 'not_met', reason: `GPA ${value}/${profile.gpa_scale} is below minimum ${required}.` };
}

function checkWorkExperience(row: RequirementFields, profile: Profile): EligibilityCheck {
  const required = row.min_work_experience_months;
  const value = profile.work_experience_months;
  const base = { requirement: 'min_work_experience_months' as const, required, profile: value };
  if (required === null) {
    return {
      ...base,
      result: 'unknown',
      reason: 'No minimum work experience recorded (unknown, not treated as not required).',
    };
  }
  if (value === null) {
    return {
      ...base,
      result: 'unknown',
      reason: `Minimum ${required} months work experience recorded, but profile work_experience_months is not recorded.`,
    };
  }
  if (value >= required) {
    return { ...base, result: 'met', reason: `${value} months work experience meets the required ${required} months.` };
  }
  return { ...base, result: 'not_met', reason: `${value} months work experience is below the required ${required} months.` };
}

function checkEnglish(row: RequirementFields, profile: Profile): EligibilityCheck {
  const text = row.english_requirement?.trim() ?? '';
  const profileText = formatEnglishProfile(profile);
  const base = { requirement: 'english_requirement' as const, required: null as string | null, profile: profileText };

  if (text.length === 0) {
    return {
      ...base,
      required: null,
      result: 'unknown',
      reason: 'No English requirement recorded (unknown, not treated as not required).',
    };
  }
  if (isNoEnglishRequirement(text)) {
    return { ...base, required: text, result: 'met', reason: 'Requirement states that no English test is required.' };
  }
  if (profile.english_test === null) {
    return {
      ...base,
      required: text,
      result: 'unknown',
      reason: `Requirement "${text}" recorded, but profile has no English test recorded.`,
    };
  }
  if (profile.english_test === 'none') {
    return {
      ...base,
      required: text,
      result: 'not_met',
      reason: `Profile records no English test (none), so requirement "${text}" is not met.`,
    };
  }

  const testName = profile.english_test.toUpperCase();
  const scoreText = profile.english_score === null ? 'score not recorded' : String(profile.english_score);

  if (SUBSCORE_CONDITION.test(text)) {
    return {
      ...base,
      required: text,
      result: 'unknown',
      reason: `Requirement "${text}" includes band/section conditions that profile data cannot verify; check manually.`,
    };
  }

  const targets = parseEnglishTargets(text);
  if (targets === null) {
    return {
      ...base,
      required: text,
      result: 'unknown',
      reason: `Could not compare requirement "${text}" automatically; check manually.`,
    };
  }

  const matching = targets.filter((target) => target.test === profile.english_test);
  if (matching.length === 0) {
    const requiredTests = [...new Set(targets.map((target) => target.test.toUpperCase()))].join('/');
    return {
      ...base,
      required: text,
      result: 'unknown',
      reason: `Profile has ${testName} ${scoreText}, but the requirement only gives ${requiredTests} thresholds; no cross-test conversion is assumed.`,
    };
  }
  // Alternatives are OR-ed, so the lowest threshold for the profile's test is the easiest to satisfy.
  const easiest = matching.reduce((lowest, target) => (target.min_score < lowest.min_score ? target : lowest));

  if (profile.english_score === null) {
    return {
      ...base,
      required: text,
      result: 'unknown',
      reason: `Profile ${testName} score is not recorded; requirement minimum is ${testName} ${easiest.min_score}.`,
    };
  }
  if (profile.english_score >= easiest.min_score) {
    return {
      ...base,
      required: text,
      result: 'met',
      reason: `${testName} ${profile.english_score} meets the required ${testName} ${easiest.min_score}.`,
    };
  }
  return {
    ...base,
    required: text,
    result: 'not_met',
    reason: `${testName} ${profile.english_score} is below the required ${testName} ${easiest.min_score}.`,
  };
}

/** Evaluates all three requirement checks and derives the overall verdict in code. */
export function evaluateEligibility(row: RequirementFields, profile: Profile): EligibilityReport {
  const checks: EligibilityCheck[] = [checkGpa(row, profile), checkWorkExperience(row, profile), checkEnglish(row, profile)];
  const notMet = checks.filter((check) => check.result === 'not_met');
  const met = checks.filter((check) => check.result === 'met');
  const unknown = checks.filter((check) => check.result === 'unknown');

  let overall: OverallEligibility;
  let overall_reason: string;
  if (notMet.length > 0) {
    overall = 'no';
    overall_reason = 'At least one recorded requirement is not met.';
  } else if (unknown.length === 0) {
    overall = 'eligible';
    overall_reason = 'All recorded requirements are met.';
  } else if (met.length > 0) {
    overall = 'borderline';
    overall_reason = 'Meets every verified requirement, but at least one requirement is unknown.';
  } else {
    overall = 'unknown';
    overall_reason = 'No requirement could be verified because requirement or profile data is missing.';
  }
  return { overall, overall_reason, checks };
}
