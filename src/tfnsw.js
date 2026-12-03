// -----------------------------------------------------------------------------
// The two Trip Planner endpoints of the Transport for NSW Open Data Hub: one
// GET with the key in the `Authorization` header (`apikey <key>`, as the API
// Basics page says: never in the URL), an honest User-Agent, a bounded time
// and a bounded body (cut before it is read in full); then each answer read
// strictly into small objects. Nothing here retries, waits or keeps state:
// the app paces the requests and decides.
//
// As documented on opendata.transport.nsw.gov.au (API Basics page, Trip
// Planner Swagger file of 2025-10-02 and technical documentation v3.3, read
// on 2026-12-03):
//   - a missing or wrong key: HTTP 401 with `{"ErrorDetails": {"Message":
//     "The calling application is unauthenticated."}}`; the same status may
//     come when the limits are exceeded: only that message is a refusal;
//   - over the rate limit (5 a second) or the quota (60,000 a day): HTTP 403
//     with an `X-Error-Detail` header "Account Over Rate Limit" or "Account
//     Over Quota Limit";
//   - the times are UTC, `YYYY-MM-DDTHH:MM:SSZ`.
// -----------------------------------------------------------------------------

import {
  ALERTS_URL,
  API_VERSION,
  DEPARTURES_URL,
  MAX_BODY_BYTES,
  MAX_ITEMS,
  PAUSE_MAX,
  PRIORITIES,
  PRODUCTS,
  REQUEST_TIMEOUT,
  USER_AGENT,
} from './constants.js';
import { readUtc } from './time.js';

const RETRY_AFTER_MAX_SECONDS = PAUSE_MAX / 1000;
/** An error body (401, 403) is read up to this size only. */
const ERROR_BODY_BYTES = 16 * 1024;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const TEXT_MAX = 2000;

/** The departures of one stop, from now, real time included. */
export function departuresUrl(stop, base = DEPARTURES_URL) {
  return `${base}?${new URLSearchParams({
    outputFormat: 'rapidJSON',
    coordOutputFormat: 'EPSG:4326',
    mode: 'direct',
    type_dm: 'stop',
    name_dm: stop,
    departureMonitorMacro: 'true',
    TfNSWDM: 'true',
    version: API_VERSION,
  })}`;
}

/** The alerts in effect at one stop on a Sydney date (`DD-MM-YYYY`). */
export function alertsUrl(stop, date, base = ALERTS_URL) {
  return `${base}?${new URLSearchParams({
    outputFormat: 'rapidJSON',
    filterDateValid: date,
    filterPublicationStatus: 'current',
    itdLPxx_selStop: stop,
    version: API_VERSION,
  })}`;
}

/**
 * One GET. Resolves `{ ok: true, json, serverDate }` or `{ ok: false, kind,
 * status?, retryAfter?, serverDate }`, `kind` among `network`, `timeout`,
 * `unauthenticated` (401 saying so), `rate` (429, or 403 over the rate
 * limit), `quota` (403 over the quota), `server` (5xx), `http` (another
 * status), `format`, `too_big`. Never throws, never says the key nor the URL.
 */
export async function getJson(target, key, { fetchImpl = fetch, timers = globalThis } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = timers.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT);
  let response;
  try {
    response = await fetchImpl(target, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `apikey ${key}`,
        'User-Agent': USER_AGENT,
      },
      redirect: 'error',
      signal: controller.signal,
    });
  } catch {
    timers.clearTimeout(timer);
    return { ok: false, kind: timedOut ? 'timeout' : 'network', serverDate: null };
  }
  const serverDate = readHttpDate(response.headers.get('date'));
  const base = { serverDate };
  try {
    const status = response.status;
    if (status === 429) {
      const retryAfter = readRetryAfter(response.headers.get('retry-after'), serverDate);
      return { ok: false, kind: 'rate', status, retryAfter, ...base };
    }
    if (status >= 500) {
      const retryAfter = readRetryAfter(response.headers.get('retry-after'), serverDate);
      return { ok: false, kind: 'server', status, retryAfter, ...base };
    }
    if (status === 401 || status === 403) {
      const detail = readString(response.headers.get('x-error-detail'), 200);
      const body = (await readBounded(response, ERROR_BODY_BYTES)) ?? '';
      return { ok: false, kind: readDenial(status, detail, body), status, ...base };
    }
    if (status !== 200) return { ok: false, kind: 'http', status, ...base };
    const type = response.headers.get('content-type') ?? '';
    if (!/\bjson\b/i.test(type)) return { ok: false, kind: 'format', status, ...base };
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return { ok: false, kind: 'too_big', status, ...base };
    }
    const text = await readBounded(response);
    if (text === null) return { ok: false, kind: 'too_big', status, ...base };
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, kind: 'format', status, ...base };
    }
    return { ok: true, json, ...base };
  } catch {
    return { ok: false, kind: timedOut ? 'timeout' : 'network', ...base };
  } finally {
    timers.clearTimeout(timer);
    // A body left unread is released, never kept open.
    response.body?.cancel?.().catch?.(() => {});
  }
}

/**
 * What a 401 or a 403 says: `quota`, `rate`, `unauthenticated` (a 401 whose
 * message says so, the documented refusal of the key) or `http`.
 */
export function readDenial(status, detail, body) {
  if (/over quota limit/i.test(detail)) return 'quota';
  if (/over rate limit/i.test(detail)) return 'rate';
  let message;
  try {
    const json = JSON.parse(body);
    message = readString(json?.ErrorDetails?.Message ?? json?.message, 300);
  } catch {
    message = '';
  }
  if (/over quota limit/i.test(message)) return 'quota';
  if (/over rate limit/i.test(message)) return 'rate';
  if (status === 401 && /\bunauthenticated\b/i.test(message)) return 'unauthenticated';
  return 'http';
}

/** The body as text, or `null` past `max` bytes (the rest never read). */
async function readBounded(response, max = MAX_BODY_BYTES) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

/** An HTTP date (`Thu, 03 Dec 2026 01:35:00 GMT`) in ms, or `null`. */
export function readHttpDate(value) {
  if (
    typeof value !== 'string' ||
    !/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value.trim())
  ) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** `Retry-After` in ms (seconds or an HTTP date read against the server's). */
export function readRetryAfter(value, serverDate) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Math.min(Number(text), RETRY_AFTER_MAX_SECONDS) * 1000;
  const at = readHttpDate(text);
  if (at !== null && serverDate !== null) return Math.max(0, at - serverDate);
  return null;
}

/** A text from the API, bounded, without control bytes; `''` when absent. */
export function readString(value, max = TEXT_MAX) {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  if (typeof value !== 'string') return '';
  const clean = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return [...clean].slice(0, max).join('');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * An alert text, which "may contain HTML tags and/or HTML entities": tags
 * dropped, the common entities decoded, bounded. Linear (no backtracking).
 */
export function readHtml(value, max = TEXT_MAX) {
  if (typeof value !== 'string') return '';
  const text = value
    .slice(0, 20000)
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,6});/gi, (all, name) => {
      if (name[0] === '#') {
        const code =
          name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return code > 31 && code < 0x110000 && !(code >= 0x7f && code <= 0x9f)
          ? String.fromCodePoint(code)
          : ' ';
      }
      return ENTITIES[name.toLowerCase()] ?? all;
    });
  return readString(text, max);
}

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** A list: an array, or absent (empty). `null` when something else or too long. */
export function readList(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  return value;
}

/** An id of the Trip Planner (digits, letters, `:`, `.`, `-`, `_`), or null. */
function readId(value, max = 64) {
  const text = typeof value === 'number' && Number.isInteger(value) ? String(value) : value;
  if (typeof text !== 'string') return null;
  const clean = text.trim();
  return clean.length > 0 && clean.length <= max && /^[A-Za-z0-9:._-]+$/.test(clean) ? clean : null;
}

// --- Departure monitor ---------------------------------------------------------

/** The ids a location answers to: its own and its parents' (platform, then stop). */
function locationIds(location) {
  const ids = [];
  let node = location;
  for (let depth = 0; depth < 4 && isObject(node); depth += 1) {
    const id = readId(node.id);
    if (id) ids.push(id);
    node = node.parent;
  }
  return ids;
}

/** One departure, or `null` when it lacks what places it. */
export function readEvent(item) {
  if (!isObject(item) || !isObject(item.transportation)) return null;
  const planned = readUtc(item.departureTimePlanned);
  if (planned === null) return null;
  let estimated = null;
  if (item.departureTimeEstimated !== undefined && item.departureTimeEstimated !== null) {
    estimated = readUtc(item.departureTimeEstimated);
    if (estimated === null) return null;
  }
  const tr = item.transportation;
  const route = readString(tr.disassembledName, 20) || readString(tr.number, 20);
  if (!route) return null;
  const productClass = isObject(tr.product) ? tr.product.class : undefined;
  const product = Number.isInteger(productClass) && PRODUCTS[productClass] ? productClass : null;
  const status = Array.isArray(item.realtimeStatus) ? item.realtimeStatus.slice(0, 10) : [];
  const location = isObject(item.location) ? item.location : {};
  return {
    route,
    routeId: readId(tr.id, 80) ?? route,
    destination: readString(isObject(tr.destination) ? tr.destination.name : '', 80),
    product,
    platform: readString(location.disassembledName, 40),
    stopIds: locationIds(location),
    planned,
    estimated,
    // Cancelled (as some answers flag it): nobody boards it, left out.
    cancelled:
      item.isCancelled === true || status.some((s) => typeof s === 'string' && /cancel/i.test(s)),
  };
}

/**
 * A departure monitor answer: `{ ok: true, events, locations }` where
 * `locations` lists `{ ids, name }` of the stops the request matched; or
 * `{ ok: false, kind }`: `api_error` (an `error` element), `format`,
 * `unreadable` (every departure of a non-empty list is unreadable). One
 * unreadable departure is left out alone (`skipped` counts them).
 */
export function readDepartures(json) {
  if (!isObject(json)) return { ok: false, kind: 'format' };
  if (isObject(json.error) && readString(json.error.message))
    return { ok: false, kind: 'api_error' };
  const items = readList(json.stopEvents);
  const places = readList(json.locations);
  if (!items || !places) return { ok: false, kind: 'format' };
  const locations = [];
  for (const place of places) {
    if (!isObject(place)) return { ok: false, kind: 'format' };
    const ids = locationIds(place);
    if (place.properties && isObject(place.properties)) {
      const stopId = readId(place.properties.stopId);
      if (stopId) ids.push(stopId);
    }
    locations.push({
      ids,
      name: readString(place.disassembledName, 80) || readString(place.name, 80),
    });
  }
  const events = [];
  let skipped = 0;
  for (const item of items) {
    const event = readEvent(item);
    // One departure that cannot be read is left out alone; when none can be
    // read, the answer itself is not.
    if (event) events.push(event);
    else skipped += 1;
  }
  if (events.length === 0 && skipped > 0) return { ok: false, kind: 'unreadable' };
  return { ok: true, events, locations, skipped };
}

// --- Service alerts --------------------------------------------------------------

/** The Transport for NSW sites only: an alert link elsewhere is dropped. */
function readAlertUrl(value) {
  const text = readString(value, 400);
  const m = /^https?:\/\/((?:www\.)?transportnsw\.info)(\/[^\s"<>]*)?$/i.exec(text);
  return m ? `https://${m[1].toLowerCase()}${m[2] ?? '/'}` : '';
}

/** One alert, or `null` when it lacks its id or any text. */
export function readAlert(item) {
  if (!isObject(item)) return null;
  const id = readId(item.id);
  const description = readHtml(item.content, 900);
  const headline =
    readHtml(item.subtitle, 300) ||
    readHtml(item.urlText, 300) ||
    [...description].slice(0, 300).join('');
  if (!id || !headline) return null;
  const priority = PRIORITIES.includes(item.priority) ? item.priority : null;
  const stamps = isObject(item.timestamps) ? item.timestamps : {};
  const validity = Array.isArray(stamps.validity) ? stamps.validity.slice(0, 50) : [];
  const starts = validity
    .filter(isObject)
    .map((v) => readUtc(v.from))
    .filter((v) => v !== null);
  const availability = isObject(stamps.availability) ? readUtc(stamps.availability.from) : null;
  return {
    id,
    headline,
    description,
    priority,
    major: priority === 'high' || priority === 'veryHigh',
    // The start of the event (the earliest validity), else its publication.
    start: starts.length > 0 ? Math.min(...starts) : (availability ?? readUtc(stamps.creation)),
    modified: readUtc(stamps.lastModification),
    url: readAlertUrl(item.url),
    type: readString(item.type, 20),
  };
}

/**
 * A service alerts answer: `{ ok: true, alerts }` (current ones, one per id),
 * or `{ ok: false, kind }` (`api_error`, `format`, `unreadable`).
 */
export function readAlerts(json) {
  if (!isObject(json)) return { ok: false, kind: 'format' };
  if (isObject(json.error) && readString(json.error.message))
    return { ok: false, kind: 'api_error' };
  if (json.infos !== undefined && json.infos !== null && !isObject(json.infos)) {
    return { ok: false, kind: 'format' };
  }
  const list = readList(isObject(json.infos) ? json.infos.current : null);
  if (!list) return { ok: false, kind: 'format' };
  const alerts = [];
  for (const item of list) {
    const alert = readAlert(item);
    if (!alert) return { ok: false, kind: 'unreadable' };
    if (!alerts.some((a) => a.id === alert.id)) alerts.push(alert);
  }
  return { ok: true, alerts };
}
