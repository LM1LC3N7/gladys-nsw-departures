// The UTC times of the Trip Planner read strictly; the Sydney day (quota,
// alerts filter) and its next midnight across both changes of time.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextSydneyMidnight, readUtc, sydneyDay, sydneyFilterDate } from '../src/time.js';

const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());

test('the documented form YYYY-MM-DDTHH:MM:SSZ, milliseconds tolerated', () => {
  assert.equal(iso(readUtc('2026-12-03T01:35:00Z')), '2026-12-03T01:35:00.000Z');
  assert.equal(iso(readUtc(' 2026-12-03T01:35:00.250Z ')), '2026-12-03T01:35:00.000Z');
});

test('what is not a UTC time of the Trip Planner is refused, never guessed', () => {
  for (const value of [
    '2026-12-03T01:35:00',
    '2026-12-03T12:35:00+11:00',
    '2026-02-30T00:00:00Z',
    '2026-12-03T24:00:00Z',
    '2026-12-03',
    '',
    null,
    1764725700000,
    '03/12/2026 12:35',
  ]) {
    assert.equal(readUtc(value), null, String(value));
  }
});

test('the Sydney day, east of midnight UTC; the filter date', () => {
  // 13:00 UTC is midnight in Sydney (AEDT): already the next day.
  assert.equal(sydneyDay(Date.parse('2026-12-03T12:59:00Z')), '2026-12-03');
  assert.equal(sydneyDay(Date.parse('2026-12-03T13:00:00Z')), '2026-12-04');
  assert.equal(sydneyFilterDate(Date.parse('2026-12-03T13:00:00Z')), '04-12-2026');
  // Winter (AEST, UTC+10).
  assert.equal(sydneyDay(Date.parse('2026-07-01T13:59:00Z')), '2026-07-01');
  assert.equal(sydneyDay(Date.parse('2026-07-01T14:00:00Z')), '2026-07-02');
});

test('the next Sydney midnight, in summer, in winter and across both changes', () => {
  assert.equal(
    iso(nextSydneyMidnight(Date.parse('2026-12-03T01:35:00Z'))),
    '2026-12-03T13:00:00.000Z',
  );
  assert.equal(
    iso(nextSydneyMidnight(Date.parse('2026-07-01T01:00:00Z'))),
    '2026-07-01T14:00:00.000Z',
  );
  // 5 April 2026: AEDT ends at 3 am; that day's midnight is still AEDT, the next AEST.
  assert.equal(
    iso(nextSydneyMidnight(Date.parse('2026-04-04T12:00:00Z'))),
    '2026-04-04T13:00:00.000Z',
  );
  assert.equal(
    iso(nextSydneyMidnight(Date.parse('2026-04-04T14:00:00Z'))),
    '2026-04-05T14:00:00.000Z',
  );
  // 4 October 2026: AEDT starts at 2 am.
  assert.equal(
    iso(nextSydneyMidnight(Date.parse('2026-10-03T15:00:00Z'))),
    '2026-10-04T13:00:00.000Z',
  );
  // Exactly at midnight: the next one, a day later.
  assert.equal(
    iso(nextSydneyMidnight(Date.parse('2026-12-03T13:00:00Z'))),
    '2026-12-04T13:00:00.000Z',
  );
});
