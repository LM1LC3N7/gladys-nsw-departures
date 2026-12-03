// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted Transport for NSW and a
// virtual clock (gladys-testkit `testClock`: each clock read moves 1 µs,
// timers fire only through `advance`). The hub answers through a
// `world(call, api)` function: a JSON body (200, dated by the virtual clock),
// a Response, 'timeout' (never answers), 'network' (refused), or a promise
// of one of them.
//
// The answers are built after the Trip Planner Swagger file (2025-10-02) and
// the API Basics page of the Open Data Hub (no real key in this project).
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { NswApp } from '../../src/app.js';
import { normalizeConfig } from '../../src/config.js';
import { buildDevices } from '../../src/devices.js';
import { createMemoryStore } from '../../src/store.js';
import { settle, testClock } from '../kit/clock.mjs';

export const SELECTOR = 'nsw-departures';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** A test key only (never a real one), shaped as the hub's tokens. */
export const KEY = 'test.eyJhbGciOiJIUzI1NiJ9.c2FtcGxlLW9ubHk.ZmFrZV9zaWduYXR1cmU';

/** Thursday 3 December 2026, 12:35:00 in Sydney (AEDT, UTC+11). */
export const START = Date.parse('2026-12-03T01:35:00Z');
export const TODAY = '2026-12-03';

/** Central Station (200060), the example of the Swagger file's family. */
export const HOME = { api_key: KEY, stop1_stop: '200060' };

/** The time `begin` lets the first round run (requests 1 s apart). */
export const BEGIN = 20 * SECOND;

/** A UTC time as the Trip Planner sends it: `2026-12-03T01:35:00Z`. */
export const iso = (ms) => `${new Date(Math.floor(ms / 1000) * 1000).toISOString().slice(0, 19)}Z`;

/** A feature id and a device id. */
export const F = (slot, id, key) => `ext:${SELECTOR}:stop:${slot}-${id}:${key}`;
export const D = (slot, id) => `ext:${SELECTOR}:stop:${slot}-${id}`;

/** The location of a stop as `locations` lists it. */
export const stopLocation = (id = '200060', name = 'Central Station') => ({
  id,
  name: `${name}, Sydney`,
  disassembledName: name,
  type: 'stop',
  isGlobalId: true,
  properties: { stopId: id },
});

/** One departure `minutes` ahead of `now` (estimated when `late` is a number). */
export function event(now, minutes, over = {}) {
  const {
    late = 0,
    route = 'T1',
    dest = 'Hornsby',
    stop = '200060',
    platform = 'Platform 18',
  } = over;
  const planned = now + minutes * MINUTE;
  const out = {
    location: {
      id: `${stop}${platform.slice(-2).trim()}`,
      name: `${platform}, Central Station, Sydney`,
      disassembledName: platform,
      type: 'platform',
      parent: { id: stop, name: 'Central Station, Sydney', type: 'stop' },
    },
    departureTimePlanned: iso(planned),
    departureTimeEstimated: late === null ? undefined : iso(planned + late * MINUTE),
    transportation: {
      id: `nsw:${route}:H:sj2`,
      name: `Sydney Trains Network ${route}`,
      disassembledName: route,
      number: `${route} Line`,
      iconId: 1,
      description: 'Line',
      product: { class: over.product ?? 1, name: 'Sydney Trains Network', iconId: 1 },
      destination: { id: '10101101', name: dest },
    },
    isRealtimeControlled: late !== null,
    ...over.extra,
  };
  if (late === null) delete out.departureTimeEstimated;
  return out;
}

/** A departure monitor answer. */
export const depDoc = (events, locations = [stopLocation()]) => ({
  version: '10.2.1.42',
  locations,
  stopEvents: events,
});

/** One service alert, started `ago` minutes before `now`. */
export function info(id, now, over = {}) {
  return {
    id: String(id),
    version: 1,
    type: 'stopInfo',
    priority: over.priority ?? 'normal',
    urlText: `Alert ${id}`,
    url: `https://transportnsw.info/alerts/details#/${id}`,
    subtitle: over.subtitle ?? `Lifts unavailable at Central &amp; <b>Town Hall</b> (${id})`,
    content: '<div>Use the ramps.</div>',
    timestamps: {
      creation: iso(now - (over.ago ?? 10) * MINUTE),
      lastModification: iso(now - (over.ago ?? 10) * MINUTE),
      availability: { from: iso(now - (over.ago ?? 10) * MINUTE), to: iso(now + 9 * HOUR) },
      validity: [{ from: iso(now - (over.ago ?? 10) * MINUTE), to: iso(now + 9 * HOUR) }],
    },
    affected: { stops: [{ id: '200060', name: 'Central Station' }] },
    ...over.extra,
  };
}
export const alertsDoc = (now, infos) => ({
  version: '10.2.1.42',
  timestamp: iso(now),
  infos: { current: infos },
});

export function json(body, { status = 200, date, headers = {} } = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(date === null || date === undefined ? {} : { date: new Date(date).toUTCString() }),
      ...headers,
    },
  });
}

/** The documented refusal: 401, "The calling application is unauthenticated." */
export const unauthenticated = (date) =>
  json(
    {
      ErrorDetails: {
        TransactionId: '00000153065eb1f7-38f0e',
        ErrorDateTime: '2026-12-03T12:35:02.676+11:00',
        Message: 'The calling application is unauthenticated.',
        RequestedUrl: '/v1/tp/departure_mon',
        RequestMethod: 'GET',
      },
    },
    { status: 401, date },
  );

/** The documented limits: 403 with `X-Error-Detail`. */
export const overLimit = (date, which = 'Rate') =>
  json(
    { code: 403, message: 'Account over rate limit' },
    { status: 403, date, headers: { 'x-error-detail': `Account Over ${which} Limit` } },
  );

const abortable = (signal, kind) =>
  new Promise((_, reject) => {
    if (kind === 'network') reject(new TypeError('fetch failed'));
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

/** The endpoint of a request: `dep`, `alerts`. */
export function kindOf(url) {
  const u = new URL(url);
  if (u.pathname.endsWith('/departure_mon')) return 'dep';
  if (u.pathname.endsWith('/add_info')) return 'alerts';
  return 'other';
}

/** The default hub: a T1 in 4 min (2 min late), a T9 in 11 min, no alert. */
export function defaultWorld(call, api) {
  const now = api.clock.now();
  switch (call.kind) {
    case 'dep':
      return depDoc(
        [event(now, 4, { late: 2 }), event(now, 11, { route: 'T9', dest: 'Gordon' })],
        [stopLocation(call.params.get('name_dm'))],
      );
    case 'alerts':
      return alertsDoc(now, []);
    default:
      return 'network';
  }
}

/** A scripted hub: every request is recorded with the virtual time. */
export function createApi(world = defaultWorld) {
  const api = { world, calls: [], open: 0, peak: 0, clock: null };
  api.fetch = async (url, init) => {
    const u = new URL(String(url));
    const call = {
      url: String(url),
      kind: kindOf(String(url)),
      params: u.searchParams,
      init,
      at: api.clock.elapsed,
      wall: api.clock.now(),
    };
    api.calls.push(call);
    api.open += 1;
    api.peak = Math.max(api.peak, api.open);
    try {
      const answer = await api.world(call, api);
      if (answer === 'timeout' || answer === 'network') {
        return await abortable(init?.signal, answer);
      }
      if (answer instanceof Response) return answer;
      return json(answer, { date: api.clock.now() });
    } finally {
      api.open -= 1;
    }
  };
  api.count = (kind) => api.calls.filter((c) => c.kind === kind).length;
  return api;
}

/** The devices of a configuration as created by the user in Gladys. */
export function createdDevices(config) {
  const gladys = createFakeGladys({ selector: SELECTOR });
  return buildDevices(gladys, normalizeConfig(config));
}

export async function setup({
  config = HOME,
  devices,
  store = createMemoryStore(),
  api = createApi(),
  created = true,
  start = START,
  wall = { offset: 0 },
} = {}) {
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config,
    devices: devices ?? (created ? createdDevices(config) : []),
  });
  await gladys.connect();
  const clock = testClock({ start });
  clock.wall = () => clock.now() + wall.offset;
  api.clock = clock;
  const lines = [];
  const log = (...args) => lines.push(args.map(String).join(' '));
  const app = new NswApp({
    gladys,
    logger: { lines, info: log, warn: log, error: log, debug: log },
    now: () => clock.wall(),
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
    fetchImpl: api.fetch,
  });
  const wait = async (ms) => {
    await clock.advance(ms);
    await settle(10);
  };
  /** Starts and lets the first round end. */
  const begin = async (cfg = config) => {
    await app.start(cfg);
    await wait(0);
    await wait(BEGIN);
  };
  return { app, gladys, fake: gladys.fake, clock, store, api, wait, begin, lines, wall };
}

/** The values published for a feature, in order. */
export const published = (fake, id) =>
  fake.states
    .filter((s) => s.device_feature_external_id === id)
    .map((s) => (s.text !== undefined ? s.text : s.state));

/** The "new alert" scene events. */
export const alertEvents = (fake) => fake.sceneEvents.filter((e) => e.key === 'new_alert');

/** The status message in English. */
export const statusEn = (fake) => fake.connectionStatus?.message?.en ?? '';
