// -----------------------------------------------------------------------------
// The integration: reads the next departures at each watched stop (Trip
// Planner departure monitor of the Transport for NSW Open Data Hub) and the
// alerts in effect there (Trip Planner `add_info`), publishes what each one
// sees, fires the "new alert" scene trigger, and tells in the status exactly
// where each stands.
//
// Pace and courtesy toward the hub:
//   - one request at a time, 1 s at least between the starts of two (the
//     plan allows 5 a second);
//   - per round: one departure request per stop; the alerts every 5 minutes
//     at least, one request per stop; both with the key, both counted;
//   - the key has a daily budget (10,000 requests by default, the hub grants
//     60,000): the requests of the day are counted per Sydney date and the
//     count reaches /data before each request, so a restart keeps it; the
//     intervals are stretched when the planned reads would not fit 90 % of
//     the budget, and a spent budget stops the reads until the next day;
//   - the period is measured from the start of a round, never shorter than
//     the interval: neither a restart (the time of the last attempt is in
//     /data, written before the round), nor a reconnection, a saved but
//     unchanged configuration, Discovery or the button reads sooner;
//   - a 429 or "over rate limit" pauses the key (bounded, doubled, kept in
//     /data), "over quota limit" until the next Sydney day, a 5xx or an
//     unexpected status the departures; a key refused ("unauthenticated" on
//     the departures) is never sent again until it changes or the button's
//     retry succeeds (two salted 8-bit prints in /data, never the key); a
//     401 or 403 of the alerts is never a refusal.
//
// Never a value without proof: a departure is counted against the time of
// the answer that carries it; a failed or unreadable read publishes nothing
// (never 0), and the status says since when.
//
// Clocks: the decisions (gap, pause, period) use the monotonic clock, read
// once per decision; the wall clock serves /data (restart), the Sydney date
// of the daily quota and the times shown.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import {
  ALERTS_INTERVAL,
  ALERTS_RETRY_MAX,
  ALERTS_SHARE,
  ALERTS_SLACK,
  BUDGET_MAX,
  BUDGET_SHARE,
  CLOCK_SKEW,
  CONFIG_RETRY_FIRST,
  CONFIG_RETRY_MAX,
  DAY,
  FEATURES,
  FRESH_ALERT,
  MINUTE,
  MISSING_RETRY,
  PAUSE_429_FIRST,
  PAUSE_5XX_FIRST,
  PAUSE_MAX,
  PAUSE_MIN,
  QUOTA_PAUSE_MAX,
  QUOTA_PAUSE_MIN,
  QUOTA_RESET_MARGIN,
  REFRESH_MIN,
  REQUEST_GAP,
  SCENE_EVENTS_PER_READ,
  SCENE_TEXT_MAX,
  SCENE_TRIGGER,
  SECOND,
  SEEN_KEEP,
  SEEN_MAX,
} from './constants.js';
import { normalizeConfig, watchKey } from './config.js';
import { buildDevices, isWatchDevice, watchIds } from './devices.js';
import { M, configErrors, failure, formatTime, watchLabel } from './i18n.js';
import { createFileStore } from './store.js';
import { alertsUrl, departuresUrl, getJson, readAlerts, readDepartures } from './tfnsw.js';
import { nextSydneyMidnight, sydneyDay, sydneyFilterDate } from './time.js';
import {
  alertText,
  countWithin,
  departureText,
  sortAlerts,
  stopDepartures,
  summary,
} from './watch.js';

const SAVE_BOUND = 2 * SECOND;
/** An unreadable /data is read again this often. */
const RELOAD_DELAY = 10 * SECOND;
const GLADYS_BOUND = 10 * SECOND;
const STATUS_MAX = 1500;
const LANGS = ['en', 'fr'];
/** Paused apart: a failure of the alerts never holds the departures. */
const SERVICES = ['dep', 'alerts'];
/** A persisted pause longer than this is not believed (a quota pause lasts a day at most). */
const PAUSE_BELIEVED = DAY + 2 * PAUSE_MAX;
const PAUSE_KINDS = ['rate', 'server', 'http', 'api_error', 'quota'];
const WATCH_KEY = /^stop[1-4]$/;
const PRINT = /^[0-9a-f]{2}$/;

const isTime = (value) => Number.isFinite(value) && value > 0;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class NswApp {
  constructor({
    gladys,
    logger = console,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
    store = createFileStore(),
    fetchImpl = (...args) => fetch(...args),
    urls = {},
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.urls = urls;

    /** Bumped by every start and stop: an older round goes quiet. */
    this.gen = 0;
    /** Bumped by every connection and disconnection (config retry loop). */
    this.connGen = 0;
    this.config = null;
    this.interval = null;
    this.alertsInterval = ALERTS_INTERVAL;
    this.cycleTimer = null;
    this.reloadTimer = null;
    this.sleeps = new Set();
    this.pendingStart = undefined;
    this.starting = null;

    this.lastRequestMono = -Infinity;
    this.inflight = null;
    /** Per service: the monotonic end of its pause, or null. */
    this.pauseUntilMono = { dep: null, alerts: null };
    /** The monotonic time of the last request with the key (button spacing). */
    this.lastKeyedMono = null;
    /** The key the hub last accepted in this process. */
    this.accepted = null;
    /** The key refused in this process (memory only): another one is always tried. */
    this.refusedKey = null;
    /** Whether the button retries the refused key (it may go once). */
    this.probing = false;
    this.nextDueMono = null;
    this.lastStatus = null;
    this.lastFingerprints = null;
    this.lastKey = undefined;
    this.publishedNames = null;
    /** Whether a round (or the button's retry) runs. */
    this.inRound = false;

    /** Per watch: `{ fingerprint, name }`, what the Trip Planner told of it. */
    this.learnt = new Map();
    /** Per watch: `{ fingerprint, mono }`, an id the Trip Planner does not name (asked again later). */
    this.missing = new Map();
    /** Per watch: `{ dueMono, level }` of the next alerts read. */
    this.alertsDue = new Map();
    /** Per watch: `{ fingerprint, dep, alerts }`, what the status tells. */
    this.results = new Map();

    this.loaded = false;
    this.storeStatus = 'absent';
    this.persisted = this.emptyState();

    /** The start of the process, and the last round started in it. */
    this.startMono = this.monotonic();
    this.lastAttemptMono = null;
    /** Whether /data tells the last attempt (null: not known yet). */
    this.dataTells = null;
    /** A save to /data failed (the status says so); a slow one is only late. */
    this.saveFailed = false;
    /** Whether the last `persist()` failed, not only came late. */
    this.lastSaveFailed = false;
  }

  emptyState() {
    return {
      salt: randomBytes(16).toString('hex'),
      quota: null,
      refused: null,
      pause: {},
      confirmed: {},
      watches: {},
      // When the alerts of each watch are due (wall clock), with its fingerprint.
      alertsDue: {},
    };
  }

  // --- Lifecycle -------------------------------------------------------------

  /**
   * A connection to Gladys: read the configuration, then start. A failing
   * `getConfig()` is retried forever, spaced out (5 s doubled up to 5 min),
   * with the status saying so.
   */
  async connected() {
    const conn = ++this.connGen;
    // A new connection: Gladys gets the status again, even unchanged.
    this.lastStatus = null;
    let delay = CONFIG_RETRY_FIRST;
    for (;;) {
      let raw;
      try {
        raw = await this.bounded(() => this.gladys.getConfig());
      } catch (err) {
        if (conn !== this.connGen) return;
        this.logger.warn(
          `Configuration not read (${err?.name ?? 'Error'}); retry in ${delay / SECOND} s`,
        );
        await this.setStatus(
          false,
          M.configRetry({ seconds: Math.round(delay / SECOND) }),
          this.gen,
        );
        await this.sleep(delay);
        if (conn !== this.connGen) return;
        delay = Math.min(delay * 2, CONFIG_RETRY_MAX);
        continue;
      }
      if (conn !== this.connGen) return;
      await this.start(raw);
      return;
    }
  }

  async disconnected() {
    this.connGen += 1;
    await this.stop();
  }

  /**
   * Apply a configuration. Configurations saved in a row apply one after the
   * other, the last one winning.
   */
  start(raw) {
    this.pendingStart = { raw };
    if (!this.starting) {
      this.starting = (async () => {
        try {
          while (this.pendingStart) {
            const { raw: next } = this.pendingStart;
            this.pendingStart = undefined;
            await this.applyConfig(next);
          }
        } finally {
          this.starting = null;
        }
      })();
    }
    return this.starting;
  }

  async stop() {
    this.gen += 1;
    this.cancelTimers();
    await this.persist();
  }

  /** Waits for the start in progress and the request in flight (tests). */
  async idle() {
    while (this.starting || this.inflight) {
      await this.starting;
      await this.inflight;
    }
  }

  cancelTimers() {
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
    if (this.reloadTimer) this.timers.clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    for (const sleep of this.sleeps) {
      this.timers.clearTimeout(sleep.timer);
      sleep.resolve();
    }
    this.sleeps.clear();
  }

  /** A wait on the injected timers, released at once by a stop. */
  sleep(ms) {
    return new Promise((resolve) => {
      const entry = { resolve };
      entry.timer = this.timers.setTimeout(
        () => {
          this.sleeps.delete(entry);
          resolve();
        },
        Math.max(0, ms),
      );
      this.sleeps.add(entry);
    });
  }

  /**
   * The intervals of the departures and of the alerts, in ms: the ones
   * configured (5 min for the alerts), stretched when the planned requests
   * would not fit 90 % of the daily budget (80 % of it for the departures,
   * 20 % for the alerts).
   */
  plannedIntervals(config) {
    const watches = config.watches.length;
    const share = config.dailyBudget * BUDGET_SHARE;
    let dep = config.refreshSeconds;
    let alerts = ALERTS_INTERVAL / SECOND;
    if (watches > 0 && config.key) {
      dep = Math.max(dep, Math.ceil((86400 * watches) / (share * (1 - ALERTS_SHARE))));
      alerts = Math.max(alerts, Math.ceil((86400 * watches) / (share * ALERTS_SHARE)));
    }
    return { dep: dep * SECOND, alerts: alerts * SECOND };
  }

  async applyConfig(raw) {
    this.gen += 1;
    const gen = this.gen;
    this.cancelTimers();
    const config = normalizeConfig(raw);
    this.config = config;
    const intervals = this.plannedIntervals(config);
    this.interval = intervals.dep;
    this.alertsInterval = intervals.alerts;
    this.load();
    this.scheduleReload(gen);
    for (const error of config.errors) {
      this.logger.warn(`Configuration: field ${error.field} refused (${error.code})`);
    }
    // The key changed since the previous configuration: a refusal of the old
    // one never holds the new one (compared in memory, whatever the prints),
    // nor do the pauses of the old one.
    if (this.lastKey !== undefined && this.lastKey !== config.key) {
      this.persisted.refused = null;
      this.refusedKey = null;
      for (const service of SERVICES) {
        this.pauseUntilMono[service] = null;
        delete this.persisted.pause[service];
      }
    }
    this.lastKey = config.key;
    await this.publishDevices();
    if (gen !== this.gen) return;
    if (config.watches.length === 0) {
      const errors = configErrors(config.errors);
      await this.setStatus(
        false,
        { en: `${M.noWatch.en} ${errors.en}`.trim(), fr: `${M.noWatch.fr} ${errors.fr}`.trim() },
        gen,
      );
      return;
    }
    // Forget what the changed watches saw; keep what the others saw.
    const fingerprints = new Map(
      config.watches.map((watch) => [watchKey(watch), this.fingerprint(watch)]),
    );
    for (const map of [this.results, this.learnt, this.missing]) {
      for (const [key, entry] of [...map]) {
        if (entry.fingerprint !== fingerprints.get(key)) map.delete(key);
      }
    }
    if (this.dataTells === null) await this.checkData();
    if (gen !== this.gen) return;
    const changed =
      this.lastFingerprints !== null &&
      JSON.stringify([...fingerprints]) !== JSON.stringify([...this.lastFingerprints]);
    this.lastFingerprints = fingerprints;
    if (changed) {
      this.alertsDue.clear();
      this.persisted.alertsDue = {};
    }

    // When is the first round due? One clock read for the decision.
    const wall = this.now();
    const mono = this.monotonic();
    let wait = 0;
    const last = this.persisted.lastAttemptAt;
    if (!changed) {
      if (this.lastAttemptMono !== null) {
        // A round already ran in this process: its monotonic time decides.
        wait = Math.max(0, this.lastAttemptMono + this.interval - mono);
      } else if (!this.dataTells) {
        // /data cannot tell the last attempt: a restart never reads at once.
        wait = Math.max(0, this.startMono + REFRESH_MIN * SECOND - mono);
      } else if (isTime(last)) {
        wait = Math.max(0, last + this.interval - wall);
      }
    }
    for (const service of SERVICES) {
      const pause = this.persisted.pause[service];
      if (!pause || !isTime(pause.until) || pause.until <= wall) continue;
      if (pause.until - wall > PAUSE_BELIEVED) continue;
      const until = mono + (pause.until - wall);
      if (this.pauseUntilMono[service] === null || this.pauseUntilMono[service] < until) {
        this.pauseUntilMono[service] = until;
      }
    }
    this.nextDueMono = mono + wait;
    await this.updateStatus(gen);
    if (gen !== this.gen) return;
    this.scheduleCycle(Math.min(wait, this.interval), gen);
  }

  /**
   * Whether /data tells when the hub was last read: readable, with no date in
   * the future, and writable (checked by writing it back before any read).
   */
  async checkData() {
    const last = this.persisted.lastAttemptAt;
    if (this.storeStatus === 'unreadable') this.dataTells = false;
    else if (isTime(last) && last > this.now()) {
      this.logger.warn('The last attempt in /data is in the future: not believed');
      this.dataTells = false;
    } else {
      // Readable is not enough: a /data that cannot be written would keep an
      // old attempt time and let every restart read. A slow save does not
      // tell either (the safe side), but only a failure is said as one.
      this.dataTells = await this.persist();
      if (this.lastSaveFailed) this.saveFailed = true;
    }
  }

  scheduleCycle(delay, gen) {
    if (gen !== this.gen) return;
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = this.timers.setTimeout(
      () => {
        this.cycleTimer = null;
        this.runCycle(gen).catch((err) => {
          this.logger.error(`Read failed (${err?.name ?? 'Error'})`);
          // Never left without a next round: armed again at the interval.
          if (gen === this.gen && this.config) {
            this.nextDueMono = this.monotonic() + this.interval;
            this.scheduleCycle(this.interval, gen);
          }
        });
      },
      Math.max(0, delay),
    );
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    const { status, persisted } = this.readStore();
    this.storeStatus = status;
    if (status === 'unreadable') {
      this.logger.warn(
        'The state file of /data is unreadable: left untouched, running from memory',
      );
    }
    this.persisted = persisted;
  }

  /** One read of /data, checked field by field: `{ status, persisted }`. */
  readStore() {
    let result;
    try {
      result = this.store.load();
    } catch {
      result = { status: 'unreadable', data: {} };
    }
    const data = result.status === 'unreadable' ? {} : (result.data ?? {});
    const persisted = this.emptyState();
    const object = (value) =>
      value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    if (typeof data.salt === 'string' && /^[0-9a-f]{32}$/.test(data.salt))
      persisted.salt = data.salt;
    if (isTime(data.lastAttemptAt)) persisted.lastAttemptAt = data.lastAttemptAt;
    const today = sydneyDay(this.now());
    const tomorrow = sydneyDay(this.now() + DAY);
    const q = object(data.quota);
    if (
      typeof q.day === 'string' &&
      DAY_PATTERN.test(q.day) &&
      // A day after tomorrow is not believed (a wrong clock wrote it).
      q.day <= tomorrow &&
      Number.isInteger(q.count) &&
      q.count >= 0 &&
      q.count <= 2 * BUDGET_MAX
    ) {
      persisted.quota = q.day < today ? { day: today, count: 0 } : { day: q.day, count: q.count };
    }
    const r = object(data.refused);
    if (typeof r.a === 'string' && PRINT.test(r.a) && typeof r.b === 'string' && PRINT.test(r.b)) {
      persisted.refused = { a: r.a, b: r.b };
    }
    for (const service of SERVICES) {
      const p = object(data.pause)[service];
      if (!p || typeof p !== 'object') continue;
      const level = (n) => (Number.isInteger(n) && n >= 0 && n <= 30 ? n : 0);
      persisted.pause[service] = {
        until: isTime(p.until) ? p.until : null,
        kind: PAUSE_KINDS.includes(p.kind) ? p.kind : 'rate',
        status: Number.isInteger(p.status) && p.status >= 100 && p.status <= 599 ? p.status : null,
        level429: level(p.level429),
        level5xx: level(p.level5xx),
      };
    }
    for (const [key, print] of Object.entries(object(data.confirmed))) {
      if (WATCH_KEY.test(key) && typeof print === 'string' && /^[0-9a-f]{32}$/.test(print)) {
        persisted.confirmed[key] = print;
      }
    }
    for (const [key, due] of Object.entries(object(data.alertsDue))) {
      if (
        WATCH_KEY.test(key) &&
        due &&
        typeof due.fingerprint === 'string' &&
        /^[0-9a-f]{32}$/.test(due.fingerprint) &&
        isTime(due.dueAt) &&
        Number.isInteger(due.level) &&
        due.level >= 0 &&
        due.level <= 10
      ) {
        persisted.alertsDue[key] = {
          fingerprint: due.fingerprint,
          dueAt: due.dueAt,
          level: due.level,
        };
      }
    }
    for (const [key, watch] of Object.entries(object(data.watches))) {
      if (!WATCH_KEY.test(key) || !watch || typeof watch.fingerprint !== 'string') {
        continue;
      }
      const seen = {};
      for (const [id, at] of Object.entries(object(watch.seen)).slice(0, SEEN_MAX)) {
        if (/^[A-Za-z0-9:._-]{1,64}$/.test(id) && isTime(at)) seen[id] = at;
      }
      persisted.watches[key] = { fingerprint: watch.fingerprint, seen };
    }
    return { status: result.status, persisted };
  }

  /**
   * An unreadable /data is read again every 10 s, one read at a time, on its
   * own timer (never on the path of a read or of the button). Once readable,
   * its state and the memory's are merged on the safe side.
   */
  scheduleReload(gen) {
    if (this.storeStatus !== 'unreadable' || this.reloadTimer || gen !== this.gen) return;
    this.reloadTimer = this.timers.setTimeout(() => {
      this.reloadTimer = null;
      if (gen !== this.gen) return;
      const { status, persisted } = this.readStore();
      if (status === 'unreadable') {
        this.scheduleReload(gen);
        return;
      }
      this.adopt(persisted);
      this.storeStatus = status;
      this.logger.info('The state file of /data is readable again: merged');
      this.persist()
        .then(() => this.updateStatus(gen))
        .catch(() => {});
    }, RELOAD_DELAY);
  }

  /**
   * Takes the state read from /data (and its salt), keeping what memory
   * learnt meanwhile: the counts of the day added, the later pause, a refusal
   * seen in memory, a refusal of the file lifted by a success in memory.
   */
  adopt(file) {
    const mem = this.persisted;
    const config = this.config;
    const today = sydneyDay(this.now());
    const memFingerprints = new Map(
      (config?.watches ?? []).map((w) => [watchKey(w), this.fingerprint(w)]),
    );
    this.persisted = file;
    // The requests counted in memory were never written to this file (it
    // was unreadable): both counts add up, the safe side.
    const count = (q) => (q && q.day === today ? q.count : 0);
    file.quota = {
      day: today,
      count: Math.min(count(mem.quota) + count(file.quota), 2 * BUDGET_MAX),
    };
    const key = config?.key ?? null;
    if (key && this.refusedKey === key) {
      // Refused in this process: the prints follow the salt of the file.
      file.refused = this.keyPrints(key);
    } else if (key && this.accepted === key) {
      // The hub accepted the current key in this process: the refusal is old.
      file.refused = null;
    }
    for (const service of SERVICES) {
      const m = mem.pause[service];
      const f = file.pause[service];
      if (m && isTime(m.until) && (!f || !isTime(f.until) || f.until < m.until))
        file.pause[service] = m;
    }
    if (isTime(mem.lastAttemptAt) && !(file.lastAttemptAt >= mem.lastAttemptAt)) {
      file.lastAttemptAt = mem.lastAttemptAt;
    }
    // The maps of memory follow the salt of the file.
    for (const watch of config?.watches ?? []) {
      const wkey = watchKey(watch);
      const next = this.fingerprint(watch);
      for (const map of [this.results, this.learnt, this.missing]) {
        const entry = map.get(wkey);
        if (entry && entry.fingerprint === memFingerprints.get(wkey)) entry.fingerprint = next;
      }
      if (mem.confirmed[wkey] === memFingerprints.get(wkey)) file.confirmed[wkey] = next;
      // What memory knows of the alerts is newer than the file.
      const due = mem.alertsDue?.[wkey];
      if (due && due.fingerprint === memFingerprints.get(wkey)) {
        file.alertsDue[wkey] = { ...due, fingerprint: next };
      }
      this.lastFingerprints?.set(wkey, next);
    }
  }

  /** A salted fingerprint of a watch: never its id in clear in /data. */
  fingerprint(watch) {
    return createHash('sha256')
      .update(JSON.stringify([this.persisted.salt, watch.kind, watch.id]))
      .digest('hex')
      .slice(0, 32);
  }

  /**
   * Two salted 8-bit prints of a refused key, of different labels: enough to
   * tell "another key" after a restart (1 in 65,536 shares both), far too
   * short to find the key back. Never a print of an accepted key.
   */
  keyPrints(key) {
    if (!key) return null;
    const print = (label) =>
      createHash('sha256')
        .update(`${this.persisted.salt}\u0000${label}\u0000${key}`)
        .digest('hex')
        .slice(0, 2);
    return { a: print('refused-a'), b: print('refused-b') };
  }

  /**
   * A call to Gladys, never waited for more than 10 s: a Gladys that does
   * not answer never holds a round. Rejects when late, as a failed call.
   */
  async bounded(fn) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = this.timers.setTimeout(
        () => reject(new Error('Gladys did not answer')),
        GLADYS_BOUND,
      );
    });
    try {
      return await Promise.race([Promise.resolve().then(fn), late]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /**
   * Saves /data without ever waiting more than SAVE_BOUND for it: true once
   * written. `lastSaveFailed` tells a failure from a save that is only late
   * (or not attempted: /data unreadable, left untouched); a late save that
   * fails afterwards is a failure, said when it does.
   */
  async persist() {
    this.lastSaveFailed = false;
    if (!this.loaded || this.storeStatus === 'unreadable') return false;
    let timer;
    const bound = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('late'), SAVE_BOUND);
    });
    const failed = (err) =>
      this.logger.warn(`Saving /data failed (${err?.code ?? err?.name ?? 'Error'})`);
    try {
      const saving = Promise.resolve(this.store.save(this.persisted));
      const outcome = await Promise.race([saving.then(() => 'saved'), bound]);
      if (outcome === 'saved') return true;
      this.logger.warn('Saving /data is slow: going on without waiting');
      saving.catch((err) => {
        failed(err);
        this.saveFailed = true;
      });
      return false;
    } catch (err) {
      failed(err);
      this.lastSaveFailed = true;
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  // --- Discovery, button -----------------------------------------------------

  /** The Trip Planner names of the watches learnt so far. */
  names() {
    const names = new Map();
    for (const [key, info] of this.learnt) if (info.name) names.set(key, info.name);
    return names;
  }

  async publishDevices() {
    const config = this.config ?? normalizeConfig(this.gladys.config);
    try {
      const names = this.names();
      this.publishedNames = JSON.stringify([...names]);
      await this.bounded(() =>
        this.gladys.publishDiscoveredDevices(buildDevices(this.gladys, config, names)),
      );
    } catch (err) {
      this.logger.warn(`Discovery not published (${err?.name ?? 'Error'})`);
    }
  }

  /** Discovery: the watches of the configuration, never a read. */
  scan() {
    return this.publishDevices();
  }

  /**
   * The button: what the last read of each watch gave. When the hub refused
   * the key, it sends one departure request with it (counted in the budget,
   * 30 s at least after the previous request with the key): a success lifts
   * the refusal. It never reads otherwise.
   */
  async testConnection() {
    const config = this.config;
    if (!config) return M.starting;
    if (!config.key || !this.isRefused() || config.watches.length === 0) {
      return this.composeStatus().message;
    }
    if (this.inRound) return M.busy;
    const gen = this.gen;
    const last = this.lastKeyedMono;
    if (last === null || this.monotonic() - last >= REFRESH_MIN * SECOND) {
      this.inRound = true;
      this.probing = true;
      try {
        await this.readStop(gen, config.watches[0]);
      } finally {
        this.probing = false;
        this.inRound = false;
      }
      await this.persist();
      await this.updateStatus(gen);
    }
    return this.composeStatus().message;
  }

  // --- The read round --------------------------------------------------------

  async runCycle(gen) {
    if (gen !== this.gen) return;
    const mono0 = this.monotonic();
    const left = (this.nextDueMono ?? mono0) - mono0;
    if (left > 0) {
      this.scheduleCycle(Math.min(left + 5, this.interval), gen);
      await this.updateStatus(gen);
      return;
    }
    // A round (or the button) still running: this one comes right after it.
    if (this.inRound) {
      this.scheduleCycle(SECOND, gen);
      return;
    }
    this.inRound = true;
    try {
      await this.round(gen);
    } finally {
      this.inRound = false;
    }
  }

  /** One round: the departures of each stop, then the alerts when due. */
  async round(gen) {
    const start = this.monotonic();
    this.lastAttemptMono = start;
    this.nextDueMono = start + this.interval;
    // The time of the attempt is in /data before the first request.
    this.persisted.lastAttemptAt = this.now();
    // The next round is armed first: neither a slow /data nor a Gladys that
    // does not answer a publication holds it back.
    this.scheduleCycle(this.interval, gen);
    // Only a failure is said: neither a slow save (late, not lost) nor an
    // unreadable /data (left untouched, said on its own).
    await this.persist();
    this.saveFailed = this.lastSaveFailed;
    if (gen !== this.gen) return;
    for (const watch of this.config.watches) {
      if (gen !== this.gen) return;
      await this.readStop(gen, watch);
    }
    if (gen !== this.gen) return;
    await this.readAllAlerts(gen, start);
    if (gen !== this.gen) return;
    await this.persist();
    if (this.lastSaveFailed) this.saveFailed = true;
    if (gen !== this.gen) return;
    if (this.publishedNames !== JSON.stringify([...this.names()])) {
      await this.publishDevices();
      if (gen !== this.gen) return;
    }
    await this.updateStatus(gen);
  }

  /** The pause left for a service, in ms (0 when none). */
  pausedFor(service, mono = this.monotonic()) {
    const until = this.pauseUntilMono[service];
    return until === null ? 0 : Math.max(0, until - mono);
  }

  /**
   * Whether the current key is the one refused: compared with the key itself
   * when the refusal happened in this process, else with the two prints of
   * /data (a restart).
   */
  isRefused() {
    const key = this.config?.key;
    if (!key || !this.persisted.refused) return false;
    if (this.refusedKey !== null) return this.refusedKey === key;
    const prints = this.keyPrints(key);
    return prints.a === this.persisted.refused.a && prints.b === this.persisted.refused.b;
  }

  /** Why a service cannot be asked now (before the budget), or null. */
  keyGuard(service) {
    if (!this.config.key) return 'no_key';
    if (this.isRefused() && !this.probing) return 'key_refused';
    if (this.pausedFor(service) > 0) return 'paused';
    return null;
  }

  /** Today's count of the key, reset on a new Sydney day. */
  quotaToday(wall = this.now()) {
    const day = sydneyDay(wall);
    let q = this.persisted.quota;
    // A date before today starts a new day; a later one (the clock went back)
    // keeps counting on it, the safe side.
    if (!q || q.day < day) {
      q = { day, count: 0 };
      this.persisted.quota = q;
    }
    return q;
  }

  /**
   * A request with the key: refused when the budget of the day is spent;
   * else counted, and the count saved to /data, before it leaves.
   */
  async keyedCall(service, url, gen) {
    const q = this.quotaToday();
    if (q.count >= this.config.dailyBudget) return { ok: false, kind: 'budget' };
    q.count += 1;
    // Not written (the status says so): a restart may count the day from less.
    // A slow save (more than 2 s) is only late: not a failure.
    await this.persist();
    if (this.lastSaveFailed) this.saveFailed = true;
    if (gen !== this.gen) return null;
    this.lastKeyedMono = this.monotonic();
    return this.call(url, gen, service);
  }

  /**
   * One request, when its turn comes: after the one in flight, 1 s after the
   * start of the previous one. `null` when stopped meanwhile. The limits of
   * the key ("over rate limit", "over quota limit", 429) pause every service;
   * a 5xx pauses the one that got it, and so does another unexpected status
   * of the departures (the alerts space themselves out instead), even when
   * the configuration changed while the request was out.
   */
  async call(url, gen, service) {
    for (;;) {
      if (gen !== this.gen) return null;
      if (this.inflight) {
        await this.inflight;
        continue;
      }
      const wait = this.lastRequestMono + REQUEST_GAP - this.monotonic();
      if (wait > 0) {
        await this.sleep(wait);
        continue;
      }
      break;
    }
    // A pause started meanwhile (a late answer of an older round) holds this one.
    if (this.pausedFor(service) > 0) return { ok: false, kind: 'paused' };
    this.lastRequestMono = this.monotonic();
    const key = this.config.key;
    const job = getJson(url, key, { fetchImpl: this.fetchImpl, timers: this.timers });
    this.inflight = job.then(
      () => {},
      () => {},
    );
    let result;
    try {
      result = await job;
    } finally {
      this.inflight = null;
    }
    let paused = false;
    if (!result.ok && ['rate', 'quota'].includes(result.kind)) {
      for (const s of SERVICES) this.startPause(s, result);
      paused = true;
      this.logger.warn(`Transport for NSW says the key is over its limits (${result.kind})`);
    } else if (
      !result.ok &&
      (result.kind === 'server' || (service === 'dep' && result.kind === 'http'))
    ) {
      this.startPause(service, result);
      paused = true;
    }
    if (paused && gen !== this.gen) await this.persist();
    return result;
  }

  /** Whether the `Date` of an answer is believable: `{ at }` or `{ kind }`. */
  freshness(answer) {
    const at = answer.serverDate;
    if (at === null || at === undefined) return { kind: 'no_date' };
    const skew = at - this.now();
    if (Math.abs(skew) > CLOCK_SKEW) {
      this.logger.warn('The Date of the answer differs from the local clock: not used');
      return { kind: 'clock', detail: Math.round(skew / MINUTE) };
    }
    return { at };
  }

  /** The hub answered with the key: the pause of that service and the refusal end. */
  answered(service) {
    this.accepted = this.config.key;
    this.pauseUntilMono[service] = null;
    delete this.persisted.pause[service];
    if (this.persisted.refused) {
      this.persisted.refused = null;
      this.refusedKey = null;
      this.logger.info('The API key was accepted again');
    }
  }

  /** The departures answered "unauthenticated": the key is refused. */
  refuse() {
    this.refusedKey = this.config.key;
    this.persisted.refused = this.keyPrints(this.config.key);
    this.logger.warn('Transport for NSW refused the API key: not sent again until it changes');
  }

  /** Whether the watch's id was found unknown less than 30 min ago. */
  isMissing(watch, mono) {
    const entry = this.missing.get(watchKey(watch));
    return !!entry && mono - entry.mono < MISSING_RETRY - ALERTS_SLACK;
  }

  setMissing(watch) {
    this.missing.set(watchKey(watch), {
      fingerprint: this.fingerprint(watch),
      mono: this.monotonic(),
    });
    this.logger.warn(`Watch ${watchKey(watch)}: the Trip Planner does not name its id`);
  }

  learn(watch, name) {
    const key = watchKey(watch);
    const fingerprint = this.fingerprint(watch);
    const before = this.learnt.get(key);
    const entry =
      before && before.fingerprint === fingerprint ? before : { fingerprint, name: null };
    if (name) entry.name = name;
    this.learnt.set(key, entry);
  }

  confirm(watch) {
    this.persisted.confirmed[watchKey(watch)] = this.fingerprint(watch);
  }

  isConfirmed(watch) {
    return this.persisted.confirmed[watchKey(watch)] === this.fingerprint(watch);
  }

  /** The departures of one watch: one request. */
  async readStop(gen, watch) {
    const guard = this.keyGuard('dep');
    if (guard) {
      this.recordFailure(watch, 'dep', { kind: guard });
      return;
    }
    if (this.isMissing(watch, this.monotonic())) {
      this.recordFailure(watch, 'dep', { kind: 'stop_missing' });
      return;
    }
    const url = departuresUrl(watch.id, this.urls.departures);
    const answer = await this.keyedCall('dep', url, gen);
    if (answer === null || gen !== this.gen) return;
    if (!answer.ok) {
      this.logger.warn(`Watch ${watchKey(watch)}: departures not read (${answer.kind})`);
      if (answer.kind === 'unauthenticated') {
        this.refuse();
        this.recordFailure(watch, 'dep', { kind: 'key_refused' });
      } else {
        this.recordFailure(watch, 'dep', answer);
      }
      return;
    }
    const fresh = this.freshness(answer);
    if (fresh.kind) {
      this.recordFailure(watch, 'dep', fresh);
      return;
    }
    const read = readDepartures(answer.json);
    if (!read.ok) {
      this.logger.warn(`Watch ${watchKey(watch)}: departures not published (${read.kind})`);
      if (read.kind === 'api_error') this.startPause('dep', { kind: 'api_error' });
      this.recordFailure(watch, 'dep', read);
      return;
    }
    if (read.skipped > 0) {
      this.logger.warn(
        `Watch ${watchKey(watch)}: ${read.skipped} departure(s) left out (unreadable)`,
      );
    }
    this.answered('dep');
    const result = stopDepartures(watch, read, fresh.at);
    if (result.known) {
      this.confirm(watch);
      this.learn(watch, result.name);
    } else if (read.locations.length > 0) {
      // The Trip Planner matched other stops, never this id: a mistyped id.
      this.setMissing(watch);
      this.recordFailure(watch, 'dep', { kind: 'stop_missing' });
      return;
    } else if (read.events.length > 0 || !this.isConfirmed(watch)) {
      // Nothing names the stop: an empty board proves nothing of a new id,
      // and departures that do not name it are not its own.
      this.recordFailure(watch, 'dep', { kind: 'stop_unchecked' });
      return;
    }
    await this.onDepartures(watch, result.departures, fresh.at, gen);
  }

  async onDepartures(watch, departures, at, gen) {
    const count = countWithin(departures);
    const language = this.config.language;
    this.setResult(watch, 'dep', {
      ok: true,
      readAt: at,
      readMono: this.monotonic(),
      count,
      next: departures[0] ?? null,
    });
    const ids = watchIds(this.gladys, watch);
    if (!this.isCreated(ids) || gen !== this.gen) return;
    // Every value at every read: a departure gone is replaced by its text
    // "no departure", never left behind.
    const states = [
      {
        device_feature_external_id: ids.feature(FEATURES.NEXT),
        text: departureText(departures[0], at, language, 'next'),
      },
      {
        device_feature_external_id: ids.feature(FEATURES.SECOND),
        text: departureText(departures[1], at, language, 'second'),
      },
      { device_feature_external_id: ids.feature(FEATURES.DEPARTURES), state: count },
      {
        device_feature_external_id: ids.feature(FEATURES.SUMMARY),
        text: summary(departures, at, language),
      },
    ];
    try {
      await this.bounded(() => this.gladys.publishStates(states));
    } catch (err) {
      this.logger.warn(
        `Watch ${watchKey(watch)}: departures not published (${err?.name ?? 'Error'})`,
      );
    }
  }

  isCreated(ids) {
    return !!this.gladys.devices?.some((device) => device.external_id === ids.device);
  }

  /**
   * The alerts of each watch that is due (every 5 min, longer when the budget
   * asks it; a round within 5 s of it counts), one request each, with the
   * key; secondary: spaced out on failure, never a refusal of the key. A
   * watch skipped (pause, refused key) stays due.
   */
  async readAllAlerts(gen, start) {
    // One alerts request a round at most (the other watches stay due for the
    // next ones): slow alerts never hold the next departures for long.
    let asked = false;
    for (const watch of this.config.watches) {
      if (gen !== this.gen || asked) return;
      const key = watchKey(watch);
      const due = this.dueOfAlerts(watch, start);
      if (due && start < due.dueMono - ALERTS_SLACK) continue;
      const guard = this.keyGuard('alerts');
      if (guard) {
        this.recordFailure(watch, 'alerts', { kind: guard });
        continue;
      }
      const url = alertsUrl(watch.id, sydneyFilterDate(this.now()), this.urls.alerts);
      asked = true;
      const answer = await this.keyedCall('alerts', url, gen);
      if (answer === null || gen !== this.gen) return;
      if (!answer.ok) {
        if (!['paused', 'budget'].includes(answer.kind)) this.alertsFailed(watch, start);
        this.logger.warn(`Watch ${key}: alerts not read (${answer.kind})`);
        this.recordFailure(watch, 'alerts', answer);
        continue;
      }
      const fresh = this.freshness(answer);
      const read = fresh.kind ? null : readAlerts(answer.json);
      const kind = fresh.kind ?? (read.ok ? null : read.kind);
      if (kind) {
        this.alertsFailed(watch, start);
        this.logger.warn(`Watch ${key}: alerts not published (${kind})`);
        this.recordFailure(watch, 'alerts', { kind, detail: fresh.detail });
        continue;
      }
      this.answered('alerts');
      this.setAlertsDue(watch, start, this.alertsInterval, 0);
      await this.onAlerts(watch, read.alerts, fresh.at, gen);
    }
  }

  /** A failed alerts read: the next one an interval later, then doubled, bounded to 1 h. */
  alertsFailed(watch, start) {
    const level = Math.min((this.alertsDue.get(watchKey(watch))?.level ?? 0) + 1, 10);
    const delay = Math.max(
      this.alertsInterval,
      Math.min(this.alertsInterval * 2 ** (level - 1), ALERTS_RETRY_MAX),
    );
    this.setAlertsDue(watch, start, delay, level);
  }

  /** The next alerts read of a watch: in memory, and in /data (wall clock). */
  setAlertsDue(watch, start, delay, level) {
    const key = watchKey(watch);
    this.alertsDue.set(key, { dueMono: start + delay, level });
    this.persisted.alertsDue[key] = {
      fingerprint: this.fingerprint(watch),
      dueAt: this.now() + (start + delay - this.monotonic()),
      level,
    };
  }

  /**
   * When the alerts of a watch are due: from memory, else from /data (the
   * same watch only; never later than the longest retry, a wrong clock
   * having written it).
   */
  dueOfAlerts(watch, mono) {
    const key = watchKey(watch);
    const known = this.alertsDue.get(key);
    if (known) return known;
    const saved = this.persisted.alertsDue[key];
    if (!saved || saved.fingerprint !== this.fingerprint(watch)) return null;
    const ahead = Math.min(Math.max(0, saved.dueAt - this.now()), ALERTS_RETRY_MAX);
    const due = { dueMono: mono + ahead, level: saved.level };
    this.alertsDue.set(key, due);
    return due;
  }

  async onAlerts(watch, alerts, at, gen) {
    this.setResult(watch, 'alerts', {
      ok: true,
      readAt: at,
      readMono: this.monotonic(),
      count: alerts.length,
    });
    const ids = watchIds(this.gladys, watch);
    if (this.isCreated(ids)) {
      try {
        await this.bounded(() =>
          this.gladys.publishStates([
            { device_feature_external_id: ids.feature(FEATURES.ALERTS), state: alerts.length },
            {
              device_feature_external_id: ids.feature(FEATURES.ALERT_TEXT),
              text: alertText(alerts, this.config.language),
            },
          ]),
        );
      } catch (err) {
        this.logger.warn(
          `Watch ${watchKey(watch)}: alerts not published (${err?.name ?? 'Error'})`,
        );
      }
    }
    if (gen !== this.gen) return;
    await this.announceNew(watch, alerts, at, gen);
  }

  /**
   * The scene trigger: an alert seen for the first time at this watch whose
   * start is known and within the 24 h before the read. The first read of a
   * watch (or of a changed one, or after an unreadable /data) only learns
   * what is there.
   */
  async announceNew(watch, alerts, at, gen) {
    const key = watchKey(watch);
    const fingerprint = this.fingerprint(watch);
    const wall = this.now();
    const previous = this.persisted.watches[key];
    const baseline = !previous || previous.fingerprint !== fingerprint;
    const seen = baseline ? {} : previous.seen;
    const fresh = [];
    if (!baseline) {
      for (const alert of sortAlerts(alerts)) {
        if (seen[alert.id] !== undefined) continue;
        if (alert.start === null || alert.start > at + 5 * MINUTE) continue;
        if (at - alert.start <= FRESH_ALERT) fresh.push(alert);
      }
    }
    for (const alert of alerts) seen[alert.id] = wall;
    // Bounded: entries not seen for 7 days go, then the oldest past SEEN_MAX.
    const kept = Object.entries(seen)
      .filter(([, when]) => wall - when <= SEEN_KEEP)
      .sort((a, b) => b[1] - a[1])
      .slice(0, SEEN_MAX);
    this.persisted.watches[key] = { fingerprint, seen: Object.fromEntries(kept) };
    // The ids reach /data before the events leave: a process killed while
    // sending never announces them a second time.
    if (fresh.length > 0) await this.persist();
    const device = watchIds(this.gladys, watch).device;
    for (const alert of fresh.slice(0, SCENE_EVENTS_PER_READ)) {
      if (gen !== this.gen) return;
      try {
        await this.bounded(() =>
          this.gladys.publishSceneEvent(SCENE_TRIGGER, sceneData(device, alert)),
        );
      } catch (err) {
        this.logger.warn(`Watch ${key}: scene event not sent (${err?.name ?? 'Error'})`);
      }
    }
  }

  setResult(watch, part, value) {
    const key = watchKey(watch);
    const fingerprint = this.fingerprint(watch);
    const before = this.results.get(key);
    const entry =
      before && before.fingerprint === fingerprint
        ? before
        : { fingerprint, dep: null, alerts: null };
    entry[part] = value;
    this.results.set(key, entry);
  }

  recordFailure(watch, part, result) {
    const before = this.results.get(watchKey(watch));
    const kept = before && before.fingerprint === this.fingerprint(watch) ? before[part] : null;
    this.setResult(watch, part, {
      ok: false,
      failure: { kind: result.kind, status: result.status, detail: result.detail },
      // The last success, for the status: data from then.
      lastOkAt: kept?.ok ? kept.readAt : (kept?.lastOkAt ?? null),
      lastOkMono: kept?.ok ? kept.readMono : (kept?.lastOkMono ?? null),
    });
  }

  startPause(service, result) {
    const pause = this.persisted.pause[service] ?? {
      until: null,
      kind: null,
      status: null,
      level429: 0,
      level5xx: 0,
    };
    const wall = this.now();
    let duration;
    if (result.kind === 'quota') {
      // The day of the key is taken to end at the next Sydney midnight (an
      // hour at least), but that hour is an assumption: a few hours at most,
      // then the hub is asked again.
      duration = Math.min(
        QUOTA_PAUSE_MAX,
        Math.max(nextSydneyMidnight(wall) + QUOTA_RESET_MARGIN - wall, QUOTA_PAUSE_MIN),
      );
    } else {
      if (result.kind === 'rate') {
        pause.level429 = Math.min(pause.level429 + 1, 30);
        duration = PAUSE_429_FIRST * 2 ** (pause.level429 - 1);
      } else {
        pause.level5xx = Math.min(pause.level5xx + 1, 30);
        duration = PAUSE_5XX_FIRST * 2 ** (pause.level5xx - 1);
      }
      if (Number.isFinite(result.retryAfter) && result.retryAfter > duration) {
        duration = result.retryAfter;
      }
      duration = Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, duration));
    }
    pause.kind = result.kind;
    pause.status = Number.isInteger(result.status) ? result.status : null;
    const mono = this.monotonic();
    // A shorter pause never replaces a longer one.
    this.pauseUntilMono[service] = Math.max(this.pauseUntilMono[service] ?? 0, mono + duration);
    pause.until = wall + (this.pauseUntilMono[service] - mono);
    this.persisted.pause[service] = pause;
  }

  // --- Status ----------------------------------------------------------------

  /** Departures older than this are said stale: 3 intervals, 5 minutes at least. */
  staleAfter() {
    return Math.max(3 * this.interval, 5 * MINUTE);
  }

  composeStatus() {
    const config = this.config;
    if (!config) return { connected: false, message: M.starting };
    const lines = { en: [], fr: [] };
    const push = (en, fr) => {
      lines.en.push(en);
      lines.fr.push(fr);
    };
    const mono = this.monotonic();
    const wall = this.now();
    const toWall = (m) => wall + (m - mono);
    const staleAfter = this.staleAfter();
    const alertsStale = Math.max(ALERTS_RETRY_MAX, this.alertsInterval) + 10 * MINUTE;
    let anyOk = false;
    for (const service of SERVICES) {
      const paused = this.pausedFor(service, mono);
      if (paused <= 0) continue;
      const kind = this.persisted.pause[service]?.kind ?? 'rate';
      const status = this.persisted.pause[service]?.status ?? null;
      const who =
        service === 'alerts'
          ? { en: 'Alerts', fr: 'Alertes' }
          : { en: 'Departures', fr: 'Départs' };
      push(
        `${who.en}: ${failure(kind, status, 'en')}; paused until ${formatTime(wall + paused, 'en')}.`,
        `${who.fr} : ${failure(kind, status, 'fr')} ; en pause jusqu'à ${formatTime(wall + paused, 'fr')}.`,
      );
    }
    if (config.watches.length > 0) {
      if (!config.key) {
        push(`${failure('no_key', null, 'en')}.`, `${failure('no_key', null, 'fr')}.`);
      } else {
        if (this.isRefused()) {
          push(`${failure('key_refused', null, 'en')}.`, `${failure('key_refused', null, 'fr')}.`);
        }
        const q = this.persisted.quota;
        const used = q && q.day === sydneyDay(wall) ? q.count : 0;
        push(
          `API key: ${used} of ${config.dailyBudget} requests today (Sydney date).`,
          `Clé d'API : ${used} requêtes sur ${config.dailyBudget} aujourd'hui (date de Sydney).`,
        );
      }
    }
    const why = (f) => {
      const text = { en: failure(f.kind, f.status, 'en'), fr: failure(f.kind, f.status, 'fr') };
      if (f.kind === 'clock' && Number.isFinite(f.detail)) {
        text.en += ` (${f.detail > 0 ? '+' : ''}${f.detail} min)`;
        text.fr += ` (${f.detail > 0 ? '+' : ''}${f.detail} min)`;
      }
      return text;
    };
    const since = (r, limit) =>
      r.lastOkAt !== null
        ? {
            en: `; last data ${formatTime(r.lastOkAt, 'en')}${mono - r.lastOkMono > limit ? ', stale' : ''}, nothing published since`,
            fr: ` ; dernières données ${formatTime(r.lastOkAt, 'fr')}${mono - r.lastOkMono > limit ? ', périmées' : ''}, rien publié depuis`,
          }
        : { en: '; no data yet', fr: ' ; pas encore de données' };
    const names = this.names();
    for (const watch of config.watches) {
      const key = watchKey(watch);
      const name = {
        en: watchLabel(watch, 'en', names.get(key)),
        fr: watchLabel(watch, 'fr', names.get(key)),
      };
      const result = this.results.get(key);
      const dep = result?.dep ?? null;
      const alerts = result?.alerts ?? null;
      let depText;
      if (!dep) depText = { en: 'departures not read yet', fr: 'départs pas encore lus' };
      else if (dep.ok) {
        const stale = mono - dep.readMono > staleAfter;
        if (!stale) anyOk = true;
        const next = dep.next
          ? {
              en: `next in ${dep.next.minutes} min (${dep.next.label})`,
              fr: `prochain dans ${dep.next.minutes} min (${dep.next.label})`,
            }
          : { en: 'no predicted departure', fr: 'aucun départ prévu' };
        depText = {
          en: `${next.en}, ${dep.count} departure(s) within 30 min, read ${formatTime(dep.readAt, 'en')}${stale ? ' (stale)' : ''}`,
          fr: `${next.fr}, ${dep.count} départ(s) dans les 30 min, lu ${formatTime(dep.readAt, 'fr')}${stale ? ' (périmé)' : ''}`,
        };
      } else {
        const w = why(dep.failure);
        const s = since(dep, staleAfter);
        depText = { en: `departures: ${w.en}${s.en}`, fr: `départs : ${w.fr}${s.fr}` };
      }
      let alertsText;
      if (!alerts) alertsText = { en: 'alerts not read yet', fr: 'alertes pas encore lues' };
      else if (alerts.ok) {
        const stale = mono - alerts.readMono > alertsStale;
        alertsText = {
          en: `${alerts.count} alert(s), read ${formatTime(alerts.readAt, 'en')}${stale ? ' (stale)' : ''}`,
          fr: `${alerts.count} alerte(s), lu ${formatTime(alerts.readAt, 'fr')}${stale ? ' (périmé)' : ''}`,
        };
      } else {
        const w = why(alerts.failure);
        const s = since(alerts, alertsStale);
        alertsText = { en: `alerts: ${w.en}${s.en}`, fr: `alertes : ${w.fr}${s.fr}` };
      }
      push(
        `${name.en}: ${depText.en}; ${alertsText.en}.`,
        `${name.fr} : ${depText.fr} ; ${alertsText.fr}.`,
      );
    }
    // Devices of ids no longer watched: never updated again.
    const current = new Set(config.watches.map((w) => watchIds(this.gladys, w).device));
    const old = (this.gladys.devices ?? []).filter(
      (d) => isWatchDevice(this.gladys, d?.external_id) && !current.has(d.external_id),
    );
    if (old.length > 0) {
      const list = old.map((d) => d.name).join(', ');
      push(
        `Not updated any more (no longer in the configuration), delete in Gladys: ${list}.`,
        `Plus mis à jour (retiré de la configuration), à supprimer dans Gladys : ${list}.`,
      );
    }
    if (this.interval > config.refreshSeconds * SECOND || this.alertsInterval > ALERTS_INTERVAL) {
      const seconds = Math.round(this.interval / SECOND);
      const minutes = Math.round(this.alertsInterval / MINUTE);
      push(
        `Departures read every ${seconds} s, alerts every ${minutes} min, to fit the daily budget of the key.`,
        `Départs lus toutes les ${seconds} s, alertes toutes les ${minutes} min, pour tenir le budget quotidien de la clé.`,
      );
    }
    if (this.nextDueMono !== null) {
      push(
        `Next read ${formatTime(toWall(this.nextDueMono), 'en')}.`,
        `Prochaine lecture ${formatTime(toWall(this.nextDueMono), 'fr')}.`,
      );
    }
    if (config.errors.length > 0) {
      const errors = configErrors(config.errors);
      push(`Configuration: ${errors.en}.`, `Configuration : ${errors.fr}.`);
    }
    if (this.dataTells === false && this.lastAttemptMono === null) {
      push(
        '/data does not tell when Transport for NSW was last read: the first read waits 30 s after the start.',
        '/data ne dit pas quand Transport for NSW a été lu : la première lecture attend 30 s après le démarrage.',
      );
    }
    if (this.saveFailed) {
      push(
        'The state could not be written in /data: a restart may read sooner than the interval and count the requests of the day from 0.',
        "L'état n'a pas pu être écrit dans /data : un redémarrage peut lire plus tôt que l'intervalle et recompter les requêtes du jour depuis 0.",
      );
    }
    if (this.storeStatus === 'unreadable') {
      push(
        'The state file of /data is unreadable: left untouched, the integration runs from memory (requests of the day counted from 0).',
        "Le fichier d'état de /data est illisible : laissé tel quel, l'intégration tourne en mémoire (requêtes du jour comptées depuis 0).",
      );
    }
    const message = {};
    for (const lang of LANGS)
      message[lang] = [...lines[lang].join(' ')].slice(0, STATUS_MAX).join('');
    return { connected: anyOk, message };
  }

  async updateStatus(gen) {
    const { connected, message } = this.composeStatus();
    await this.setStatus(connected, message, gen);
  }

  async setStatus(connected, message, gen) {
    if (gen !== this.gen) return;
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus) return;
    try {
      await this.bounded(() => this.gladys.setConnectionStatus(connected, message));
      this.lastStatus = key;
    } catch (err) {
      this.logger.warn(`Status not published (${err?.name ?? 'Error'})`);
    }
  }
}

/** The flat data of the scene trigger (≤ 30 keys, texts bounded). */
export function sceneData(device, alert) {
  const text = (value) => [...String(value ?? '')].slice(0, SCENE_TEXT_MAX).join('');
  return {
    device,
    alert_id: text(alert.id),
    major: alert.major ? 'yes' : 'no',
    priority: text(alert.priority ?? ''),
    headline: text(alert.headline),
    description: text(alert.description),
    url: text(alert.url),
  };
}
