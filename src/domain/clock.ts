import { toIsoDate } from './dates.js';

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export const DEFAULT_TIME_ZONE = 'UTC';

/** Everything a tool needs to know about "now"; computed once per call. */
export interface ToolContext {
  /** Current instant, ISO-8601 UTC. */
  now: string;
  /** Current calendar date (YYYY-MM-DD) in `timeZone`. All day math is done against this. */
  today: string;
  /** IANA timezone (e.g. Africa/Lagos) used for `today` and calendar dates from UTC timestamps. */
  timeZone: string;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      calendar: 'gregory',
      numberingSystem: 'latn',
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * Validates an IANA timezone name and returns its canonical spelling.
 * Throws a RangeError for unknown or malformed names.
 */
export function normalizeTimeZone(timeZone: string): string {
  const value = timeZone.trim();
  if (value.length === 0) throw new RangeError('timezone must not be empty');
  return formatterFor(value).resolvedOptions().timeZone;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    normalizeTimeZone(timeZone);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves DOCKET_TZ: unset or blank means UTC; anything else must be a valid
 * IANA timezone such as Africa/Lagos.
 */
export function resolveTimeZone(raw: string | undefined): string {
  const value = raw?.trim();
  if (!value) return DEFAULT_TIME_ZONE;
  try {
    return normalizeTimeZone(value);
  } catch {
    throw new Error(
      `Invalid DOCKET_TZ "${value}": expected an IANA timezone such as Africa/Lagos or Europe/London.`,
    );
  }
}

function assertValidTimeZone(timeZone: string): string {
  try {
    return normalizeTimeZone(timeZone);
  } catch {
    throw new Error(
      `Invalid timezone "${timeZone}": expected an IANA timezone such as Africa/Lagos or Europe/London.`,
    );
  }
}

/** Calendar date (YYYY-MM-DD) of an instant in `timeZone`. */
export function toIsoDateInTimeZone(instant: Date, timeZone: string = DEFAULT_TIME_ZONE): string {
  if (Number.isNaN(instant.getTime())) throw new Error('Invalid clock instant');
  const zone = assertValidTimeZone(timeZone);
  if (zone === 'UTC') return toIsoDate(instant);
  let year = '';
  let month = '';
  let day = '';
  for (const part of formatterFor(zone).formatToParts(instant)) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year.padStart(4, '0')}-${month}-${day}`;
}

export function contextFor(instant: Date, timeZone: string = DEFAULT_TIME_ZONE): ToolContext {
  if (Number.isNaN(instant.getTime())) throw new Error('Invalid clock instant');
  const zone = assertValidTimeZone(timeZone);
  return { now: instant.toISOString(), today: toIsoDateInTimeZone(instant, zone), timeZone: zone };
}

export function currentContext(clock: Clock, timeZone: string = DEFAULT_TIME_ZONE): ToolContext {
  return contextFor(clock.now(), timeZone);
}
