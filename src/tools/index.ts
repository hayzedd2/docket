import type { ToolDef } from './define.js';
import { nextDeadlinesTool } from './deadlines.js';
import { missingDocumentsTool } from './documents.js';
import { eligibilityCheckTool } from './eligibility.js';
import { logEventTool } from './events.js';
import { listOpportunitiesTool } from './list.js';
import { addOpportunityTool, updateOpportunityTool } from './opportunities.js';
import { getProfileTool, updateProfileTool } from './profile.js';
import { getStatusTool } from './status.js';

/** Every tool exposed by Docket, in registration order. */
export const tools: ToolDef[] = [
  getProfileTool,
  updateProfileTool,
  addOpportunityTool,
  nextDeadlinesTool,
  missingDocumentsTool,
  getStatusTool,
  eligibilityCheckTool,
  logEventTool,
  listOpportunitiesTool,
  updateOpportunityTool,
];
