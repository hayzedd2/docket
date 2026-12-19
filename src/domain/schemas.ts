import { z } from 'zod';
import { isValidIsoDate, normalizeTimestamp } from './dates.js';

/** Strict YYYY-MM-DD calendar date. */
export const isoDateSchema = z
  .string()
  .refine(isValidIsoDate, { message: 'Expected a real calendar date in YYYY-MM-DD format (e.g. 2026-03-24)' });

/** ISO-8601 instant with an explicit timezone (Z or +/-HH:MM). */
export const timestampSchema = z
  .string()
  .refine((value) => normalizeTimestamp(value) !== null, {
    message: 'Expected an ISO-8601 timestamp with timezone, e.g. 2026-03-10T09:00:00Z',
  });
