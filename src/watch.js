// -----------------------------------------------------------------------------
// What a watched stop sees: its departures in a departure monitor answer
// (its route filter, cancelled ones left out), the minutes to wait counted
// against the time of the answer, and the texts of the device. Pure
// functions, no clock read.
// -----------------------------------------------------------------------------

import {
  ALERT_TEXT_MAX,
  HORIZON,
  LATE_AFTER,
  LEAVING_GRACE,
  MINUTE,
  PRIORITIES,
  SUMMARY_MAX,
  WINDOW_MINUTES,
} from './constants.js';
import { formatClock, t } from './i18n.js';

function place(at, time) {
  const ahead = time - at;
  if (ahead < -LEAVING_GRACE || ahead > HORIZON) return null;
  return Math.max(0, Math.floor(ahead / MINUTE));
}

const byTime = (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The departures of a watch in a departure monitor answer read at `at` (the
 * `Date` of the answer): `{ departures, name, known }`. `known`: the answer
 * names the stop (a location or a departure carries its id), which confirms
 * the id; an empty answer for an id it does not name proves nothing.
 */
export function stopDepartures(watch, read, at) {
  const routes = new Set(watch.routes);
  const departures = [];
  const location = read.locations.find((l) => l.ids.includes(watch.id));
  let known = !!location;
  for (const event of read.events) {
    if (event.stopIds.includes(watch.id)) known = true;
    // The stop is named by the answer: the events of another stop are not its own.
    else if (location && event.stopIds.length > 0) continue;
    if (routes.size > 0 && !routes.has(event.route.toUpperCase())) continue;
    if (event.cancelled) continue;
    const time = event.estimated ?? event.planned;
    const minutes = place(at, time);
    if (minutes === null) continue;
    departures.push({
      id: `${event.routeId}-${event.planned}`,
      at: time,
      minutes,
      due: minutes === 0,
      label: event.route,
      headsign: event.destination,
      platform: event.platform,
      late:
        event.estimated !== null && event.estimated - event.planned >= LATE_AFTER
          ? Math.round((event.estimated - event.planned) / MINUTE)
          : 0,
      scheduled: event.estimated === null,
    });
  }
  departures.sort(byTime);
  return { departures, name: location?.name || null, known };
}

/** The departures counted on the counter: within the next 30 minutes. */
export const countWithin = (departures) =>
  departures.filter((d) => d.minutes < WINDOW_MINUTES).length;

const bound = (text, max) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

const groupLabel = (d) => (d.headsign ? `${d.label} → ${d.headsign}` : d.label);

/**
 * The summary text: the read time (so that a summary left behind by a
 * failed read shows its age), then the departures by route and destination:
 * `"12:35 · T1 → Hornsby 3, 9 min · 333 → Bondi Beach 12 min"`.
 */
export function summary(departures, at, language) {
  const head = formatClock(at);
  if (departures.length === 0) return `${head} · ${t(language, 'noDeparture')}`;
  const shown = departures.filter((d) => d.minutes < WINDOW_MINUTES);
  if (shown.length === 0) {
    const first = departures[0];
    return bound(
      `${head} · ${t(language, 'nextIn', { label: groupLabel(first), minutes: first.minutes })}`,
      SUMMARY_MAX,
    );
  }
  const groups = new Map();
  for (const d of shown) {
    const key = `${d.label}\u0000${d.headsign}`;
    if (!groups.has(key)) groups.set(key, { label: groupLabel(d), minutes: [] });
    const group = groups.get(key);
    if (group.minutes.length < 3) group.minutes.push(d.minutes);
  }
  const parts = [...groups.values()].map((g) => `${g.label} ${g.minutes.join(', ')} min`);
  return bound(`${head} · ${parts.join(' · ')}`, SUMMARY_MAX);
}

/**
 * The text of the next or the following departure, with its clock time (so
 * that a text left behind by a failed read still tells the truth):
 * `"T1 → Hornsby in 4 min (12:39, Platform 3, 2 min late)"`. Without that
 * departure: `"No following departure (read 12:35)"`, never a number.
 */
export function departureText(d, at, language, which = 'next') {
  if (!d) {
    return t(language, which === 'next' ? 'noNext' : 'noSecond', { clock: formatClock(at) });
  }
  const label = groupLabel(d);
  const notes = [formatClock(d.at)];
  if (d.platform) notes.push(d.platform);
  if (d.late > 0) notes.push(t(language, 'late', { minutes: d.late }));
  if (d.scheduled) notes.push(t(language, 'scheduled'));
  const clock = notes.join(', ');
  return bound(
    d.due
      ? t(language, 'due', { label, clock })
      : t(language, 'departsIn', { label, minutes: d.minutes, clock }),
    SUMMARY_MAX,
  );
}

const rank = (alert) => PRIORITIES.indexOf(alert.priority);

/** The alerts sorted: the highest priority first, then the latest start, then the id. */
export function sortAlerts(alerts) {
  return [...alerts].sort(
    (a, b) =>
      rank(b) - rank(a) ||
      (b.start ?? 0) - (a.start ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** The alert text of the device: the first alert, and how many more. */
export function alertText(alerts, language) {
  if (alerts.length === 0) return t(language, 'noAlert');
  const [top] = sortAlerts(alerts);
  const more =
    alerts.length > 1 ? ` (${t(language, 'moreAlerts', { count: alerts.length - 1 })})` : '';
  return bound(`${top.headline}${more}`, ALERT_TEXT_MAX);
}
