import type { ToolDef } from './define.js';
import { getProfileTool } from './profile.js';

/** Every tool exposed by Docket v1, in registration order. */
export const tools: ToolDef[] = [getProfileTool];
