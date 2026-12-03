// -----------------------------------------------------------------------------
// The configuration filled in by the user, read strictly: an empty field is
// absent (never 0), a number is a plain decimal, an id holds only digits. A
// refused field is named by its key, never echoed back; the key is never
// echoed, logged nor kept anywhere but in memory.
// -----------------------------------------------------------------------------

import {
  BUDGET_DEFAULT,
  BUDGET_MAX,
  BUDGET_MIN,
  KEY_PATTERN,
  KIND,
  NAME_MAX,
  REFRESH_DEFAULT,
  REFRESH_MAX,
  REFRESH_MIN,
  ROUTE,
  ROUTES_MAX,
  STOP_ID,
  STOP_SLOTS,
} from './constants.js';

export const LANGUAGES = ['en', 'fr'];

// Any control character (C0, DEL, C1): never in a name, an id or a key.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** The keys of the fields of a watched stop (manifest `config_schema`). */
export const watchKeys = (slot) => ({
  name: `stop${slot}_name`,
  id: `stop${slot}_stop`,
  routes: `stop${slot}_routes`,
});

const isBlank = (value) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/**
 * A number typed by the user: `null` when blank, `NaN` when not a plain
 * decimal (`Number('')` is 0, `Number('1e3')` 1000: both refused here).
 */
export function readNumber(value) {
  if (isBlank(value)) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const text = value.trim();
  return /^[-+]?\d{1,7}(\.\d{1,6})?$/.test(text) ? Number(text) : NaN;
}

/** A whole number in a range: the default when blank, `undefined` when refused. */
function readInteger(value, min, max, fallback) {
  const number = readNumber(value);
  if (number === null) return fallback;
  if (Number.isNaN(number) || !Number.isInteger(number) || number < min || number > max) {
    return undefined;
  }
  return number;
}

/** A free text: `null` when blank, `undefined` when refused (control byte). */
function readText(value) {
  if (isBlank(value)) return null;
  if (typeof value !== 'string' || CONTROL.test(value)) return undefined;
  return value.trim().replace(/\s+/g, ' ');
}

/**
 * The API key: `null` when blank, `undefined` when refused (never echoed).
 * The hub shows it as a token; "apikey " typed before it (as in its API
 * console) is taken away: the integration adds it to the header itself.
 */
export function readKey(value) {
  if (isBlank(value)) return null;
  if (typeof value !== 'string') return undefined;
  const key = value.trim().replace(/^apikey\s+/i, '');
  return KEY_PATTERN.test(key) ? key : undefined;
}

/** Route names, comma or semicolon separated, upper case, unique, bounded. */
export function readRoutes(value) {
  if (isBlank(value)) return { routes: [] };
  if (typeof value !== 'string' || CONTROL.test(value)) return { error: 'routes_invalid' };
  const routes = [];
  for (const part of value.split(/[,;]/)) {
    const text = part.trim();
    if (!text) continue;
    if (!ROUTE.test(text)) return { error: 'routes_invalid' };
    const route = text.toUpperCase();
    if (!routes.includes(route)) routes.push(route);
  }
  if (routes.length > ROUTES_MAX) return { error: 'routes_too_many' };
  return { routes };
}

function readWatch(raw, slot) {
  const keys = watchKeys(slot);
  const value = raw[keys.id];
  if (isBlank(value)) {
    // A name or routes without a stop: said, not left silent.
    if (!isBlank(raw[keys.name]) || !isBlank(raw[keys.routes])) {
      return { errors: [{ field: keys.id, code: 'stop_missing' }] };
    }
    return {};
  }
  const errors = [];
  const id =
    typeof value === 'number' && Number.isInteger(value) ? String(value) : String(value).trim();
  if (!STOP_ID.test(id)) errors.push({ field: keys.id, code: 'stop_invalid' });
  const routes = readRoutes(raw[keys.routes]);
  if (routes.error) errors.push({ field: keys.routes, code: routes.error });
  const name = readText(raw[keys.name]);
  if (name === undefined || (name && [...name].length > NAME_MAX)) {
    errors.push({ field: keys.name, code: 'name_invalid' });
  }
  if (errors.length > 0) return { errors };
  // A leading zero is kept: the Trip Planner ids are strings of digits.
  return {
    watch: { kind: KIND, slot, id, name: name || null, routes: routes.routes },
    errors: [],
  };
}

/**
 * The configuration the app runs with. `watches` holds the valid ones only;
 * `errors` names each refused field (never its value). A refused key counts
 * as no key: the watches say so, nothing is sent with it.
 */
export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const errors = [];
  const language = LANGUAGES.includes(source.language) ? source.language : 'en';
  let refreshSeconds = readInteger(source.refresh_seconds, REFRESH_MIN, REFRESH_MAX, null);
  if (refreshSeconds === undefined) errors.push({ field: 'refresh_seconds', code: 'refresh' });
  refreshSeconds = refreshSeconds ?? REFRESH_DEFAULT;
  let dailyBudget = readInteger(source.daily_budget, BUDGET_MIN, BUDGET_MAX, null);
  if (dailyBudget === undefined) errors.push({ field: 'daily_budget', code: 'budget' });
  dailyBudget = dailyBudget ?? BUDGET_DEFAULT;
  const key = readKey(source.api_key);
  if (key === undefined) errors.push({ field: 'api_key', code: 'key_invalid' });
  const watches = [];
  for (const slot of STOP_SLOTS) {
    const result = readWatch(source, slot);
    if (result.watch) watches.push(result.watch);
    errors.push(...(result.errors ?? []));
  }
  return { language, refreshSeconds, dailyBudget, key: key ?? null, watches, errors };
}

/** The key of a watch in the maps and in /data: `stop1`. */
export const watchKey = (watch) => `${watch.kind}${watch.slot}`;
