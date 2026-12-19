import { toIsoDate } from './dates.js';

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

/** Everything a tool needs to know about "now"; computed once per call. */
export interface ToolContext {
  /** Current instant, ISO-8601 UTC. */
  now: string;
  /** Current UTC calendar date, YYYY-MM-DD. All day math is done against this. */
  today: string;
}

export function contextFor(instant: Date): ToolContext {
  if (Number.isNaN(instant.getTime())) throw new Error('Invalid clock instant');
  return { now: instant.toISOString(), today: toIsoDate(instant) };
}

export function currentContext(clock: Clock): ToolContext {
  return contextFor(clock.now());
}
