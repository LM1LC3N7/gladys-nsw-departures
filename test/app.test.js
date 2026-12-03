// The reads and what they publish: departures and alerts per stop, the
// texts and counters, the route filter, unknown or unconfirmed stops,
// failures that publish nothing, and the "new alert" scene trigger.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES } from '../src/constants.js';
import { createMemoryStore } from '../src/store.js';
import { readDepartures } from '../src/tfnsw.js';
import { stopDepartures } from '../src/watch.js';
import {
  BEGIN,
  F,
  HOME,
  HOUR,
  KEY,
  MINUTE,
  SECOND,
  START,
  alertEvents,
  alertsDoc,
  createApi,
  defaultWorld,
  depDoc,
  event,
  info,
  json,
  published,
  setup,
  statusEn,
  stopLocation,
  unauthenticated,
} from './helpers/setup.js';

const S = (key) => F(1, '200060', key);

test('first round: the departures, then the alerts; texts and counters published', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(
    s.api.calls.map((c) => c.kind),
    ['dep', 'alerts'],
  );
  for (const call of s.api.calls) {
    assert.equal(call.init.headers.Authorization, `apikey ${KEY}`);
    assert.equal(call.params.get('name_dm') ?? call.params.get('itdLPxx_selStop'), '200060');
  }
  assert.equal(s.api.calls[1].params.get('filterDateValid'), '03-12-2026');
  assert.ok(s.api.calls[1].at - s.api.calls[0].at >= SECOND, 'one second apart');
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), [
    'T1 → Hornsby in 6 min (12:41, Platform 18, 2 min late)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.SECOND)), [
    'T9 → Gordon in 11 min (12:46, Platform 18)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [2]);
  assert.deepEqual(published(s.fake, S(FEATURES.SUMMARY)), [
    '12:35 · T1 → Hornsby 6 min · T9 → Gordon 11 min',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.ALERTS)), [0]);
  assert.deepEqual(published(s.fake, S(FEATURES.ALERT_TEXT)), ['No alert']);
  assert.equal(s.fake.connectionStatus.connected, true);
  assert.match(statusEn(s.fake), /Central Station \(departures\): next in 6 min \(T1\)/);
  assert.match(statusEn(s.fake), /API key: 2 of 10000 requests today \(Sydney date\)/);
  // The name of the Trip Planner reaches the device.
  assert.equal(s.fake.discoveredDevices.at(-1).name, 'Central Station (departures)');
});

test('the next rounds come at the interval; the alerts every 5 minutes', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(60 * SECOND - BEGIN - SECOND);
  assert.equal(s.api.count('dep'), 1);
  await s.wait(2 * SECOND);
  assert.equal(s.api.count('dep'), 2);
  await s.wait(4 * MINUTE + 2 * SECOND);
  assert.equal(s.api.count('dep'), 6);
  assert.equal(s.api.count('alerts'), 2);
  const starts = s.api.calls.filter((c) => c.kind === 'dep').map((c) => c.at);
  for (let i = 1; i < starts.length; i += 1) {
    assert.ok(
      Math.abs(starts[i] - starts[i - 1] - MINUTE) < SECOND,
      `gap ${starts[i] - starts[i - 1]}`,
    );
  }
});

test('a departure gone is replaced by its text, never left as a number', async (t) => {
  let empty = false;
  const api = createApi((call, a) =>
    empty && call.kind === 'dep' ? depDoc([]) : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  empty = true;
  await s.wait(MINUTE);
  assert.equal(published(s.fake, S(FEATURES.NEXT)).at(-1), 'No predicted departure (read 12:36)');
  assert.equal(published(s.fake, S(FEATURES.SECOND)).at(-1), 'No following departure (read 12:36)');
  assert.equal(published(s.fake, S(FEATURES.DEPARTURES)).at(-1), 0);
  assert.equal(published(s.fake, S(FEATURES.SUMMARY)).at(-1), '12:36 · No predicted departure');
});

test('route filter, cancelled, timetable times, far and past departures', async (t) => {
  const config = { ...HOME, stop1_routes: 't1, 333' };
  const api = createApi((call, a) => {
    const now = a.clock.now();
    if (call.kind !== 'dep') return defaultWorld(call, a);
    return depDoc([
      event(now, -3),
      event(now, 0.5, { late: null }),
      event(now, 2, { route: 'T9' }),
      event(now, 3, { extra: { isCancelled: true } }),
      event(now, 5, { route: '333', dest: 'Bondi Beach', platform: 'Stand A', product: 5 }),
      event(now, 7 * 60),
    ]);
  });
  const s = await setup({ config, api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), [
    'T1 → Hornsby due (12:35, Platform 18, timetable time)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.SECOND)), [
    '333 → Bondi Beach in 5 min (12:40, Stand A)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [2]);
});

test('French texts in Sydney time', async (t) => {
  const config = { ...HOME, language: 'fr' };
  const s = await setup({ config });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), [
    'T1 → Hornsby dans 6 min (12:41, Platform 18, 2 min de retard)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.ALERT_TEXT)), ['Aucune alerte']);
  assert.match(s.fake.connectionStatus.message.fr, /date de Sydney/);
  assert.equal(s.fake.discoveredDevices.at(-1).name, 'Central Station (départs)');
});

test('nothing is published for a device the user has not created', async (t) => {
  const s = await setup({ created: false });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.fake.states.length, 0);
  assert.equal(s.api.count('dep'), 1);
});

test('a wrong clock, no date, an unreadable answer, an error: nothing published, never 0', async (t) => {
  let mode = null;
  const api = createApi((call, a) => {
    const now = a.clock.now();
    if (mode === 'clock') return json(defaultWorld(call, a), { date: now + 10 * MINUTE });
    if (mode === 'nodate') return json(defaultWorld(call, a), { date: null });
    if (mode === 'unreadable' && call.kind === 'dep') {
      return depDoc([{ ...event(now, 5), departureTimePlanned: 'soon' }]);
    }
    if (mode === 'format' && call.kind === 'dep') return json('<html>', { date: now });
    return defaultWorld(call, a);
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  const count = () => published(s.fake, S(FEATURES.DEPARTURES)).length;
  assert.equal(count(), 1);
  for (const [m, text] of [
    ['clock', /differs from the clock of this machine .*\(\+10 min\)/],
    ['nodate', /carries no usable date/],
    ['unreadable', /items that cannot be read/],
    ['format', /answer not readable/],
  ]) {
    mode = m;
    await s.wait(MINUTE);
    assert.equal(count(), 1, m);
    assert.match(statusEn(s.fake), text, m);
    assert.match(statusEn(s.fake), /last data .*, nothing published since/, m);
  }
  mode = null;
  await s.wait(MINUTE);
  assert.equal(count(), 2);
});

test('one unreadable departure is left out alone; the others are published', async (t) => {
  const api = createApi((call, a) => {
    const now = a.clock.now();
    if (call.kind !== 'dep') return defaultWorld(call, a);
    return depDoc([
      event(now, 3),
      { ...event(now, 5, { route: 'T9' }), departureTimePlanned: 'soon' },
    ]);
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.match(published(s.fake, S(FEATURES.SUMMARY))[0], /T1 → Hornsby 3 min/);
  assert.doesNotMatch(statusEn(s.fake), /items that cannot be read/);
  assert.ok(s.lines.some((l) => /1 departure\(s\) left out/.test(l)));
});

test('the events of another stop are left out when the answer names the stop', () => {
  const now = Date.parse('2026-12-03T01:35:00Z');
  const read = readDepartures(
    depDoc([
      event(now, 3),
      event(now, 4, { stop: '999999', route: 'T9' }),
      { ...event(now, 6, { route: 'T2' }), location: undefined },
    ]),
  );
  const watch = { kind: 'stop', slot: 1, id: '200060', name: null, routes: [] };
  const { departures } = stopDepartures(watch, read, now);
  assert.deepEqual(
    departures.map((d) => d.label),
    ['T1', 'T2'],
    'T9 of another stop out; an event without a location kept',
  );
});

test('the alerts are read one watch a round at most; all of them within a few rounds', async (t) => {
  const config = { ...HOME, stop2_stop: '200070', stop3_stop: '2000335', stop4_stop: '10101100' };
  const s = await setup({ config });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('dep'), 4);
  assert.equal(s.api.count('alerts'), 1, 'one alerts request in the round of the departures');
  await s.wait(4 * MINUTE);
  const urls = s.api.calls
    .filter((c) => c.kind === 'alerts')
    .map((c) => c.params.get('itdLPxx_selStop'));
  assert.equal(new Set(urls).size, 4, 'every stop read once');
  assert.equal(s.api.count('alerts'), 4, 'and none twice within 5 minutes');
});

test('the time of the next alerts read is kept in /data: a restart does not read them again at once', async (t) => {
  const store = createMemoryStore();
  const first = await setup({ store });
  await first.begin();
  assert.equal(first.api.count('alerts'), 1);
  assert.ok(store.data.alertsDue.stop1.dueAt > START);
  assert.match(store.data.alertsDue.stop1.fingerprint, /^[0-9a-f]{32}$/);
  assert.doesNotMatch(JSON.stringify(store.data.alertsDue), /200060/, 'no stop id in clear');
  await first.app.stop();
  const second = await setup({ store, start: START + 2 * MINUTE });
  t.after(() => second.app.stop());
  await second.begin();
  assert.ok(second.api.count('dep') >= 1);
  assert.equal(second.api.count('alerts'), 0, 'not due yet');
  await second.wait(4 * MINUTE);
  assert.equal(second.api.count('alerts'), 1, 'read when due');
  // Another stop in the same slot: its alerts are not taken for read.
  await second.app.stop();
  const third = await setup({
    store,
    config: { ...HOME, stop1_stop: '200070' },
    start: START + 8 * MINUTE,
  });
  t.after(() => third.app.stop());
  await third.begin();
  assert.equal(third.api.count('alerts'), 1);
});

test('an id the Trip Planner does not name: said, asked again after 30 min only', async (t) => {
  const api = createApi((call, a) =>
    call.kind === 'dep'
      ? depDoc([event(a.clock.now(), 4, { stop: '200070' })], [stopLocation('200070', 'Redfern')])
      : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(published(s.fake, S(FEATURES.NEXT)).length, 0);
  assert.match(statusEn(s.fake), /names other stops than this id/);
  await s.wait(29 * MINUTE);
  assert.equal(s.api.count('dep'), 1);
  await s.wait(2 * MINUTE);
  assert.equal(s.api.count('dep'), 2);
  // The alerts of the stop are read meanwhile (the key is fine).
  assert.ok(s.api.count('alerts') >= 6);
});

test('an empty board for an id never confirmed: nothing published; once confirmed, "no departure"', async (t) => {
  let mode = 'empty';
  const api = createApi((call, a) => {
    if (call.kind !== 'dep') return defaultWorld(call, a);
    if (mode === 'empty') return depDoc([], []);
    if (mode === 'foreign') return depDoc([event(a.clock.now(), 4, { stop: '999999' })], []);
    return defaultWorld(call, a);
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), []);
  assert.match(statusEn(s.fake), /has not confirmed this stop id yet/);
  // Departures that do not name the stop are not its own.
  mode = 'foreign';
  await s.wait(MINUTE);
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), []);
  mode = 'ok';
  await s.wait(MINUTE);
  assert.equal(published(s.fake, S(FEATURES.NEXT)).length, 1);
  mode = 'empty';
  await s.wait(MINUTE);
  assert.equal(published(s.fake, S(FEATURES.NEXT)).at(-1), 'No predicted departure (read 12:38)');
  // Foreign departures stay refused even for a confirmed stop.
  mode = 'foreign';
  await s.wait(MINUTE);
  assert.equal(published(s.fake, S(FEATURES.NEXT)).length, 2);
});

test('the alerts scene trigger: the first read learns, a new alert fires once', async (t) => {
  const current = [];
  const api = createApi((call, a) =>
    call.kind === 'alerts' ? alertsDoc(a.clock.now(), current) : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  current.push(info('OLD', s.clock.now()));
  await s.begin();
  assert.deepEqual(published(s.fake, S(FEATURES.ALERTS)), [1]);
  assert.equal(alertEvents(s.fake).length, 0, 'the first read only learns');
  current.push(info('NEW', s.clock.now(), { priority: 'veryHigh', subtitle: 'Trackwork' }));
  await s.wait(5 * MINUTE);
  const events = alertEvents(s.fake);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].data, {
    device: 'ext:nsw-departures:stop:1-200060',
    alert_id: 'NEW',
    major: 'yes',
    priority: 'veryHigh',
    headline: 'Trackwork',
    description: 'Use the ramps.',
    url: 'https://transportnsw.info/alerts/details#/NEW',
  });
  assert.equal(published(s.fake, S(FEATURES.ALERT_TEXT)).at(-1), 'Trackwork (1 more alert)');
  await s.wait(10 * MINUTE);
  assert.equal(alertEvents(s.fake).length, 1, 'never twice');
  // Started two days ago, unknown start, start in the future: not announced.
  current.push(info('LATE', s.clock.now(), { ago: 48 * 60 }));
  current.push({ id: 'NOSTART', subtitle: 'No time' });
  current.push(info('FUTURE', s.clock.now(), { ago: -60 }));
  await s.wait(5 * MINUTE);
  assert.equal(alertEvents(s.fake).length, 1);
  assert.equal(published(s.fake, S(FEATURES.ALERTS)).at(-1), 5);
});

test('a storm of 40 new alerts sends 10 events at most per read', async (t) => {
  const current = [];
  const api = createApi((call, a) =>
    call.kind === 'alerts' ? alertsDoc(a.clock.now(), current) : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  for (let i = 0; i < 40; i += 1) current.push(info(`S${i}`, s.clock.now()));
  await s.wait(5 * MINUTE);
  assert.equal(alertEvents(s.fake).length, 10);
});

test('an alerts failure is spaced out, never holds the departures, a 401 there is no refusal', async (t) => {
  let alerts = 'fail';
  const api = createApi((call, a) => {
    if (call.kind === 'alerts' && alerts === 'fail') return unauthenticated(a.clock.now());
    if (call.kind === 'alerts' && alerts === 'forbidden')
      return json({ message: 'Forbidden' }, { status: 403, date: a.clock.now() });
    if (call.kind === 'alerts' && alerts === 'server')
      return json({}, { status: 502, date: a.clock.now() });
    return defaultWorld(call, a);
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.match(
    statusEn(s.fake),
    /alerts: Transport for NSW did not accept the key for this request \(not read\)/,
  );
  assert.doesNotMatch(statusEn(s.fake), /refused the API key/);
  // 5 min, then 10, then 20...
  await s.wait(5 * MINUTE);
  assert.equal(s.api.count('alerts'), 2);
  await s.wait(9 * MINUTE);
  assert.equal(s.api.count('alerts'), 2);
  await s.wait(2 * MINUTE);
  assert.equal(s.api.count('alerts'), 3);
  assert.equal(s.api.count('dep'), 17);
  assert.equal(published(s.fake, S(FEATURES.DEPARTURES)).length, 17);
  assert.equal(published(s.fake, S(FEATURES.ALERTS)).length, 0, 'never 0 for a failed read');
  // A plain 403 of the alerts: spaced out, never a pause of the departures.
  alerts = 'forbidden';
  await s.wait(40 * MINUTE);
  assert.doesNotMatch(statusEn(s.fake), /Departures: .*paused/);
  assert.doesNotMatch(statusEn(s.fake), /Alerts: .*paused/, 'spaced out, not paused');
  assert.equal(s.app.persisted.pause.alerts, undefined, 'no pause of the alerts');
  assert.equal(s.api.count('dep'), 57);
  // A 5xx of the alerts pauses the alerts only.
  alerts = 'server';
  await s.wait(20 * MINUTE);
  assert.match(
    statusEn(s.fake),
    /Alerts: Transport for NSW server error \(HTTP 502\); paused until/,
  );
  assert.doesNotMatch(statusEn(s.fake), /Departures: .*paused/);
  assert.equal(s.api.count('dep'), 77);
  alerts = 'ok';
  await s.wait(HOUR);
  assert.equal(published(s.fake, S(FEATURES.ALERTS)).at(-1), 0);
});
