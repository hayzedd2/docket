import { z } from 'zod';
import {
  DOCUMENT_STATUSES,
  EVENT_TYPES,
  OPPORTUNITY_STATUSES,
  REFEREE_STATUSES,
  opportunityRefSchema,
  resolveOpportunity,
  type DocumentStatus,
  type OpportunityStatus,
  type RefereeStatus,
} from '../domain/opportunities.js';
import { isoDateSchema } from '../domain/schemas.js';
import { DocketError, ok } from '../result.js';
import { defineTool } from './define.js';

const nonEmptyText = (max: number) => z.string().trim().min(1, 'must not be empty').max(max);

const documentChangeSchema = z.strictObject({
  name: nonEmptyText(120),
  status: z.enum(DOCUMENT_STATUSES),
});

const refereeChangeSchema = z.strictObject({
  name: nonEmptyText(120),
  status: z.enum(REFEREE_STATUSES),
  asked_at: isoDateSchema.nullable().optional(),
});

const submissionInputSchema = z.strictObject({
  cv_version: nonEmptyText(120).nullable().optional(),
  sop_version: nonEmptyText(120).nullable().optional(),
  submitted_at: isoDateSchema.nullable().optional(),
});

export const logEventSchema = z.strictObject({
  opportunity: opportunityRefSchema,
  type: z.enum(EVENT_TYPES),
  note: z.string().trim().min(1, 'note must not be empty; omit it instead').max(2000).nullable().optional(),
  status: z.enum(OPPORTUNITY_STATUSES).optional(),
  document: documentChangeSchema.optional(),
  referee: refereeChangeSchema.optional(),
  submission: submissionInputSchema.optional(),
  dry_run: z.boolean().default(false),
});

export type LogEventInput = z.infer<typeof logEventSchema>;

/** Structured description of one thing a log_event call changed (or would change). */
type Change =
  | { kind: 'status'; from: OpportunityStatus; to: OpportunityStatus; changed: boolean }
  | { kind: 'document'; action: 'created' | 'updated' | 'unchanged'; name: string; from: DocumentStatus | null; to: DocumentStatus }
  | {
      kind: 'referee';
      action: 'created' | 'updated' | 'unchanged';
      name: string;
      from: { status: RefereeStatus; asked_at: string | null } | null;
      to: { status: RefereeStatus; asked_at: string | null };
    }
  | {
      kind: 'submission';
      action: 'recorded';
      cv_version: string | null;
      sop_version: string | null;
      submitted_at: string;
    }
  | { kind: 'note' };

interface Plan {
  eventNote: string;
  changes: Change[];
  /** Summary when the call is executed. */
  real: string;
  /** Summary when dry_run is true. */
  dry: string;
  /** Applies state mutations, excluding the event row and updated_at (done by the caller). */
  apply: () => void;
  bumpsUpdatedAt: boolean;
  data: Record<string, unknown>;
}

type PayloadKey = 'status' | 'document' | 'referee' | 'submission';

const PAYLOAD_FOR_TYPE: Record<string, PayloadKey> = {
  status_change: 'status',
  document_update: 'document',
  referee_update: 'referee',
  submission: 'submission',
};

const TYPE_FOR_PAYLOAD: Record<PayloadKey, string> = {
  status: 'status_change',
  document: 'document_update',
  referee: 'referee_update',
  submission: 'submission',
};

function assertPayloadMatchesType(input: LogEventInput): void {
  const allowed = PAYLOAD_FOR_TYPE[input.type];
  const provided = (Object.keys(TYPE_FOR_PAYLOAD) as PayloadKey[]).filter((key) => input[key] !== undefined);
  for (const key of provided) {
    if (key !== allowed) {
      throw new DocketError(
        'invalid_input',
        `type "${input.type}" does not accept "${key}"; use type "${TYPE_FOR_PAYLOAD[key]}" for that.`,
      );
    }
  }
}

function withOptionalNote(note: string | undefined, auto: string): string {
  return note ? `${note} [${auto}]` : auto;
}

function clip(text: string, max = 120): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

const UNCHANGED_EVENT_SUFFIX = 'event logged.';

export const logEventTool = defineTool({
  name: 'log_event',
  description:
    'Record an event on one opportunity and apply related state changes. type is one of: note (needs note; event only), status_change (needs status), document_update (needs document {name,status}; creates the document if new, matches names case-insensitively), referee_update (needs referee {name,status,asked_at?}; creates if new; asked_at defaults to today when first marked asked/confirmed/submitted, is kept otherwise, and must be null for not_asked), submission (optional submission {cv_version,sop_version,submitted_at}; submitted_at defaults to today; moves status saved/preparing -> submitted, otherwise leaves status as is). note is optional free text for structured types. opportunity accepts an id or a title. Supports dry_run.',
  inputSchema: logEventSchema,
  readOnly: false,
  handler(db, input, ctx) {
    const row = resolveOpportunity(db, input.opportunity);
    const label = `#${row.id} "${row.title}"`;
    const note = input.note ?? undefined;
    const type = input.type;

    assertPayloadMatchesType(input);

    let plan: Plan;

    if (type === 'note') {
      if (note === undefined) {
        throw new DocketError('invalid_input', 'type "note" requires a non-empty "note".');
      }
      plan = {
        eventNote: note,
        changes: [{ kind: 'note' }],
        real: `Logged note on ${label}: "${clip(note)}".`,
        dry: `Dry run: would log note on ${label}: "${clip(note)}".`,
        apply: () => {},
        bumpsUpdatedAt: false,
        data: {},
      };
    } else if (type === 'status_change') {
      if (input.status === undefined) {
        throw new DocketError('invalid_input', 'type "status_change" requires "status".');
      }
      const from = row.status;
      const to = input.status;
      const changed = from !== to;
      const auto = changed ? `status ${from} -> ${to}` : `status unchanged (${to})`;
      plan = {
        eventNote: withOptionalNote(note, auto),
        changes: [{ kind: 'status', from, to, changed }],
        real: changed ? `Updated ${label}: status ${from} -> ${to}.` : `No state change: ${label} is already ${to}; ${UNCHANGED_EVENT_SUFFIX}`,
        dry: changed
          ? `Dry run: would update ${label}: status ${from} -> ${to}.`
          : `Dry run: ${label} is already ${to}; would log event only.`,
        apply: () => {
          if (changed) db.prepare('UPDATE opportunities SET status = ? WHERE id = ?').run(to, row.id);
        },
        bumpsUpdatedAt: changed,
        data: { status: to, previous_status: from },
      };
    } else if (type === 'document_update') {
      const requested = input.document;
      if (!requested) {
        throw new DocketError('invalid_input', 'type "document_update" requires "document": {name, status}.');
      }
      const existing = db
        .prepare('SELECT id, name, status FROM documents WHERE opportunity_id = ? AND name = ? COLLATE NOCASE')
        .get(row.id, requested.name) as { id: number; name: string; status: DocumentStatus } | undefined;

      if (!existing) {
        const auto = `document "${requested.name}" added (${requested.status})`;
        plan = {
          eventNote: withOptionalNote(note, auto),
          changes: [{ kind: 'document', action: 'created', name: requested.name, from: null, to: requested.status }],
          real: `Added document "${requested.name}" (${requested.status}) to ${label}.`,
          dry: `Dry run: would add document "${requested.name}" (${requested.status}) to ${label}.`,
          apply: () => {
            db.prepare('INSERT INTO documents (opportunity_id, name, status) VALUES (?, ?, ?)').run(
              row.id,
              requested.name,
              requested.status,
            );
          },
          bumpsUpdatedAt: true,
          data: { document: { name: requested.name, status: requested.status } },
        };
      } else {
        const name = existing.name;
        const changed = existing.status !== requested.status;
        if (changed) {
          const auto = `document "${name}": ${existing.status} -> ${requested.status}`;
          plan = {
            eventNote: withOptionalNote(note, auto),
            changes: [{ kind: 'document', action: 'updated', name, from: existing.status, to: requested.status }],
            real: `Updated document "${name}" on ${label}: ${existing.status} -> ${requested.status}.`,
            dry: `Dry run: would update document "${name}" on ${label}: ${existing.status} -> ${requested.status}.`,
            apply: () => {
              db.prepare('UPDATE documents SET status = ? WHERE id = ?').run(requested.status, existing.id);
            },
            bumpsUpdatedAt: true,
            data: { document: { name, status: requested.status } },
          };
        } else {
          const auto = `document "${name}" unchanged (${requested.status})`;
          plan = {
            eventNote: withOptionalNote(note, auto),
            changes: [{ kind: 'document', action: 'unchanged', name, from: existing.status, to: requested.status }],
            real: `No state change: document "${name}" on ${label} is already ${requested.status}; ${UNCHANGED_EVENT_SUFFIX}`,
            dry: `Dry run: document "${name}" on ${label} is already ${requested.status}; would log event only.`,
            apply: () => {},
            bumpsUpdatedAt: false,
            data: { document: { name, status: requested.status } },
          };
        }
      }
    } else if (type === 'referee_update') {
      const requested = input.referee;
      if (!requested) {
        throw new DocketError('invalid_input', 'type "referee_update" requires "referee": {name, status, asked_at?}.');
      }
      const existing = db
        .prepare('SELECT id, name, status, asked_at FROM referees WHERE opportunity_id = ? AND name = ? COLLATE NOCASE')
        .get(row.id, requested.name) as
        | { id: number; name: string; status: RefereeStatus; asked_at: string | null }
        | undefined;

      const prevStatus: RefereeStatus = existing?.status ?? 'not_asked';
      const prevAskedAt: string | null = existing?.asked_at ?? null;

      let nextAskedAt: string | null;
      if (requested.asked_at !== undefined) {
        nextAskedAt = requested.asked_at;
      } else if (requested.status === 'not_asked') {
        nextAskedAt = null;
      } else if (existing && existing.asked_at !== null) {
        nextAskedAt = existing.asked_at;
      } else if (existing && existing.status !== 'not_asked') {
        // Already beyond "not_asked" with an unknown ask date: keep it unknown.
        nextAskedAt = null;
      } else {
        // First time this referee is recorded as asked (now).
        nextAskedAt = ctx.today;
      }

      if (requested.status === 'not_asked' && nextAskedAt !== null) {
        throw new DocketError(
          'invalid_input',
          `referee "${requested.name}": asked_at must be null when status is not_asked.`,
        );
      }
      if (nextAskedAt !== null && nextAskedAt > ctx.today) {
        throw new DocketError(
          'invalid_input',
          `referee "${requested.name}": asked_at ${nextAskedAt} is in the future (today is ${ctx.today}).`,
        );
      }

      const name = existing?.name ?? requested.name;
      const to = { status: requested.status, asked_at: nextAskedAt };

      if (!existing) {
        const auto = `referee "${name}" added (${to.status}, asked_at ${to.asked_at ?? 'unknown'})`;
        plan = {
          eventNote: withOptionalNote(note, auto),
          changes: [{ kind: 'referee', action: 'created', name, from: null, to }],
          real: `Added referee "${name}" (${to.status}, asked_at ${to.asked_at ?? 'unknown'}) to ${label}.`,
          dry: `Dry run: would add referee "${name}" (${to.status}, asked_at ${to.asked_at ?? 'unknown'}) to ${label}.`,
          apply: () => {
            db.prepare('INSERT INTO referees (opportunity_id, name, status, asked_at) VALUES (?, ?, ?, ?)').run(
              row.id,
              name,
              to.status,
              to.asked_at,
            );
          },
          bumpsUpdatedAt: true,
          data: { referee: { name, ...to } },
        };
      } else {
        const statusChanged = existing.status !== to.status;
        const dateChanged = existing.asked_at !== to.asked_at;
        if (statusChanged || dateChanged) {
          const prevText = prevAskedAt ?? 'unknown';
          const nextText = to.asked_at ?? 'unknown';
          let detail: string;
          if (statusChanged && dateChanged) {
            detail = `${prevStatus} -> ${to.status}, asked_at ${prevText} -> ${nextText}`;
          } else if (statusChanged) {
            detail = `${prevStatus} -> ${to.status} (asked_at ${nextText})`;
          } else {
            detail = `asked_at ${prevText} -> ${nextText}`;
          }
          const auto = `referee "${name}": ${detail}`;
          plan = {
            eventNote: withOptionalNote(note, auto),
            changes: [
              {
                kind: 'referee',
                action: 'updated',
                name,
                from: { status: prevStatus, asked_at: prevAskedAt },
                to,
              },
            ],
            real: `Updated referee "${name}" on ${label}: ${detail}.`,
            dry: `Dry run: would update referee "${name}" on ${label}: ${detail}.`,
            apply: () => {
              db.prepare('UPDATE referees SET status = ?, asked_at = ? WHERE id = ?').run(to.status, to.asked_at, existing.id);
            },
            bumpsUpdatedAt: true,
            data: { referee: { name, ...to } },
          };
        } else {
          const auto = `referee "${name}" unchanged (${to.status}, asked_at ${to.asked_at ?? 'unknown'})`;
          plan = {
            eventNote: withOptionalNote(note, auto),
            changes: [
              {
                kind: 'referee',
                action: 'unchanged',
                name,
                from: { status: prevStatus, asked_at: prevAskedAt },
                to,
              },
            ],
            real: `No state change: referee "${name}" on ${label} is already ${to.status} (asked_at ${to.asked_at ?? 'unknown'}); ${UNCHANGED_EVENT_SUFFIX}`,
            dry: `Dry run: referee "${name}" on ${label} is already ${to.status} (asked_at ${to.asked_at ?? 'unknown'}); would log event only.`,
            apply: () => {},
            bumpsUpdatedAt: false,
            data: { referee: { name, ...to } },
          };
        }
      }
    } else {
      // submission
      const submitted = input.submission ?? {};
      const submittedAt = submitted.submitted_at ?? ctx.today;
      if (submittedAt > ctx.today) {
        throw new DocketError(
          'invalid_input',
          `submission.submitted_at ${submittedAt} is in the future (today is ${ctx.today}).`,
        );
      }
      const cvVersion = submitted.cv_version ?? null;
      const sopVersion = submitted.sop_version ?? null;
      const previousStatus = row.status;
      const statusChanges = previousStatus === 'saved' || previousStatus === 'preparing';
      const nextStatus: OpportunityStatus = statusChanges ? 'submitted' : previousStatus;
      const auto =
        `submission ${submittedAt} (cv ${cvVersion ?? 'unknown'}, sop ${sopVersion ?? 'unknown'})` +
        (statusChanges ? `, status ${previousStatus} -> submitted` : '');
      const changes: Change[] = [];
      if (statusChanges) changes.push({ kind: 'status', from: previousStatus, to: nextStatus, changed: true });
      changes.push({ kind: 'submission', action: 'recorded', cv_version: cvVersion, sop_version: sopVersion, submitted_at: submittedAt });
      const statusTail = statusChanges
        ? `; status ${previousStatus} -> submitted.`
        : `; status unchanged (${previousStatus}).`;
      plan = {
        eventNote: withOptionalNote(note, auto),
        changes,
        real: `Logged submission for ${label} (cv ${cvVersion ?? 'unknown'}, sop ${sopVersion ?? 'unknown'}, submitted ${submittedAt})${statusTail}`,
        dry: `Dry run: would log submission for ${label} (cv ${cvVersion ?? 'unknown'}, sop ${sopVersion ?? 'unknown'}, submitted ${submittedAt})${statusTail}`,
        apply: () => {
          db.prepare('INSERT INTO submissions (opportunity_id, cv_version, sop_version, submitted_at) VALUES (?, ?, ?, ?)').run(
            row.id,
            cvVersion,
            sopVersion,
            submittedAt,
          );
          if (statusChanges) db.prepare('UPDATE opportunities SET status = ? WHERE id = ?').run(nextStatus, row.id);
        },
        bumpsUpdatedAt: true,
        data: {
          status: nextStatus,
          previous_status: previousStatus,
          submission: { cv_version: cvVersion, sop_version: sopVersion, submitted_at: submittedAt },
        },
      };
    }

    const dryRun = input.dry_run;
    if (!dryRun) {
      db.transaction(() => {
        plan.apply();
        if (plan.bumpsUpdatedAt) {
          db.prepare('UPDATE opportunities SET updated_at = ? WHERE id = ?').run(ctx.now, row.id);
        }
        db.prepare('INSERT INTO events (opportunity_id, type, note, created_at) VALUES (?, ?, ?, ?)').run(
          row.id,
          type,
          plan.eventNote,
          ctx.now,
        );
      })();
    }

    return ok(dryRun ? plan.dry : plan.real, {
      dry_run: dryRun,
      opportunity: { id: row.id, title: row.title },
      changes: plan.changes,
      ...plan.data,
      event: { type, note: plan.eventNote, created_at: ctx.now },
    });
  },
});
