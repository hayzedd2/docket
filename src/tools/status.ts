import { z } from 'zod';
import { daysBetween } from '../domain/dates.js';
import {
  getDocuments,
  getReferees,
  opportunityRefSchema,
  pluralize,
  resolveOpportunity,
} from '../domain/opportunities.js';
import { ok } from '../result.js';
import { defineTool } from './define.js';

const lastEventStatement = `SELECT type, note, created_at FROM events WHERE opportunity_id = ? ORDER BY id DESC LIMIT 1`;
const lastSubmissionStatement = `SELECT cv_version, sop_version, submitted_at FROM submissions WHERE opportunity_id = ? ORDER BY id DESC LIMIT 1`;

interface LastEvent {
  type: string;
  note: string | null;
  created_at: string;
}

interface LastSubmission {
  cv_version: string | null;
  sop_version: string | null;
  submitted_at: string;
}

function deadlineSummary(deadline: string | null, daysLeft: number | null, overdue: boolean): string {
  if (deadline === null || daysLeft === null) return 'deadline unknown';
  if (daysLeft === 0) return `deadline ${deadline} (due today)`;
  if (daysLeft > 0) return `deadline ${deadline} (in ${pluralize(daysLeft, 'day')})`;
  return `deadline ${deadline} (${pluralize(-daysLeft, 'day')} ago${overdue ? ', overdue' : ''})`;
}

export const getStatusTool = defineTool({
  name: 'get_status',
  description:
    'Get one opportunity\'s full state: status, deadline with server-computed days_left/overdue, documents, referees, last submission and last event. opportunity accepts an id or a title. days_left is negative for past deadlines; overdue is true only when the deadline has passed while status is still saved or preparing.',
  inputSchema: z.strictObject({ opportunity: opportunityRefSchema }),
  readOnly: true,
  handler(db, input, ctx) {
    const row = resolveOpportunity(db, input.opportunity);
    const today = ctx.today;

    const daysLeft = row.deadline === null ? null : daysBetween(today, row.deadline);
    const overdue = daysLeft !== null && daysLeft < 0 && (row.status === 'saved' || row.status === 'preparing');

    const documentItems = getDocuments(db, row.id).map((doc) => ({ name: doc.name, status: doc.status }));
    const documentsReady = documentItems.filter((doc) => doc.status === 'ready').length;

    const refereeItems = getReferees(db, row.id).map((ref) => ({
      name: ref.name,
      status: ref.status,
      asked_at: ref.asked_at,
    }));
    const refereesSubmitted = refereeItems.filter((ref) => ref.status === 'submitted').length;

    const lastEvent = (db.prepare(lastEventStatement).get(row.id) as LastEvent | undefined) ?? null;
    const lastSubmission = (db.prepare(lastSubmissionStatement).get(row.id) as LastSubmission | undefined) ?? null;

    const aggregator = row.source_kind === 'aggregator';
    const eventText = lastEvent ? `${lastEvent.type} (${lastEvent.created_at})` : 'none';
    let summary =
      `"${row.title}" (${row.type}): ${row.status}; ${deadlineSummary(row.deadline, daysLeft, overdue)}; ` +
      `documents ${documentsReady}/${documentItems.length} ready; ` +
      `referees ${refereesSubmitted}/${refereeItems.length} submitted; last event: ${eventText}.`;
    if (aggregator) summary += ' Flag: aggregator source - verify details on the official page.';

    return ok(summary, {
      opportunity: {
        id: row.id,
        title: row.title,
        organization: row.organization,
        type: row.type,
        status: row.status,
        deadline: row.deadline,
        days_left: daysLeft,
        overdue,
        funding: row.funding,
        source_url: row.source_url,
        source_kind: row.source_kind,
        aggregator,
        fetched_at: row.fetched_at,
        min_gpa: row.min_gpa,
        min_work_experience_months: row.min_work_experience_months,
        english_requirement: row.english_requirement,
        notes: row.notes,
      },
      documents: {
        ready: documentsReady,
        total: documentItems.length,
        items: documentItems,
      },
      referees: {
        submitted: refereesSubmitted,
        total: refereeItems.length,
        items: refereeItems,
      },
      last_event: lastEvent,
      last_submission: lastSubmission,
    });
  },
});
