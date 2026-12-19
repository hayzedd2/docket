import { z } from 'zod';
import { normalizeTimestamp } from '../domain/dates.js';
import {
  DOCUMENT_STATUSES,
  OPPORTUNITY_STATUSES,
  OPPORTUNITY_TYPES,
  REFEREE_STATUSES,
  SOURCE_KINDS,
  isHttpUrl,
  pluralize,
  type OpportunityRow,
} from '../domain/opportunities.js';
import { isoDateSchema, timestampSchema } from '../domain/schemas.js';
import { DocketError, ok } from '../result.js';
import { defineTool } from './define.js';

const nonEmptyText = (max: number) => z.string().trim().min(1, 'must not be empty; use null for unknown').max(max);

const documentInputSchema = z.strictObject({
  name: nonEmptyText(120),
  status: z.enum(DOCUMENT_STATUSES).default('needed'),
});

const refereeInputSchema = z.strictObject({
  name: nonEmptyText(120),
  status: z.enum(REFEREE_STATUSES).default('not_asked'),
  asked_at: isoDateSchema.nullable().optional(),
});

export const addOpportunitySchema = z.strictObject({
  title: nonEmptyText(200),
  organization: nonEmptyText(200).nullable().optional(),
  type: z.enum(OPPORTUNITY_TYPES),
  deadline: isoDateSchema.nullable().optional(),
  status: z.enum(OPPORTUNITY_STATUSES).default('saved'),
  funding: nonEmptyText(200).nullable().optional(),
  source_url: z
    .string()
    .trim()
    .max(2000)
    .refine(isHttpUrl, { message: 'source_url must be an http(s) URL' }),
  source_kind: z.enum(SOURCE_KINDS).default('unknown'),
  fetched_at: timestampSchema.nullable().optional(),
  min_gpa: z.number().min(0).max(100).nullable().optional(),
  min_work_experience_months: z
    .number()
    .int('min_work_experience_months must be a whole number of months')
    .min(0)
    .max(720)
    .nullable()
    .optional(),
  english_requirement: nonEmptyText(300).nullable().optional(),
  notes: nonEmptyText(2000).nullable().optional(),
  documents: z.array(documentInputSchema).max(50).optional(),
  referees: z.array(refereeInputSchema).max(30).optional(),
  dry_run: z.boolean().default(false),
});

export type AddOpportunityInput = z.infer<typeof addOpportunitySchema>;

function findDuplicateName(names: string[]): string | null {
  const seen = new Set<string>();
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) return name;
    seen.add(key);
  }
  return null;
}

function sourceFlagText(sourceKind: OpportunityRow['source_kind']): string {
  if (sourceKind === 'aggregator') return ' Flag: aggregator source - verify details on the official page.';
  if (sourceKind === 'unknown') return ' Flag: source_kind unknown.';
  return '';
}

export const addOpportunityTool = defineTool({
  name: 'add_opportunity',
  description:
    'Add a job, scholarship or program from structured fields the caller extracted (no scraping). Required: title, type (job|scholarship|program), source_url (http/https). Optional: organization, deadline (YYYY-MM-DD), status, funding, source_kind (official|aggregator|unknown), fetched_at (ISO timestamp, defaults to now), min_gpa, min_work_experience_months, english_requirement, notes, documents [{name,status}], referees [{name,status,asked_at}]. Omit or pass null for unknown requirement fields. Aggregator sources are flagged. Supports dry_run.',
  inputSchema: addOpportunitySchema,
  readOnly: false,
  handler(db, input, ctx) {
    const documents = input.documents ?? [];
    const referees = input.referees ?? [];

    const duplicateDocument = findDuplicateName(documents.map((doc) => doc.name));
    if (duplicateDocument) {
      throw new DocketError('invalid_input', `Duplicate document name "${duplicateDocument}" (names are case-insensitive).`);
    }
    const duplicateReferee = findDuplicateName(referees.map((ref) => ref.name));
    if (duplicateReferee) {
      throw new DocketError('invalid_input', `Duplicate referee name "${duplicateReferee}" (names are case-insensitive).`);
    }
    for (const [index, referee] of referees.entries()) {
      const label = `referees[${index}] "${referee.name}"`;
      if (referee.status === 'not_asked') {
        if (referee.asked_at != null) {
          throw new DocketError('invalid_input', `${label}: asked_at must be null when status is not_asked.`);
        }
      } else if (referee.asked_at != null && referee.asked_at > ctx.today) {
        throw new DocketError('invalid_input', `${label}: asked_at ${referee.asked_at} is in the future (today is ${ctx.today}).`);
      }
    }

    const fetchedAt = input.fetched_at ? normalizeTimestamp(input.fetched_at) : ctx.now;
    if (!fetchedAt) throw new DocketError('invalid_input', 'fetched_at is not a valid ISO-8601 timestamp.');

    const fields = {
      title: input.title,
      organization: input.organization ?? null,
      type: input.type,
      deadline: input.deadline ?? null,
      status: input.status,
      funding: input.funding ?? null,
      source_url: input.source_url,
      source_kind: input.source_kind,
      fetched_at: fetchedAt,
      min_gpa: input.min_gpa ?? null,
      min_work_experience_months: input.min_work_experience_months ?? null,
      english_requirement: input.english_requirement ?? null,
      notes: input.notes ?? null,
    };

    const flags: string[] = [];
    if (input.source_kind === 'aggregator') flags.push('aggregator_source');
    if (input.source_kind === 'unknown') flags.push('unknown_source');

    const storedDocuments = documents.map((doc) => ({ name: doc.name, status: doc.status }));
    const storedReferees = referees.map((ref) => ({
      name: ref.name,
      status: ref.status,
      asked_at: ref.asked_at ?? null,
    }));

    const dryRun = input.dry_run;
    const id = dryRun
      ? undefined
      : db.transaction(() => {
          const info = db
            .prepare(
              `INSERT INTO opportunities (
                 title, organization, type, deadline, status, funding, source_url, source_kind, fetched_at,
                 min_gpa, min_work_experience_months, english_requirement, notes, created_at, updated_at
               ) VALUES (
                 @title, @organization, @type, @deadline, @status, @funding, @source_url, @source_kind, @fetched_at,
                 @min_gpa, @min_work_experience_months, @english_requirement, @notes, @created_at, @updated_at
               )`,
            )
            .run({ ...fields, created_at: ctx.now, updated_at: ctx.now });
          const newId = Number(info.lastInsertRowid);

          const insertDocument = db.prepare('INSERT INTO documents (opportunity_id, name, status) VALUES (?, ?, ?)');
          for (const doc of storedDocuments) insertDocument.run(newId, doc.name, doc.status);

          const insertReferee = db.prepare(
            'INSERT INTO referees (opportunity_id, name, status, asked_at) VALUES (?, ?, ?, ?)',
          );
          for (const ref of storedReferees) insertReferee.run(newId, ref.name, ref.status, ref.asked_at);

          db.prepare('INSERT INTO events (opportunity_id, type, note, created_at) VALUES (?, ?, ?, ?)').run(
            newId,
            'created',
            `Added from ${input.source_kind} source`,
            ctx.now,
          );
          return newId;
        })();

    const counts = `${pluralize(storedDocuments.length, 'document')}, ${pluralize(storedReferees.length, 'referee')}`;
    const what = `"${fields.title}" (${fields.type}, deadline ${fields.deadline ?? 'unknown'}, status ${fields.status}); ${counts}.`;
    const summary = dryRun
      ? `Dry run: would add opportunity ${what}${sourceFlagText(fields.source_kind)}`
      : `Added opportunity #${id} ${what}${sourceFlagText(fields.source_kind)}`;

    return ok(summary, {
      dry_run: dryRun,
      ...(id !== undefined ? { id } : {}),
      opportunity: id !== undefined ? { id, ...fields } : fields,
      documents: storedDocuments,
      referees: storedReferees,
      flags,
    });
  },
});
