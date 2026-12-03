// -----------------------------------------------------------------------------
// The fixed values of the integration: the two Trip Planner endpoints of the
// Transport for NSW Open Data Hub, their pace and daily quota, the bounds of
// what is read, and the keys shared with the manifest.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of the package (the release bumps it): the User-Agent follows. */
export const VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

/** Trip Planner departure monitor (`departure_mon`, Swagger of 2025-10-02). */
export const DEPARTURES_URL = 'https://api.transport.nsw.gov.au/v1/tp/departure_mon';
/** Trip Planner service alerts (`add_info`). */
export const ALERTS_URL = 'https://api.transport.nsw.gov.au/v1/tp/add_info';
/** The API version asked (the default of the Swagger file). */
export const API_VERSION = '10.2.1.42';

/** An honest User-Agent naming the integration, never a browser's. */
export const USER_AGENT = `gladys-nsw-departures/${VERSION} (+https://github.com/LM1LC3N7/gladys-nsw-departures)`;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** One request at a time, 1 s at least between the starts of two (the plan allows 5 a second). */
export const REQUEST_GAP = SECOND;
/** One request never lasts longer (connection, answer and body). */
export const REQUEST_TIMEOUT = 15 * SECOND;
/** A body larger than this is cut before it is read in full (memory bound). */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Items read per answer at most; a longer list is refused (never cut). */
export const MAX_ITEMS = 500;

/** The read interval of the departures, in seconds (config `refresh_seconds`). */
export const REFRESH_DEFAULT = 60;
export const REFRESH_MIN = 30;
export const REFRESH_MAX = 600;

/**
 * The daily budget of the key, in requests (config `daily_budget`). The
 * default "Bronze" plan of the Open Data Hub grants 60,000 requests a day and
 * 5 a second per key, all the APIs together (API Basics page, read on
 * 2026-12-03); the integration keeps far under it.
 */
export const BUDGET_DEFAULT = 10000;
export const BUDGET_MIN = 500;
export const BUDGET_MAX = 60000;
/** The planned reads use at most this share of the budget (room for the button). */
export const BUDGET_SHARE = 0.9;
/** Of that share, the alerts get this part, the departures the rest. */
export const ALERTS_SHARE = 0.2;

/** The alerts are read every 5 minutes at least (a round within 5 s of it counts). */
export const ALERTS_INTERVAL = 5 * MINUTE;
export const ALERTS_SLACK = 5 * SECOND;
/** A failed alerts read is retried later, doubled, bounded. */
export const ALERTS_RETRY_MAX = HOUR;
/** A stop the Trip Planner does not know is asked again after this. */
export const MISSING_RETRY = 30 * MINUTE;

/** Pauses after a 429 (or "over rate limit") and a server error, doubled, bounded. */
export const PAUSE_429_FIRST = 2 * MINUTE;
export const PAUSE_5XX_FIRST = MINUTE;
export const PAUSE_MIN = MINUTE;
export const PAUSE_MAX = 6 * HOUR;
/** The hub says the daily quota of the key is spent: at least this pause. */
export const QUOTA_PAUSE_MIN = HOUR;
/**
 * ...and at most this one: the hour of the reset is an assumption, so a
 * pause never runs a whole day on it; the key is tried again, and paused again.
 */
export const QUOTA_PAUSE_MAX = 3 * HOUR;
/** After the local midnight of Sydney, the new day of the quota starts this late. */
export const QUOTA_RESET_MARGIN = 5 * MINUTE;

/** `getConfig()` failing on a connection: retried forever, spaced out. */
export const CONFIG_RETRY_FIRST = 5 * SECOND;
export const CONFIG_RETRY_MAX = 5 * MINUTE;

/**
 * A server `Date` further than this from the local clock is not believed: the
 * local clock is wrong, or the answer is an old copy. Nothing is published.
 */
export const CLOCK_SKEW = 5 * MINUTE;
/** Departures counted on the counter: within this window. */
export const WINDOW_MINUTES = 30;
/** A departure further than this is ignored (the next ones come first). */
export const HORIZON = 6 * HOUR;
/** A departure up to this much in the past is "due" (0 min). */
export const LEAVING_GRACE = MINUTE;
/** An estimated time this much after the planned one is said late. */
export const LATE_AFTER = MINUTE;

/** Alert ids remembered per watch (scene trigger), and for how long. */
export const SEEN_MAX = 500;
export const SEEN_KEEP = 7 * DAY;
/** Scene events fired per watch and per read, at most. */
export const SCENE_EVENTS_PER_READ = 10;
/** An alert is announced when it started within this before the read. */
export const FRESH_ALERT = DAY;

/** Watched stops (one Gladys device each). */
export const STOP_SLOTS = [1, 2, 3, 4];
export const ROUTES_MAX = 8;
export const NAME_MAX = 60;
/** A stop, station or wharf id of the Trip Planner (digits: 200060, 2000335, 10101100). */
export const STOP_ID = /^\d{3,10}$/;
/** A route as shown ("T1", "333", "F1", "M1", "L2", "610X", "CCN"). */
export const ROUTE = /^[A-Za-z0-9]{1,8}$/;
/** An API key: letters, digits, `.`, `_`, `-` (the hub's tokens), never echoed nor logged. */
export const KEY_PATTERN = /^[A-Za-z0-9._-]{16,2048}$/;

/** The product classes of the Trip Planner (`transportation.product.class`). */
export const PRODUCTS = Object.freeze({
  1: { en: 'Train', fr: 'Train' },
  2: { en: 'Metro', fr: 'Métro' },
  4: { en: 'Light rail', fr: 'Tramway' },
  5: { en: 'Bus', fr: 'Bus' },
  7: { en: 'Coach', fr: 'Car' },
  9: { en: 'Ferry', fr: 'Ferry' },
  11: { en: 'School bus', fr: 'Bus scolaire' },
});

/** The priorities of an alert, the most important last. */
export const PRIORITIES = Object.freeze(['veryLow', 'low', 'normal', 'high', 'veryHigh']);

/** Counters are bounded. */
export const COUNT_MAX = MAX_ITEMS;
/** The texts published on the device, in characters. */
export const SUMMARY_MAX = 600;
export const ALERT_TEXT_MAX = 600;
/** The texts handed to a scene (the core accepts 1000 characters). */
export const SCENE_TEXT_MAX = 900;

export const KIND = 'stop';
export const FEATURES = Object.freeze({
  NEXT: 'next',
  SECOND: 'second',
  DEPARTURES: 'departures',
  SUMMARY: 'summary',
  ALERTS: 'alerts',
  ALERT_TEXT: 'alert_text',
});

export const ACTIONS = Object.freeze({ TEST: 'test' });
export const SCENE_TRIGGER = 'new_alert';

/** The time zone of New South Wales: the quota day and the times shown. */
export const TIME_ZONE = 'Australia/Sydney';

export const STATE_FILE = '/data/nsw-departures-state.json';
