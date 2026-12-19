import { z } from 'zod';
import { getProfileRow, profileSummary, toProfile } from '../domain/profile.js';
import { ok } from '../result.js';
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
