import { z } from 'zod';
import { addDays, daysBetween } from '../domain/dates.js';
import { pluralize, type OpportunityStatus, type OpportunityType, type SourceKind } from '../domain/opportunities.js';
import { ok } from '../result.js';
import { defineTool } from './define.js';

const SUMMARY_LIMIT = 5;

const nextDeadlinesSchema = z.strictObject({
  days: z
    .number()
    .int('days must be a whole number')
    .min(0, 'days cannot be negative')
    .max(3650, 'days must be 3650 or less')
    .default(14),
});

interface DeadlineRow {
  id: number;
  title: string;
  organization: string | null;
  type: OpportunityType;
  status: OpportunityStatus;
  deadline: string;
  source_kind: SourceKind;
}

export const nextDeadlinesTool = defineTool({
  name: 'next_deadlines',
  description:
    'List upcoming deadlines from today through today+days (default 14, 0 = today only), soonest first. Includes only actionable opportunities (status saved or preparing). Past deadlines and opportunities without a deadline are excluded. days_left is computed by the server from today (UTC).',
  inputSchema: nextDeadlinesSchema,
  readOnly: true,
  handler(db, input, ctx) {
    const today = ctx.today;
    const until = addDays(today, input.days);

    const rows = db
      .prepare(
        `SELECT id, title, organization, type, status, deadline, source_kind
         FROM opportunities
         WHERE deadline IS NOT NULL
           AND deadline >= ?
           AND deadline <= ?
           AND status IN ('saved', 'preparing')
         ORDER BY deadline ASC, id ASC`,
      )
      .all(today, until) as DeadlineRow[];

    const deadlines = rows.map((row) => ({
      id: row.id,
      title: row.title,
      organization: row.organization,
      type: row.type,
      status: row.status,
      source_kind: row.source_kind,
      deadline: row.deadline,
      days_left: daysBetween(today, row.deadline),
    }));

    const window = input.days === 0 ? `today (${today})` : `the next ${pluralize(input.days, 'day')} (${today} to ${until})`;
    let summary: string;
    if (deadlines.length === 0) {
      summary = `No upcoming deadlines in ${window}.`;
    } else {
      const listed = deadlines
        .slice(0, SUMMARY_LIMIT)
        .map((item) =>
          item.days_left === 0 ? `#${item.id} "${item.title}" due today` : `#${item.id} "${item.title}" in ${pluralize(item.days_left, 'day')}`,
        )
        .join(', ');
      const more = deadlines.length > SUMMARY_LIMIT ? `, +${deadlines.length - SUMMARY_LIMIT} more` : '';
      summary = `${pluralize(deadlines.length, 'deadline')} in ${window}: ${listed}${more}.`;
    }

    return ok(summary, {
      today,
      days: input.days,
      until,
      count: deadlines.length,
      deadlines,
    });
  },
});
