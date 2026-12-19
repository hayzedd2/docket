import { z } from 'zod';
import { evaluateEligibility } from '../domain/eligibility.js';
import { opportunityRefSchema, resolveOpportunity } from '../domain/opportunities.js';
import { getProfileRow, toProfile } from '../domain/profile.js';
import { ok } from '../result.js';
import { defineTool } from './define.js';

export const eligibilityCheckTool = defineTool({
  name: 'eligibility_check',
  description:
    'Compare one opportunity\'s stored requirements (min_gpa, min_work_experience_months, english_requirement) with the saved profile. Returns per-requirement met | not_met | unknown with a reason, plus overall eligible | borderline | no | unknown. Missing (null) requirements or profile data are unknown, never guessed; english_requirement is parsed conservatively (e.g. "IELTS 6.5 or TOEFL 90") and becomes unknown when it cannot be verified. opportunity accepts an id or a title.',
  inputSchema: z.strictObject({ opportunity: opportunityRefSchema }),
  readOnly: true,
  handler(db, input) {
    const row = resolveOpportunity(db, input.opportunity);
    const profile = toProfile(getProfileRow(db));
    const report = evaluateEligibility(row, profile);

    const names = (result: string): string => {
      const list = report.checks.filter((check) => check.result === result).map((check) => check.requirement);
      return list.length > 0 ? list.join(', ') : 'none';
    };
    const summary =
      `Eligibility for "${row.title}": ${report.overall} ` +
      `(met: ${names('met')}; not_met: ${names('not_met')}; unknown: ${names('unknown')}). ` +
      report.overall_reason;

    return ok(summary, {
      opportunity: { id: row.id, title: row.title },
      overall: report.overall,
      overall_reason: report.overall_reason,
      checks: report.checks,
    });
  },
});
