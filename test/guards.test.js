// The guards toward Transport for NSW: the daily budget of the key (counted
// before each request, kept in /data, per Sydney day), a refused key never
// sent again on its own (yet a new key always tried), the pauses of the
// limits, the restart pace, and the secrets.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES } from '../src/constants.js';
import { createMemoryStore } from '../src/store.js';
import {
  F,
  HOME,
  HOUR,
  KEY,
  MINUTE,
  SECOND,
  START,
  TODAY,
  alertEvents,
  alertsDoc,
  createApi,
  defaultWorld,
  info,
  json,
  overLimit,
  published,
  setup,
  statusEn,
  unauthenticated,
} from './helpers/setup.js';

const S = (key) => F(1, '200060', key);
const OTHER = 'other.eyJhbGciOiJIUzI1NiJ9.b3RoZXIta2V5.c2lnbmF0dXJl';

/** A hub that refuses `refused` (401 "unauthenticated") and serves the rest. */
const refusing = (refused) =>
  createApi((call, a) =>
    call.init.headers.Authorization === `apikey ${refused}`
      ? unauthenticated(a.clock.now())
      : defaultWorld(call, a),
  );

test('each request is counted in /data before it leaves; nothing of the key in /data', async (t) => {
  const store = createMemoryStore();
  const counts = [];
  const api = createApi((call, a) => {
    counts.push([call.kind, store.data?.quota?.count]);
    return defaultWorld(call, a);
  });
  const s = await setup({ store, api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(60 * SECOND);
  assert.deepEqual(counts, [
    ['dep', 1],
    ['alerts', 2],
    ['dep', 3],
  ]);
  assert.deepEqual(store.data.quota, { day: TODAY, count: 3 });
  assert.equal(store.data.refused, null, 'no print of an accepted key');
});

test('a spent budget stops the reads until the next Sydney day; the count survives a restart', async (t) => {
  const config = { ...HOME, daily_budget: '500', refresh_seconds: '600' };
  const store = createMemoryStore({
    lastAttemptAt: START - HOUR,
    quota: { day: TODAY, count: 499 },
  });
  const s = await setup({ store, config });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(20 * MINUTE);
  // One request left: the departures; the alerts and the next rounds find it spent.
  assert.equal(s.api.calls.length, 1);
  assert.equal(store.data.quota.count, 500);
  assert.match(statusEn(s.fake), /daily budget of the key is spent/);
  assert.match(statusEn(s.fake), /API key: 500 of 500 requests today/);
  // A restart keeps the count.
  const again = await setup({ store: createMemoryStore(store.data), config });
  await again.begin();
  await again.wait(20 * MINUTE);
  assert.equal(again.api.calls.length, 0);
  await again.app.stop();
  // The next Sydney day (13:00 UTC): reads again.
  await s.wait(12 * HOUR);
  assert.ok(s.api.calls.length > 1);
  assert.equal(store.data.quota.day, '2026-12-04');
});

test('the intervals are stretched to fit 90 % of the budget, alerts included', async (t) => {
  const config = {
    ...HOME,
    stop2_stop: '200070',
    stop3_stop: '2000335',
    stop4_stop: '10101100',
    daily_budget: '1000',
  };
  const s = await setup({ config });
  t.after(() => s.app.stop());
  await s.begin();
  // 4 stops: 86400 * 4 / (900 * 0.8) = 480 s; alerts 86400 * 4 / 180 = 1920 s.
  assert.equal(s.app.interval, 480 * SECOND);
  assert.equal(s.app.alertsInterval, 1920 * SECOND);
  assert.match(statusEn(s.fake), /Departures read every 480 s, alerts every 32 min/);
  await s.wait(24 * HOUR);
  assert.ok(s.api.calls.length <= 920, `${s.api.calls.length} requests in a day`);
  assert.ok(s.api.calls.length >= 850, `${s.api.calls.length} requests in a day`);
});

test('a refused key ("unauthenticated"): never sent again on its own; a new key is tried', async (t) => {
  const store = createMemoryStore();
  const s = await setup({ store, api: refusing(KEY) });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.calls.length, 1);
  assert.match(statusEn(s.fake), /refused the API key/);
  assert.match(store.data.refused.a, /^[0-9a-f]{2}$/);
  assert.match(store.data.refused.b, /^[0-9a-f]{2}$/);
  await s.wait(HOUR);
  assert.equal(s.api.calls.length, 1, 'neither departures nor alerts with it');
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), []);
  // A restart with the same key: still refused (the prints of /data).
  const again = await setup({ store: createMemoryStore(store.data), api: refusing(KEY) });
  await again.begin();
  await again.wait(10 * MINUTE);
  assert.equal(again.api.calls.length, 0);
  await again.app.stop();
  // A restart with another key: tried.
  const other = await setup({
    store: createMemoryStore(store.data),
    api: refusing(KEY),
    config: { ...HOME, api_key: OTHER },
  });
  await other.begin();
  await other.wait(MINUTE);
  assert.equal(other.api.count('dep'), 1);
  assert.equal(other.store.data.refused, null, 'accepted: the refusal is gone');
  await other.app.stop();
  // In the process: the new key goes at the next round.
  await s.app.start({ ...HOME, api_key: OTHER });
  await s.wait(MINUTE);
  assert.equal(s.api.count('dep'), 2);
  assert.equal(published(s.fake, S(FEATURES.NEXT)).length, 1);
});

test('a new key whose first 8-bit print equals the refused one is still tried (fixed salt)', async (t) => {
  const probe = await setup();
  probe.app.load();
  const salt = probe.app.persisted.salt;
  const target = probe.app.keyPrints(KEY);
  // A key sharing the first print but not the second (1 key in 256 does).
  let twin = null;
  for (let i = 0; i < 100000 && !twin; i += 1) {
    const candidate = `twin.${i.toString(36).padStart(12, '0')}`;
    const p = probe.app.keyPrints(candidate);
    if (p.a === target.a && p.b !== target.b) twin = candidate;
  }
  await probe.app.stop();
  assert.ok(twin);
  const store = createMemoryStore({ salt, refused: target, lastAttemptAt: START - HOUR });
  const s = await setup({ store, config: { ...HOME, api_key: twin } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('dep'), 1);
  // In the process, any key change lifts a refusal, whatever the prints.
  const mem = await setup({ api: refusing(KEY) });
  t.after(() => mem.app.stop());
  await mem.begin();
  mem.app.refusedKey = KEY;
  mem.app.persisted.refused = mem.app.keyPrints(KEY);
  mem.app.keyPrints = () => mem.app.persisted.refused;
  await mem.app.start({ ...HOME, api_key: OTHER });
  await mem.wait(MINUTE);
  assert.equal(mem.api.count('dep'), 2);
});

test('the button retries a refused key once, 30 s apart; a success lifts the refusal', async (t) => {
  let refuse = true;
  const api = createApi((call, a) =>
    refuse ? unauthenticated(a.clock.now()) : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.calls.length, 1);
  // Within 30 s of the last request: not sent.
  await s.app.testConnection();
  assert.equal(s.api.calls.length, 1);
  await s.wait(30 * SECOND);
  const job = s.app.testConnection();
  await s.wait(SECOND);
  const message = await job;
  assert.equal(s.api.calls.length, 2);
  assert.match(message.en, /refused the API key/);
  refuse = false;
  await s.wait(30 * SECOND);
  const ok = s.app.testConnection();
  await s.wait(SECOND);
  await ok;
  assert.equal(s.api.calls.length, 3);
  assert.equal(s.app.isRefused(), false);
  assert.equal(s.store.data.quota.count, 3, 'the button is counted');
  // Not refused: the button never reads.
  await s.app.testConnection();
  assert.equal(s.api.calls.length, 3);
});

test('"over quota limit" pauses every request until the next Sydney day, 3 h at most, then asks again', async (t) => {
  let over = true;
  const api = createApi((call, a) =>
    over ? overLimit(a.clock.now(), 'Quota') : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.calls.length, 1);
  assert.match(
    statusEn(s.fake),
    /Departures: Transport for NSW says the daily quota of the key is spent; paused until Dec 3, 15:35 Sydney/,
  );
  assert.equal(s.store.data.refused, null, 'never a refusal');
  // 12:35 + 3 h: the reset hour is an assumption, never a day on it.
  await s.wait(3 * HOUR - MINUTE);
  assert.equal(s.api.calls.length, 1);
  await s.wait(2 * MINUTE);
  assert.equal(s.api.count('dep'), 2, 'asked again');
  // Still over the quota: paused again; later, the day is over and it goes on.
  assert.match(statusEn(s.fake), /quota of the key is spent; paused until Dec 3, 18:35 Sydney/);
  over = false;
  await s.wait(3 * HOUR);
  assert.ok(s.api.count('dep') >= 3);
});

test('the quota pause near the Sydney midnight ends at 00:05 (shorter than 3 h)', async (t) => {
  const api = createApi((call, a) => overLimit(a.clock.now(), 'Quota'));
  // 23:00 in Sydney (12:00 UTC).
  const s = await setup({ api, start: Date.parse('2026-12-03T12:00:00Z') });
  t.after(() => s.app.stop());
  await s.begin();
  assert.match(statusEn(s.fake), /paused until Dec 4, 00:05 Sydney/);
});

test('"over rate limit" and 429 pause both, doubled; a 5xx of the departures only them; kept in /data', async (t) => {
  let mode = 'rate';
  const api = createApi((call, a) => {
    const now = a.clock.now();
    if (mode === 'rate') return overLimit(now, 'Rate');
    if (mode === '429') return json({}, { status: 429, date: now });
    if (mode === '5xx' && call.kind === 'dep') return json({}, { status: 500, date: now });
    return defaultWorld(call, a);
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.calls.length, 1, 'the alerts wait too');
  assert.ok(s.store.data.pause.dep.until > START);
  assert.ok(s.store.data.pause.alerts.until > START);
  // 2 min, then 4 min.
  mode = '429';
  await s.wait(3 * MINUTE);
  assert.equal(s.api.calls.length, 2);
  await s.wait(3 * MINUTE);
  assert.equal(s.api.calls.length, 2, 'doubled: 4 min');
  await s.wait(2 * MINUTE);
  assert.equal(s.api.calls.length, 3);
  mode = '5xx';
  await s.wait(9 * MINUTE);
  const depBefore = s.api.count('dep');
  const alertsBefore = s.api.count('alerts');
  assert.match(statusEn(s.fake), /Departures: Transport for NSW server error \(HTTP 500\); paused/);
  await s.wait(10 * MINUTE);
  assert.ok(s.api.count('dep') - depBefore <= 3, 'the departures are paused, doubled');
  assert.ok(s.api.count('alerts') > alertsBefore, 'the alerts go on');
});

test('a 401 or 403 that is not "unauthenticated" is never a refusal', async (t) => {
  let status = 401;
  const api = createApi((call, a) =>
    status ? json({ message: 'nope' }, { status, date: a.clock.now() }) : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.app.isRefused(), false);
  assert.match(statusEn(s.fake), /Unexpected answer from Transport for NSW \(HTTP 401\)/);
  status = 403;
  await s.wait(10 * MINUTE);
  assert.equal(s.app.isRefused(), false);
  status = 0;
  await s.wait(HOUR);
  assert.ok(published(s.fake, S(FEATURES.NEXT)).length > 0);
});

test('a restart never reads sooner than the interval; /data future or unreadable waits 30 s', async (t) => {
  const store = createMemoryStore({ lastAttemptAt: START - 20 * SECOND });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(39 * SECOND);
  assert.equal(s.api.calls.length, 0);
  await s.wait(2 * SECOND);
  assert.equal(s.api.count('dep'), 1);
  for (const st of [
    createMemoryStore({ lastAttemptAt: START + HOUR }),
    createMemoryStore(undefined, { status: 'unreadable' }),
  ]) {
    const r = await setup({ store: st });
    await r.app.start(HOME);
    await r.wait(29 * SECOND);
    assert.equal(r.api.calls.length, 0);
    await r.wait(2 * SECOND);
    assert.equal(r.api.count('dep'), 1);
    await r.app.stop();
  }
});

test('an unreadable /data is never overwritten; read again every 10 s, then merged on the safe side', async (t) => {
  let status = 'unreadable';
  let data = { quota: { day: TODAY, count: 700 }, lastAttemptAt: START - 10 * SECOND };
  const store = {
    saves: 0,
    load: () =>
      status === 'unreadable'
        ? { status, data: {} }
        : { status: 'ok', data: structuredClone(data) },
    async save(next) {
      this.saves += 1;
      data = structuredClone(next);
    },
  };
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(2 * MINUTE);
  assert.equal(store.saves, 0);
  assert.match(statusEn(s.fake), /unreadable: left untouched/);
  assert.doesNotMatch(statusEn(s.fake), /could not be written/);
  const counted = s.api.calls.length;
  status = 'ok';
  await s.wait(11 * SECOND);
  assert.ok(store.saves > 0);
  assert.equal(data.quota.count, 700 + counted, 'the larger count wins... plus ours');
  assert.doesNotMatch(statusEn(s.fake), /unreadable/);
});

test('the key never reaches the logs, /data, the status nor Gladys', async (t) => {
  const store = createMemoryStore();
  let n = 0;
  const api = createApi((call, a) => {
    n += 1;
    if (n === 1) return 'network';
    if (n === 3) return unauthenticated(a.clock.now());
    return defaultWorld(call, a);
  });
  const s = await setup({ store, api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(3 * MINUTE);
  await s.app.testConnection();
  await s.wait(MINUTE);
  const everything = JSON.stringify([
    s.lines,
    store.data,
    s.fake.connectionStatuses,
    s.fake.states,
    s.fake.discoveredDevices,
    s.fake.sceneEvents,
  ]);
  for (const part of [KEY, KEY.slice(0, 12), KEY.slice(-12)]) assert.ok(!everything.includes(part));
  assert.ok(s.api.calls.every((c) => !c.url.includes(KEY.slice(5, 20))));
});

test('no key: the stops say so, nothing is sent', async (t) => {
  const s = await setup({ config: { ...HOME, api_key: '' } });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(10 * MINUTE);
  assert.equal(s.api.calls.length, 0);
  assert.match(statusEn(s.fake), /No API key in the configuration/);
  assert.equal(s.fake.connectionStatus.connected, false);
});

test('a pause is never longer than 6 h; a pause in /data holds after a restart, a very long one is not believed', async () => {
  const s = await setup({
    store: createMemoryStore({
      pause: { dep: { until: START + HOUR, kind: 'rate', level429: 30 } },
    }),
  });
  await s.begin();
  await s.wait(30 * MINUTE);
  assert.equal(s.api.count('dep'), 0);
  assert.ok(s.api.count('alerts') >= 1, 'the alerts were not paused');
  await s.wait(31 * MINUTE);
  assert.ok(s.api.count('dep') >= 1);
  s.app.persisted.pause.dep = {
    until: null,
    kind: 'rate',
    status: null,
    level429: 30,
    level5xx: 30,
  };
  s.app.startPause('dep', { kind: 'rate' });
  assert.ok(s.app.pausedFor('dep') <= 6 * HOUR);
  s.app.startPause('dep', { kind: 'server' });
  assert.ok(s.app.pausedFor('dep') <= 6 * HOUR);
  await s.app.stop();
  const far = await setup({
    store: createMemoryStore({ pause: { dep: { until: START + 40 * HOUR, kind: 'rate' } } }),
  });
  await far.begin();
  assert.equal(far.api.count('dep'), 1);
  await far.app.stop();
});

test('a quota day later than today (the clock went back) keeps counting on it; after tomorrow, not believed', async () => {
  const later = await setup({
    store: createMemoryStore({ quota: { day: '2026-12-04', count: 9999 } }),
  });
  await later.begin();
  assert.equal(later.api.calls.length, 1);
  assert.equal(later.store.data.quota.count, 10000);
  await later.app.stop();
  const far = await setup({
    store: createMemoryStore({ quota: { day: '2026-12-09', count: 9999 } }),
  });
  await far.begin();
  assert.deepEqual(far.store.data.quota, { day: TODAY, count: 2 });
  await far.app.stop();
});

test('the alert ids reach /data before the scene events leave', async (t) => {
  const store = createMemoryStore();
  const extra = [];
  const s = await setup({
    store,
    api: createApi((call, a) =>
      call.kind === 'alerts' ? alertsDoc(a.clock.now(), extra) : defaultWorld(call, a),
    ),
  });
  t.after(() => s.app.stop());
  await s.begin();
  let seenAtSend = null;
  const publish = s.gladys.publishSceneEvent.bind(s.gladys);
  s.gladys.publishSceneEvent = (key, data) => {
    seenAtSend = store.data.watches.stop1.seen[data.alert_id];
    return publish(key, data);
  };
  extra.push(info('7', s.clock.now()));
  await s.wait(5 * MINUTE);
  assert.ok(Number.isFinite(seenAtSend), 'the id was saved before the event');
  assert.equal(alertEvents(s.fake).length, 1);
});

test('a key change in the process is tried even when both prints match the refusal of /data', async (t) => {
  const probe = await setup();
  probe.app.load();
  const salt = probe.app.persisted.salt;
  const target = probe.app.keyPrints(KEY);
  let twin = null;
  for (let i = 0; i < 2000000 && !twin; i += 1) {
    const candidate = `twin.${i.toString(36).padStart(12, '0')}`;
    const p = probe.app.keyPrints(candidate);
    if (p.a === target.a && p.b === target.b) twin = candidate;
  }
  await probe.app.stop();
  assert.ok(twin);
  const store = createMemoryStore({ salt, refused: target, lastAttemptAt: START - HOUR });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.calls.length, 0, 'the refused key of /data is not sent');
  await s.app.start({ ...HOME, api_key: twin });
  await s.wait(MINUTE);
  assert.equal(s.api.count('dep'), 1, 'another key typed in the process is tried');
});

test('a refusal found in this process survives /data becoming readable again', async (t) => {
  let status = 'unreadable';
  let data = { lastAttemptAt: START - HOUR };
  const store = {
    load: () =>
      status === 'unreadable'
        ? { status, data: {} }
        : { status: 'ok', data: structuredClone(data) },
    async save(next) {
      data = structuredClone(next);
    },
  };
  const s = await setup({ store, api: refusing(KEY) });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(31 * SECOND);
  assert.equal(s.api.calls.length, 1);
  assert.equal(s.app.isRefused(), true);
  status = 'ok';
  await s.wait(11 * SECOND);
  assert.match(data.refused?.a ?? '', /^[0-9a-f]{2}$/);
  assert.equal(s.app.isRefused(), true);
  await s.wait(HOUR);
  assert.equal(s.api.calls.length, 1, 'never sent again');
});

test('a round that fails still arms the next one', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  const round = s.app.round.bind(s.app);
  let fail = true;
  s.app.round = async (gen) => {
    if (fail) {
      fail = false;
      throw new Error('boom');
    }
    return round(gen);
  };
  await s.begin();
  assert.equal(s.api.calls.length, 0);
  await s.wait(MINUTE);
  assert.equal(s.api.count('dep'), 1);
});
