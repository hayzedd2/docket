import { describe, expect, it } from 'vitest';
import { isNoEnglishRequirement, parseEnglishTargets } from '../src/domain/eligibility.js';

describe('parseEnglishTargets', () => {
  it('parses simple IELTS and TOEFL thresholds', () => {
    expect(parseEnglishTargets('IELTS 6.5')).toEqual([{ test: 'ielts', min_score: 6.5 }]);
    expect(parseEnglishTargets('TOEFL 90')).toEqual([{ test: 'toefl', min_score: 90 }]);
    expect(parseEnglishTargets('minimum IELTS 7')).toEqual([{ test: 'ielts', min_score: 7 }]);
  });

  it('treats multiple tests as alternatives', () => {
    expect(parseEnglishTargets('IELTS 6.5 or TOEFL 90')).toEqual([
      { test: 'ielts', min_score: 6.5 },
      { test: 'toefl', min_score: 90 },
    ]);
    expect(parseEnglishTargets('TOEFL iBT 100 or IELTS 7.0')).toEqual([
      { test: 'toefl', min_score: 100 },
      { test: 'ielts', min_score: 7 },
    ]);
    expect(parseEnglishTargets('IELTS: 6.5 / TOEFL: 90')).toEqual([
      { test: 'ielts', min_score: 6.5 },
      { test: 'toefl', min_score: 90 },
    ]);
  });

  it('handles common qualifier wording', () => {
    expect(parseEnglishTargets('IELTS Academic 6.5')).toEqual([{ test: 'ielts', min_score: 6.5 }]);
    expect(parseEnglishTargets('IELTS (Academic) 6.5')).toEqual([{ test: 'ielts', min_score: 6.5 }]);
    expect(parseEnglishTargets('IELTS overall band 7.0')).toEqual([{ test: 'ielts', min_score: 7 }]);
    expect(parseEnglishTargets('Minimum TOEFL score of 90')).toEqual([{ test: 'toefl', min_score: 90 }]);
    expect(parseEnglishTargets('TOEFL internet-based 100')).toEqual([{ test: 'toefl', min_score: 100 }]);
    expect(parseEnglishTargets('IELTS 6.5 overall, no band below 6.0')).toEqual([{ test: 'ielts', min_score: 6.5 }]);
  });

  it('returns null for text it cannot reliably parse', () => {
    expect(parseEnglishTargets('English proficiency required')).toBeNull();
    expect(parseEnglishTargets('Strong written and spoken English')).toBeNull();
    expect(parseEnglishTargets('IELTS or TOEFL required')).toBeNull();
    expect(parseEnglishTargets('')).toBeNull();
    expect(parseEnglishTargets('TOEFL waiver possible')).toBeNull();
  });

  it('returns null for implausible or conflicting thresholds instead of guessing', () => {
    expect(parseEnglishTargets('IELTS 9.5')).toBeNull();
    expect(parseEnglishTargets('TOEFL 121')).toBeNull();
    expect(parseEnglishTargets('IELTS 0')).toBeNull();
    expect(parseEnglishTargets('IELTS 6.5 or IELTS 7.0')).toBeNull();
  });

  it('accepts the same threshold repeated', () => {
    expect(parseEnglishTargets('IELTS 6.5 (minimum IELTS 6.5)')).toEqual([{ test: 'ielts', min_score: 6.5 }]);
  });

  it('accepts boundary scores', () => {
    expect(parseEnglishTargets('IELTS 9')).toEqual([{ test: 'ielts', min_score: 9 }]);
    expect(parseEnglishTargets('TOEFL 120')).toEqual([{ test: 'toefl', min_score: 120 }]);
  });
});

describe('isNoEnglishRequirement', () => {
  it('recognizes explicit "no test required" wording', () => {
    for (const text of [
      'none',
      'None.',
      'N/A',
      'not required',
      'Not applicable',
      'no requirement',
      'No English test required',
      'No English test is required.',
      'no English proficiency test is required',
      'English test not required',
    ]) {
      expect(isNoEnglishRequirement(text), text).toBe(true);
    }
  });

  it('does not treat empty or real requirements as "no requirement"', () => {
    for (const text of ['', '   ', 'IELTS 6.5', 'English proficiency required', 'No band below 6.0 required']) {
      expect(isNoEnglishRequirement(text), text).toBe(false);
    }
  });
});
