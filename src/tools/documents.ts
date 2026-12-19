import { z } from 'zod';
import { daysBetween } from '../domain/dates.js';
import {
  getDocuments,
  getReferees,
  opportunityRefSchema,
  pluralize,
  resolveOpportunity,
  type RefereeStatus,
} from '../domain/opportunities.js';
import { ok } from '../result.js';
import { defineTool } from './define.js';

const SUMMARY_LIMIT = 3;

function refereeWaitText(referee: { status: RefereeStatus; asked_at: string | null }, today: string): string {
  const status = referee.status.replace('_', ' ');
  if (referee.asked_at === null) {
    return referee.status === 'asked' ? 'asked, date unknown' : status;
  }
  const days = daysBetween(referee.asked_at, today);
  const ago = days === 0 ? 'asked today' : `asked ${pluralize(days, 'day')} ago`;
  return referee.status === 'asked' ? ago : `${status} (${ago})`;
}

export const missingDocumentsTool = defineTool({
  name: 'missing_documents',
  description:
    'List what is not ready yet for one opportunity: documents whose status is not "ready" (needed or drafting) and referees whose status is not "submitted" (not_asked, asked, confirmed). opportunity accepts an id or a title. For referees with an asked_at date, days_waiting is computed by the server.',
  inputSchema: z.strictObject({ opportunity: opportunityRefSchema }),
  readOnly: true,
  handler(db, input, ctx) {
    const row = resolveOpportunity(db, input.opportunity);
    const allDocuments = getDocuments(db, row.id);
    const allReferees = getReferees(db, row.id);

    const documents = allDocuments
      .filter((doc) => doc.status !== 'ready')
      .map((doc) => ({ name: doc.name, status: doc.status }));
    const referees = allReferees
      .filter((ref) => ref.status !== 'submitted')
      .map((ref) => ({
        name: ref.name,
        status: ref.status,
        asked_at: ref.asked_at,
        days_waiting: ref.asked_at === null ? null : daysBetween(ref.asked_at, ctx.today),
      }));

    const counts = {
      documents_missing: documents.length,
      documents_ready: allDocuments.length - documents.length,
      referees_missing: referees.length,
      referees_submitted: allReferees.length - referees.length,
    };

    const parts: string[] = [];
    if (documents.length > 0) {
      const listed = documents
        .slice(0, SUMMARY_LIMIT)
        .map((doc) => `${doc.name}: ${doc.status}`)
        .join(', ');
      const more = documents.length > SUMMARY_LIMIT ? `, +${documents.length - SUMMARY_LIMIT} more` : '';
      parts.push(`${pluralize(documents.length, 'document')} (${listed}${more})`);
    }
    if (referees.length > 0) {
      const listed = referees
        .slice(0, SUMMARY_LIMIT)
        .map((ref) => `${ref.name}: ${refereeWaitText(ref, ctx.today)}`)
        .join('; ');
      const more = referees.length > SUMMARY_LIMIT ? `; +${referees.length - SUMMARY_LIMIT} more` : '';
      parts.push(`${pluralize(referees.length, 'referee')} (${listed}${more})`);
    }

    let summary: string;
    if (parts.length > 0) {
      summary = `"${row.title}" still needs ${parts.join(' and ')}.`;
    } else if (allDocuments.length === 0 && allReferees.length === 0) {
      summary = `Nothing missing for "${row.title}", but no documents or referees are tracked yet (use log_event to add them if any are required).`;
    } else {
      summary = `Nothing missing for "${row.title}": ${allDocuments.length}/${allDocuments.length} documents ready, ${allReferees.length}/${allReferees.length} referees submitted.`;
    }

    return ok(summary, {
      opportunity: { id: row.id, title: row.title },
      documents,
      referees,
      counts,
    });
  },
});
