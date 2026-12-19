import { z } from 'zod';
import type { Db } from '../db/connection.js';
import { DocketError } from '../result.js';

/** How tools refer to an opportunity: numeric id, or a title / unique part of a title. */
export const opportunityRefSchema = z.union([
  z.number().int('opportunity id must be a whole number').positive('opportunity id must be positive'),
  z.string().trim().min(1, 'opportunity must be an id or title'),
]);

export const OPPORTUNITY_TYPES = ['job', 'scholarship', 'program'] as const;
export type OpportunityType = (typeof OPPORTUNITY_TYPES)[number];

export const OPPORTUNITY_STATUSES = ['saved', 'preparing', 'submitted', 'waiting', 'rejected', 'accepted'] as const;
export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number];

export const SOURCE_KINDS = ['official', 'aggregator', 'unknown'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const DOCUMENT_STATUSES = ['needed', 'drafting', 'ready'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const REFEREE_STATUSES = ['not_asked', 'asked', 'confirmed', 'submitted'] as const;
export type RefereeStatus = (typeof REFEREE_STATUSES)[number];

export const EVENT_TYPES = ['note', 'status_change', 'document_update', 'referee_update', 'submission'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface OpportunityRow {
  id: number;
  title: string;
  organization: string | null;
  type: OpportunityType;
  deadline: string | null;
  status: OpportunityStatus;
  funding: string | null;
  source_url: string;
  source_kind: SourceKind;
  fetched_at: string;
  min_gpa: number | null;
  min_work_experience_months: number | null;
  english_requirement: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentRow {
  id: number;
  opportunity_id: number;
  name: string;
  status: DocumentStatus;
}

export interface RefereeRow {
  id: number;
  opportunity_id: number;
  name: string;
  asked_at: string | null;
  status: RefereeStatus;
}

export const OPPORTUNITY_COLUMNS = `id, title, organization, type, deadline, status, funding, source_url,
  source_kind, fetched_at, min_gpa, min_work_experience_months, english_requirement, notes,
  created_at, updated_at`;

export function getOpportunityById(db: Db, id: number): OpportunityRow | undefined {
  return db.prepare(`SELECT ${OPPORTUNITY_COLUMNS} FROM opportunities WHERE id = ?`).get(id) as
    | OpportunityRow
    | undefined;
}

/**
 * Resolves an opportunity reference to a row. Accepts a numeric id, an exact
 * title (case-insensitive), or a unique substring of a title. Ambiguity is an
 * error with candidates; it is never resolved by guessing.
 */
export function resolveOpportunity(db: Db, ref: number | string): OpportunityRow {
  const raw = typeof ref === 'number' ? String(ref) : ref.trim();
  if (/^\d+$/.test(raw)) {
    const row = getOpportunityById(db, Number(raw));
    if (row) return row;
    throw new DocketError('not_found', `No opportunity with id ${raw}. Use next_deadlines or add_opportunity to get ids.`, {
      opportunity: raw,
    });
  }

  const all = db.prepare(`SELECT ${OPPORTUNITY_COLUMNS} FROM opportunities ORDER BY id`).all() as OpportunityRow[];
  const needle = raw.toLowerCase();
  const exact = all.filter((row) => row.title.toLowerCase() === needle);
  const matches = exact.length > 0 ? exact : all.filter((row) => row.title.toLowerCase().includes(needle));

  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new DocketError('ambiguous', `"${raw}" matches ${matches.length} opportunities; pass an id instead.`, {
      candidates: matches.slice(0, 8).map((row) => ({ id: row.id, title: row.title })),
    });
  }
  throw new DocketError('not_found', `No opportunity matches "${raw}". Use next_deadlines or add_opportunity to get ids.`, {
    opportunity: raw,
  });
}

export function getDocuments(db: Db, opportunityId: number): DocumentRow[] {
  return db
    .prepare('SELECT id, opportunity_id, name, status FROM documents WHERE opportunity_id = ? ORDER BY id')
    .all(opportunityId) as DocumentRow[];
}

export function getReferees(db: Db, opportunityId: number): RefereeRow[] {
  return db
    .prepare('SELECT id, opportunity_id, name, asked_at, status FROM referees WHERE opportunity_id = ? ORDER BY id')
    .all(opportunityId) as RefereeRow[];
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0;
  } catch {
    return false;
  }
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
