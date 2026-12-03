// -----------------------------------------------------------------------------
// Times. The Trip Planner gives its times in UTC (`2026-12-03T01:35:00Z`):
// read strictly, nothing guessed. Sydney local time serves the day of the
// quota, the date filter of the alerts and the times shown. Pure functions,
// no clock read.
// -----------------------------------------------------------------------------

import { TIME_ZONE } from './constants.js';

const FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** The local fields of a UTC time in Sydney: `{ year, month, day, hour, minute, second }`. */
export function sydneyParts(ms) {
  const p = {};
  for (const { type, value } of FORMAT.formatToParts(new Date(ms))) {
    if (type !== 'literal') p[type] = Number(value);
  }
  return p;
}

const pad = (n) => String(n).padStart(2, '0');

/** The local date in Sydney, `"2026-12-03"`: the day of the daily quota. */
export function sydneyDay(ms) {
  const p = sydneyParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** The Sydney date as the alerts filter wants it: `"03-12-2026"`. */
export function sydneyFilterDate(ms) {
  const p = sydneyParts(ms);
  return `${pad(p.day)}-${pad(p.month)}-${p.year}`;
}

/**
 * The next local midnight in Sydney after `ms`, in UTC ms. Sydney is 10 h
 * (AEST) or 11 h (AEDT) ahead of UTC; the changes happen at 2 or 3 am, so a
 * midnight always exists once.
 */
export function nextSydneyMidnight(ms) {
  const p = sydneyParts(ms);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  const base = next.getTime();
  for (const offset of [11, 10]) {
    const candidate = base - offset * 3600 * 1000;
    const q = sydneyParts(candidate);
    if (q.day === next.getUTCDate() && q.hour === 0 && q.minute === 0) return candidate;
  }
  return base - 10 * 3600 * 1000;
}

const ISO_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?Z$/;

/**
 * A UTC time of the Trip Planner (`YYYY-MM-DDTHH:MM:SSZ`, as documented) in
 * ms, or `null`: another form (no `Z`, an offset) is a change to look at,
 * never a guess.
 */
export function readUtc(value) {
  if (typeof value !== 'string') return null;
  const m = ISO_UTC.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (y < 2000 || y > 2200 || mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return null;
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(ms);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return ms;
}
