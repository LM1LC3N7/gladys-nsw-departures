// -----------------------------------------------------------------------------
// Every text the integration writes, in English and French: the device names
// and summaries (in the language of the configuration), the status and the
// test button (both languages, Gladys picks). Times are shown in Sydney
// time; Transport for NSW texts (stop names, destinations, alerts) stay in
// English, the only language of the API.
// -----------------------------------------------------------------------------

import { TIME_ZONE } from './constants.js';

const TEXTS = {
  en: {
    noDeparture: 'No predicted departure',
    nextIn: ({ label, minutes }) => `next: ${label} in ${minutes} min`,
    noAlert: 'No alert',
    noNext: ({ clock }) => `No predicted departure (read ${clock})`,
    noSecond: ({ clock }) => `No following departure (read ${clock})`,
    departsIn: ({ label, minutes, clock }) => `${label} in ${minutes} min (${clock})`,
    due: ({ label, clock }) => `${label} due (${clock})`,
    late: ({ minutes }) => `${minutes} min late`,
    scheduled: 'timetable time',
    moreAlerts: ({ count }) => (count === 1 ? '1 more alert' : `${count} more alerts`),
    stopDefault: ({ id }) => `NSW stop ${id}`,
    stopNamed: ({ name }) => `${name} (departures)`,
    nextFeature: 'Next departure',
    secondFeature: 'Following departure',
    departuresFeature: 'Departures (30 min)',
    summaryFeature: 'Departures',
    alertsFeature: 'Alerts in effect',
    alertTextFeature: 'Alert',
  },
  fr: {
    noDeparture: 'Aucun départ prévu',
    nextIn: ({ label, minutes }) => `prochain : ${label} dans ${minutes} min`,
    noAlert: 'Aucune alerte',
    noNext: ({ clock }) => `Aucun départ prévu (lu à ${clock})`,
    noSecond: ({ clock }) => `Aucun départ suivant (lu à ${clock})`,
    departsIn: ({ label, minutes, clock }) => `${label} dans ${minutes} min (${clock})`,
    due: ({ label, clock }) => `${label} à l'approche (${clock})`,
    late: ({ minutes }) => `${minutes} min de retard`,
    scheduled: 'horaire théorique',
    moreAlerts: ({ count }) => (count === 1 ? '1 autre alerte' : `${count} autres alertes`),
    stopDefault: ({ id }) => `Arrêt NSW ${id}`,
    stopNamed: ({ name }) => `${name} (départs)`,
    nextFeature: 'Prochain départ',
    secondFeature: 'Départ suivant',
    departuresFeature: 'Départs (30 min)',
    summaryFeature: 'Départs',
    alertsFeature: 'Alertes en cours',
    alertTextFeature: 'Alerte',
  },
};

export function t(language, key, params = {}) {
  const text = (TEXTS[language] ?? TEXTS.en)[key];
  return typeof text === 'function' ? text(params) : text;
}

function parts(ms) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIME_ZONE,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
}

/** The hour and minute in Sydney time, `"02:05"` (summaries). */
export function formatClock(ms) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  return `${p.hour}:${p.minute}`;
}

const MONTHS = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  fr: [
    'janv.',
    'févr.',
    'mars',
    'avr.',
    'mai',
    'juin',
    'juil.',
    'août',
    'sept.',
    'oct.',
    'nov.',
    'déc.',
  ],
};

/** A time in Sydney time: "Dec 3, 14:05 Sydney" / "3 déc., 14 h 05 (heure de Sydney)". */
export function formatTime(ms, language) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  const month = Number(p.month);
  if (language === 'fr') {
    return `${Number(p.day)} ${MONTHS.fr[month - 1]}, ${p.hour} h ${p.minute} (heure de Sydney)`;
  }
  return `${MONTHS.en[month - 1]} ${Number(p.day)}, ${p.hour}:${p.minute} Sydney`;
}

const ERRORS = {
  stop_invalid: {
    en: 'is not a stop id of the Trip Planner (digits only, e.g. 200060 for Central Station)',
    fr: "n'est pas un identifiant d'arrêt du Trip Planner (chiffres seulement, ex. 200060 pour Central Station)",
  },
  stop_missing: {
    en: 'is empty while the name or the routes of this stop are filled: this stop is ignored',
    fr: 'est vide alors que le nom ou les lignes de cet arrêt sont remplis : cet arrêt est ignoré',
  },
  routes_invalid: {
    en: 'holds an invalid route (letters and digits only, comma separated, e.g. T1, 333)',
    fr: 'contient une ligne invalide (lettres et chiffres seulement, séparées par des virgules, ex. T1, 333)',
  },
  routes_too_many: { en: 'names more than 8 routes', fr: 'nomme plus de 8 lignes' },
  name_invalid: {
    en: 'is invalid (60 characters at most, no control character)',
    fr: 'est invalide (60 caractères au plus, sans caractère de contrôle)',
  },
  refresh: {
    en: 'must be a whole number of seconds between 30 and 600 (60 used)',
    fr: 'doit être un nombre entier de secondes entre 30 et 600 (60 utilisé)',
  },
  budget: {
    en: 'must be a whole number between 500 and 60000 (10000 used)',
    fr: 'doit être un nombre entier entre 500 et 60000 (10000 utilisé)',
  },
  key_invalid: {
    en: 'is not an API key of the Open Data Hub (letters, digits, ".", "_", "-", 16 characters at least): not used',
    fr: "n'est pas une clé d'API de l'Open Data Hub (lettres, chiffres, « . », « _ », « - », 16 caractères au moins) : non utilisée",
  },
};

/** "Field stop1_stop is ..." in both languages. */
export function configErrors(errors) {
  const line = (lang) =>
    errors
      .map(
        (e) =>
          `${lang === 'fr' ? 'Le champ' : 'Field'} ${e.field} ${ERRORS[e.code]?.[lang] ?? e.code}`,
      )
      .join('; ');
  return { en: line('en'), fr: line('fr') };
}

const FAILURES = {
  network: { en: 'Transport for NSW could not be reached', fr: 'Transport for NSW injoignable' },
  timeout: {
    en: 'Transport for NSW did not answer in time',
    fr: "Transport for NSW n'a pas répondu à temps",
  },
  rate: {
    en: 'Transport for NSW asked to slow down (rate limit)',
    fr: 'Transport for NSW demande de ralentir (limite de débit)',
  },
  server: { en: 'Transport for NSW server error', fr: 'erreur du serveur de Transport for NSW' },
  http: {
    en: 'unexpected answer from Transport for NSW',
    fr: 'réponse inattendue de Transport for NSW',
  },
  unauthenticated: {
    en: 'Transport for NSW did not accept the key for this request (not read)',
    fr: "Transport for NSW n'a pas accepté la clé pour cette requête (non lu)",
  },
  api_error: {
    en: 'Transport for NSW refused the request',
    fr: 'Transport for NSW a refusé la requête',
  },
  format: {
    en: 'Transport for NSW answer not readable',
    fr: 'réponse de Transport for NSW illisible',
  },
  too_big: {
    en: 'Transport for NSW answer too large',
    fr: 'réponse de Transport for NSW trop grande',
  },
  unreadable: {
    en: 'Transport for NSW sends items that cannot be read (its format may have changed), nothing published',
    fr: 'Transport for NSW envoie des éléments illisibles (son format a peut-être changé), rien publié',
  },
  no_date: {
    en: 'the answer of Transport for NSW carries no usable date, nothing published',
    fr: "la réponse de Transport for NSW n'a pas de date utilisable, rien publié",
  },
  clock: {
    en: 'the time of the answer differs from the clock of this machine (set the clock of the machine, or a cache serves an old answer): nothing published',
    fr: "l'heure de la réponse diffère de l'horloge de cette machine (réglez l'horloge de la machine, ou un cache sert une vieille réponse) : rien publié",
  },
  stop_missing: {
    en: 'the Trip Planner names other stops than this id, not this one: check it (asked again in 30 min), nothing published',
    fr: "le Trip Planner nomme d'autres arrêts que cet identifiant, pas celui-ci : vérifiez-le (redemandé dans 30 min), rien publié",
  },
  stop_unchecked: {
    en: 'no departure, and the Trip Planner has not confirmed this stop id yet: nothing published',
    fr: "aucun départ, et le Trip Planner n'a pas encore confirmé cet identifiant d'arrêt : rien publié",
  },
  no_key: {
    en: 'no API key in the configuration',
    fr: "aucune clé d'API dans la configuration",
  },
  key_refused: {
    en: 'Transport for NSW refused the API key ("unauthenticated"): nothing is sent with it until the key changes or the button "Show the last read / retry the key" succeeds',
    fr: "Transport for NSW a refusé la clé d'API (« unauthenticated ») : plus rien n'est envoyé avec elle tant que la clé ne change pas ou que le bouton « Voir la dernière lecture / réessayer la clé » ne réussit pas",
  },
  quota: {
    en: 'Transport for NSW says the daily quota of the key is spent',
    fr: 'Transport for NSW dit que le quota quotidien de la clé est épuisé',
  },
  budget: {
    en: 'the daily budget of the key is spent (setting "Daily budget")',
    fr: 'le budget quotidien de la clé est épuisé (réglage « Budget quotidien »)',
  },
  paused: { en: 'not read (pause)', fr: 'non lu (pause)' },
};

export function failure(kind, status, lang) {
  const text = FAILURES[kind]?.[lang] ?? FAILURES.http[lang];
  const full = status && ['http', 'server'].includes(kind) ? `${text} (HTTP ${status})` : text;
  return full.charAt(0).toUpperCase() + full.slice(1);
}

/** The bilingual messages of the status and the test button. */
export const M = {
  starting: {
    en: 'Starting: the first read of Transport for NSW comes shortly.',
    fr: 'Démarrage : la première lecture de Transport for NSW arrive sous peu.',
  },
  configRetry: ({ seconds }) => ({
    en: `The configuration could not be read from Gladys; next try in ${seconds} s.`,
    fr: `La configuration n'a pas pu être lue dans Gladys ; nouvel essai dans ${seconds} s.`,
  }),
  noWatch: {
    en: 'No valid stop: fill in a stop id of the Trip Planner (e.g. 200060 for Central Station).',
    fr: "Aucun arrêt valide : renseignez un identifiant d'arrêt du Trip Planner (ex. 200060 pour Central Station).",
  },
  busy: {
    en: 'A read is in progress: press again in a few seconds.',
    fr: 'Une lecture est en cours : appuyez de nouveau dans quelques secondes.',
  },
};

/** The device name: the name typed, else the Trip Planner name, else its id. */
export function watchLabel(watch, language, name = null) {
  if (watch.name) return watch.name;
  if (name) return t(language, 'stopNamed', { name });
  return t(language, 'stopDefault', { id: watch.id });
}
