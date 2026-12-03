// The Trip Planner client: URLs without the key, the key in the header,
// strict reading of the departure monitor and of the alerts, the 401 and 403
// told apart, bounded bodies and times.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  alertsUrl,
  departuresUrl,
  getJson,
  readAlerts,
  readDenial,
  readDepartures,
  readHtml,
} from '../src/tfnsw.js';
import { MAX_BODY_BYTES, MAX_ITEMS, REQUEST_TIMEOUT, USER_AGENT } from '../src/constants.js';
import { settle, testClock } from './kit/clock.mjs';
import {
  KEY,
  START,
  alertsDoc,
  depDoc,
  event,
  info,
  json,
  overLimit,
  stopLocation,
  unauthenticated,
} from './helpers/setup.js';

const NOW = START;

test('the URLs: documented parameters, never the key', () => {
  const dep = new URL(departuresUrl('200060'));
  assert.equal(dep.origin + dep.pathname, 'https://api.transport.nsw.gov.au/v1/tp/departure_mon');
  assert.equal(dep.searchParams.get('outputFormat'), 'rapidJSON');
  assert.equal(dep.searchParams.get('coordOutputFormat'), 'EPSG:4326');
  assert.equal(dep.searchParams.get('mode'), 'direct');
  assert.equal(dep.searchParams.get('type_dm'), 'stop');
  assert.equal(dep.searchParams.get('name_dm'), '200060');
  assert.equal(dep.searchParams.get('TfNSWDM'), 'true');
  const alerts = new URL(alertsUrl('200060', '03-12-2026'));
  assert.equal(alerts.pathname, '/v1/tp/add_info');
  assert.equal(alerts.searchParams.get('itdLPxx_selStop'), '200060');
  assert.equal(alerts.searchParams.get('filterDateValid'), '03-12-2026');
  assert.equal(alerts.searchParams.get('filterPublicationStatus'), 'current');
  for (const url of [dep, alerts]) assert.ok(!url.href.includes(KEY));
});

test('departures: planned, estimated, platform, parent stop, product, cancelled', () => {
  const doc = depDoc([
    event(NOW, 4, { late: 2 }),
    event(NOW, 9, { late: null, route: '333', dest: 'Bondi Beach', product: 5 }),
    event(NOW, 12, { extra: { isCancelled: true } }),
    event(NOW, 13, { extra: { realtimeStatus: ['CANCELLED'] } }),
  ]);
  const read = readDepartures(doc);
  assert.equal(read.ok, true);
  assert.deepEqual(read.locations, [{ ids: ['200060', '200060'], name: 'Central Station' }]);
  const [a, b, c, d] = read.events;
  assert.equal(a.route, 'T1');
  assert.equal(a.destination, 'Hornsby');
  assert.equal(a.platform, 'Platform 18');
  assert.deepEqual(a.stopIds, ['20006018', '200060']);
  assert.equal(a.estimated - a.planned, 2 * 60000);
  assert.equal(a.product, 1);
  assert.equal(b.estimated, null);
  assert.equal(b.product, 5);
  assert.equal(c.cancelled, true);
  assert.equal(d.cancelled, true);
  assert.equal(a.cancelled, false);
  // Empty: no departure, no location.
  assert.deepEqual(readDepartures({ version: '10.2.1.42' }), {
    ok: true,
    events: [],
    locations: [],
    skipped: 0,
  });
});

test('departures: an answer where none can be read is refused, one alone is left out; errors and shapes', () => {
  for (const bad of [
    { departureTimePlanned: '2026-12-03T12:35:00' },
    { departureTimeEstimated: 'soon' },
    { transportation: null },
    { transportation: { product: { class: 1 } } },
  ]) {
    const item = { ...event(NOW, 3), ...bad };
    assert.equal(readDepartures(depDoc([item])).kind, 'unreadable', JSON.stringify(bad));
  }
  // One unreadable departure among readable ones is left out alone.
  const mixed = readDepartures(
    depDoc([event(NOW, 3), { ...event(NOW, 5), departureTimePlanned: 'soon' }, event(NOW, 8)]),
  );
  assert.equal(mixed.ok, true);
  assert.equal(mixed.events.length, 2);
  assert.equal(mixed.skipped, 1);
  assert.equal(readDepartures(depDoc([event(NOW, 3)])).skipped, 0);
  assert.equal(readDepartures({ error: { message: 'version' } }).kind, 'api_error');
  assert.equal(readDepartures([]).kind, 'format');
  assert.equal(readDepartures({ stopEvents: {} }).kind, 'format');
  assert.equal(readDepartures({ locations: [1] }).kind, 'format');
  const many = Array.from({ length: MAX_ITEMS + 1 }, () => event(NOW, 3));
  assert.equal(readDepartures(depDoc(many)).kind, 'format');
  // An unknown product class is no product, the departure still counts.
  assert.equal(readDepartures(depDoc([event(NOW, 3, { product: 99 })])).events[0].product, null);
  // A location id read from its properties too.
  const loc = { ...stopLocation('10101100'), id: 'other' };
  assert.ok(readDepartures(depDoc([], [loc])).locations[0].ids.includes('10101100'));
});

test('alerts: HTML stripped, entities decoded, priority, start, link only to transportnsw.info', () => {
  const doc = alertsDoc(NOW, [
    info('A1', NOW, { priority: 'veryHigh', ago: 30 }),
    info('A2', NOW, { extra: { url: 'https://evil.test/x' } }),
    info('A1', NOW),
  ]);
  const read = readAlerts(doc);
  assert.equal(read.ok, true);
  assert.equal(read.alerts.length, 2, 'one per id');
  const [a, b] = read.alerts;
  assert.equal(a.headline, 'Lifts unavailable at Central & Town Hall (A1)');
  assert.equal(a.description, 'Use the ramps.');
  assert.equal(a.priority, 'veryHigh');
  assert.equal(a.major, true);
  assert.equal(a.start, NOW - 30 * 60000);
  assert.equal(a.url, 'https://transportnsw.info/alerts/details#/A1');
  assert.equal(b.major, false);
  assert.equal(b.url, '');
  // No alert: an empty list; `infos` absent too.
  assert.deepEqual(readAlerts(alertsDoc(NOW, [])), { ok: true, alerts: [] });
  assert.deepEqual(readAlerts({ version: '1' }), { ok: true, alerts: [] });
  assert.equal(readAlerts({ infos: [] }).kind, 'format');
  assert.equal(readAlerts({ error: { message: 'x' } }).kind, 'api_error');
  // An alert without id or text cannot be read.
  assert.equal(readAlerts(alertsDoc(NOW, [{ id: 'x' }])).kind, 'unreadable');
  assert.equal(readAlerts(alertsDoc(NOW, [{ subtitle: 'x' }])).kind, 'unreadable');
  // A headline from the link text, then from the content.
  const fallback = readAlerts(
    alertsDoc(NOW, [
      { id: 'B', content: '<p>Only content</p>' },
      { id: 'C', urlText: 'Link' },
    ]),
  );
  assert.deepEqual(
    fallback.alerts.map((x) => [x.headline, x.start, x.priority]),
    [
      ['Only content', null, null],
      ['Link', null, null],
    ],
  );
});

test('readHtml: linear, bounded, no control character from an entity', () => {
  assert.equal(readHtml('a &#65; &#x42; &lt;b&gt; &unknown; &#7; &#128;'), 'a A B <b> &unknown;');
  assert.equal(readHtml('<'.repeat(50000)).length <= 2000, true);
  const started = performance.now();
  readHtml(`${'<a '.repeat(10000)}x`);
  assert.ok(performance.now() - started < 500);
  assert.equal(readHtml(42), '');
});

test('the 401 and 403 told apart: only "unauthenticated" on a 401 is a refusal', () => {
  const msg = (m) => JSON.stringify({ ErrorDetails: { Message: m } });
  assert.equal(
    readDenial(401, '', msg('The calling application is unauthenticated.')),
    'unauthenticated',
  );
  assert.equal(readDenial(403, '', msg('The calling application is unauthenticated.')), 'http');
  assert.equal(readDenial(401, '', 'not json'), 'http');
  assert.equal(readDenial(401, '', ''), 'http');
  assert.equal(readDenial(403, 'Account Over Rate Limit', ''), 'rate');
  assert.equal(
    readDenial(403, 'Account Over Quota Limit', '{"message":"Account over rate limit"}'),
    'quota',
  );
  assert.equal(readDenial(401, 'Account Over Quota Limit', msg('unauthenticated')), 'quota');
  assert.equal(readDenial(403, '', '{"code":403,"message":"Account over rate limit"}'), 'rate');
  assert.equal(readDenial(403, '', ''), 'http');
});

test('getJson: the key in the Authorization header, an honest User-Agent, no redirect', async () => {
  let init;
  let target;
  const ok = await getJson('https://x.test/a', KEY, {
    fetchImpl: async (u, i) => {
      target = u;
      init = i;
      return json({ a: 1 }, { date: NOW });
    },
  });
  assert.deepEqual(ok, { ok: true, json: { a: 1 }, serverDate: NOW - (NOW % 1000) });
  assert.equal(init.headers.Authorization, `apikey ${KEY}`);
  assert.equal(init.headers.Accept, 'application/json');
  assert.ok(!target.includes(KEY));
  assert.equal(init.headers['User-Agent'], USER_AGENT);
  assert.match(
    USER_AGENT,
    /^gladys-nsw-departures\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/LM1LC3N7\/gladys-nsw-departures\)$/,
  );
  assert.equal(init.redirect, 'error');
});

test('getJson: statuses sorted, never the key in a result', async () => {
  const answer = (response) => getJson('u', KEY, { fetchImpl: async () => response });
  const rate = await answer(
    json({}, { status: 429, date: NOW, headers: { 'retry-after': '120' } }),
  );
  assert.equal(rate.kind, 'rate');
  assert.equal(rate.retryAfter, 120000);
  const huge = await answer(json({}, { status: 429, headers: { 'retry-after': '99999999' } }));
  assert.equal(huge.retryAfter, 6 * 3600 * 1000);
  assert.equal((await answer(json({}, { status: 503 }))).kind, 'server');
  assert.equal((await answer(unauthenticated(NOW))).kind, 'unauthenticated');
  assert.equal((await answer(overLimit(NOW, 'Rate'))).kind, 'rate');
  assert.equal((await answer(overLimit(NOW, 'Quota'))).kind, 'quota');
  assert.equal((await answer(json({}, { status: 403 }))).kind, 'http');
  assert.equal((await answer(json({}, { status: 404 }))).kind, 'http');
  const html = await answer(new Response('<html>', { headers: { 'content-type': 'text/html' } }));
  assert.equal(html.kind, 'format');
  const broken = await answer(json('{"a":'));
  assert.equal(broken.kind, 'format');
  for (const r of [rate, html, broken]) assert.ok(!JSON.stringify(r).includes(KEY));
});

test('getJson: a body too large is cut, announced or streamed; an error body too', async () => {
  const announced = await getJson('u', KEY, {
    fetchImpl: async () => json({}, { headers: { 'content-length': String(MAX_BODY_BYTES + 1) } }),
  });
  assert.equal(announced.kind, 'too_big');
  const endless = () => {
    const box = { pulled: 0 };
    box.stream = new ReadableStream({
      pull(controller) {
        box.pulled += 1;
        if (box.pulled > 1000) controller.close();
        else controller.enqueue(new Uint8Array(64 * 1024));
      },
    });
    return box;
  };
  const big = endless();
  const streamed = await getJson('u', KEY, {
    fetchImpl: async () =>
      new Response(big.stream, { headers: { 'content-type': 'application/json' } }),
  });
  assert.equal(streamed.kind, 'too_big');
  assert.ok(big.pulled < 60, `${big.pulled} chunks read`);
  const error = endless();
  const denied = await getJson('u', KEY, {
    fetchImpl: async () => new Response(error.stream, { status: 401 }),
  });
  assert.equal(denied.kind, 'http');
  assert.ok(error.pulled < 5, `${error.pulled} chunks of an error body read`);
});

test('getJson: a server that never answers times out at 15 s, never throws', async () => {
  const clock = testClock({ start: NOW });
  const job = getJson('u', KEY, {
    timers: clock.timers,
    fetchImpl: (_u, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      ),
  });
  await clock.advance(REQUEST_TIMEOUT);
  // Bounded: a request that would not end fails the test, never hangs it.
  const outcome = await Promise.race([job, settle(20).then(() => 'still pending')]);
  assert.deepEqual(outcome, { ok: false, kind: 'timeout', serverDate: null });
  const refused = await getJson('u', KEY, {
    fetchImpl: async () => {
      throw new TypeError(`fetch failed apikey ${KEY}`);
    },
  });
  assert.equal(JSON.stringify(refused).includes(KEY), false);
});
