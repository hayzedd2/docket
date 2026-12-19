import { z } from 'zod';
import { toIsoDateInTimeZone } from '../domain/clock.js';
import { daysBetween } from '../domain/dates.js';
import {
  OPPORTUNITY_STATUSES,
  OPPORTUNITY_TYPES,
  SOURCE_KINDS,
  pluralize,
  type OpportunityStatus,
  type OpportunityType,
  type SourceKind,
} from '../domain/opportunities.js';
import { ok } from '../result.js';
import { defineTool } from './define.js';

const SUMMARY_LIMIT = 5;

const statusFilterSchema = z.union([
  z.enum(OPPORTUNITY_STATUSES),
  z.array(z.enum(OPPORTUNITY_STATUSES)).min(1, 'status array must contain at least one status'),
]);

export const listOpportunitiesSchema = z.strictObject({
  status: statusFilterSchema.optional(),
  type: z.enum(OPPORTUNITY_TYPES).optional(),
  source_kind: z.enum(SOURCE_KINDS).optional(),
  stale_for_days: z
    .number()
    .int('stale_for_days must be a whole number')
    .min(0, 'stale_for_days cannot be negative')
    .max(3650, 'stale_for_days must be 3650 or less')
    .optional(),
  limit: z
    .number()
    .int('limit must be a whole number')
    .min(1, 'limit must be at least 1')
    .max(200, 'limit must be 200 or less')
    .default(50),
});

export type ListOpportunitiesInput = z.infer<typeof listOpportunitiesSchema>;

interface QueryRow {
  id: number;
  title: string;
  organization: string | null;
  type: OpportunityType;
  status: OpportunityStatus;
  deadline: string | null;
  source_kind: SourceKind;
  created_at: string;
  last_event_at: string | null;
}

export interface ListedOpportunity {
  id: number;
  title: string;
  organization: string | null;
  type: OpportunityType;
  status: OpportunityStatus;
  deadline: string | null;
  days_left: number | null;
  overdue: boolean;
  source_kind: SourceKind;
  days_since_last_event: number;
}

function describeDeadline(item: ListedOpportunity): string {
  if (item.deadline === null || item.days_left === null) return 'no deadline';
  if (item.days_left === 0) return `deadline ${item.deadline}, due today`;
  if (item.days_left > 0) return `deadline ${item.deadline}, in ${pluralize(item.days_left, 'day')}`;
  return `deadline ${item.deadline}, ${pluralize(-item.days_left, 'day')} ago${item.overdue ? ', overdue' : ''}`;
}

export const listOpportunitiesTool = defineTool({
  name: 'list_opportunities',
  description:
    'List opportunities of any status, sorted by deadline ascending (no deadline last) then id. Optional filters: status (one value or an array of values), type (job|scholarship|program), source_kind (official|aggregator|unknown), stale_for_days (only opportunities with no event for at least N days), limit (default 50, max 200). Each row includes server-computed days_left (null when no deadline, negative when past), overdue (past deadline while still saved/preparing) and days_since_last_event (calendar days in the DOCKET_TZ timezone).',
  inputSchema: listOpportunitiesSchema,
  readOnly: true,
  handler(db, input, ctx) {
    const today = ctx.today;
    const statuses =
      input.status === undefined
        ? null
        : Array.isArray(input.status)
          ? [...new Set(input.status)]
          : [input.status];

    const where: string[] = [];
    const params: string[] = [];
    if (statuses !== null) {
      where.push(`o.status IN (${statuses.map(() => '?').join(', ')})`);
      params.push(...statuses);
    }
    if (input.type !== undefined) {
      where.push('o.type = ?');
      params.push(input.type);
    }
    if (input.source_kind !== undefined) {
      where.push('o.source_kind = ?');
      params.push(input.source_kind);
    }

    const rows = db
      .prepare(
        `SELECT o.id, o.title, o.organization, o.type, o.status, o.deadline, o.source_kind, o.created_at,
                (SELECT e.created_at FROM events e WHERE e.opportunity_id = o.id ORDER BY e.id DESC LIMIT 1) AS last_event_at
         FROM opportunities o
         ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY (o.deadline IS NULL) ASC, o.deadline ASC, o.id ASC`,
      )
      .all(...params) as QueryRow[];

    const items: ListedOpportunity[] = rows.map((row) => {
      const daysLeft = row.deadline === null ? null : daysBetween(today, row.deadline);
      const lastEventDate = toIsoDateInTimeZone(
        new Date(row.last_event_at ?? row.created_at),
        ctx.timeZone,
      );
      return {
        id: row.id,
        title: row.title,
        organization: row.organization,
        type: row.type,
        status: row.status,
        deadline: row.deadline,
        days_left: daysLeft,
        overdue: daysLeft !== null && daysLeft < 0 && (row.status === 'saved' || row.status === 'preparing'),
        source_kind: row.source_kind,
        days_since_last_event: daysBetween(lastEventDate, today),
      };
    });

    const staleForDays = input.stale_for_days;
    const matching =
      staleForDays === undefined
        ? items
        : items.filter((item) => item.days_since_last_event >= staleForDays);
    const total = matching.length;
    const opportunities = matching.slice(0, input.limit);

    const filterParts: string[] = [];
    if (statuses !== null) filterParts.push(`status ${statuses.join('/')}`);
    if (input.type !== undefined) filterParts.push(`type ${input.type}`);
    if (input.source_kind !== undefined) filterParts.push(`source_kind ${input.source_kind}`);
    if (staleForDays !== undefined) filterParts.push(`stale_for_days ${staleForDays}`);

    let summary: string;
    if (total === 0) {
      summary =
        filterParts.length === 0
          ? 'No opportunities tracked yet. Use add_opportunity to add one.'
          : `No opportunities match the filters (${filterParts.join(', ')}).`;
    } else {
      const listed = opportunities
        .slice(0, SUMMARY_LIMIT)
        .map((item) => {
          const quiet =
            staleForDays === undefined ? '' : `, quiet ${pluralize(item.days_since_last_event, 'day')}`;
          return `#${item.id} "${item.title}" (${item.status}, ${describeDeadline(item)}${quiet})`;
        })
        .join(', ');
      const more = opportunities.length > SUMMARY_LIMIT ? `, +${opportunities.length - SUMMARY_LIMIT} more` : '';
      const matching = filterParts.length > 0 ? ` matching ${filterParts.join(', ')}` : '';
      const prefix =
        total > opportunities.length
          ? `Showing ${opportunities.length} of ${total} opportunities${matching} (limit ${input.limit}): `
          : `${pluralize(total, 'opportunity', 'opportunities')}${matching}: `;
      summary = `${prefix}${listed}${more}.`;
    }

    return ok(summary, {
      today,
      count: opportunities.length,
      total,
      limit: input.limit,
      opportunities,
    });
  },
});
