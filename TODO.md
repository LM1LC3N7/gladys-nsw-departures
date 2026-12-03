# TODO

## Before announcing

- [ ] Try it with a real key of the Open Data Hub: the answers with a key were only simulated from the official
      documentation (Trip Planner Swagger file of 2025-10-02, API Basics page, technical documentation v3.3).
- [ ] Install it on a real Gladys 5.3+ and add a stop: device creation, texts, the scene trigger.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Store metadata kept out of the manifest (no `keywords`): Sydney, NSW, New South Wales, train, metro, bus,
      ferry, light rail, departures, Transport for NSW.

## To confirm with a real key

- [ ] `departure_mon` with `mode=direct`, `type_dm=stop`: `locations[0].id` (or `properties.stopId`) equals the stop
      id asked, and each `stopEvents[].location` is the platform with the stop as `parent.id`. The departures are
      published only when the answer names the id (decision below): if the real answer names it otherwise, nothing
      is ever published (said in the status), to fix here.
- [ ] One unreadable departure is now left out alone (logged); an answer where none can be read is refused. Check
      that the real answer never has such items; the events of another stop are dropped when the answer names the
      stop (`location` ids), check on a real answer that `stopEvents[].location` carries the stop as `parent.id`.
- [ ] The answer for an unknown stop id (assumed: other `locations`, or none, maybe `systemMessages`; never read).
- [ ] `departureTimeEstimated` present only with real time (documented for the trip legs); `isCancelled` /
      `realtimeStatus: ["CANCELLED"]` for a cancelled service (assumed from community use, not in the Swagger file).
- [ ] `add_info` with `itdLPxx_selStop`: the alerts of the stop only (the lines too?); `subtitle` and `content` HTML.
- [ ] When the daily quota of the hub resets (assumed: midnight in Sydney; "over quota limit" pauses until 00:05
      Sydney, bounded to 1 to 3 hours, then the hub is asked again). The X-Error-Detail header of the 403.

## Decisions

- **Version 0.1.0** set by hand in package.json, package-lock.json, the manifest and its `docker_image`
  (`ghcr.io/lm1lc3n7/gladys-nsw-departures:0.1.0`). The manifest test never pins it (semver form, four places equal).
- **SDK `^0.16.1`**, the latest published (npm registry, 2026-12-02). `gladys_version >=5.3.0` for `countries: ["AU"]`.
- **Name** "NSW Departures (unofficial)" (the store allows 30 characters: "NSW Departures (Transport for NSW data,
  unofficial)" was refused; the attribution goes in the description, "Transport for NSW data"): the Open Data Hub terms (PDF
  `TfNSW-Open-Data-Portal-Terms.pdf`, read 2026-12-03, sections 4 and 6) ask to attribute Transport for NSW as the
  owner of the data (CC BY 4.0), forbid its logos and trademarks, and any use suggesting an official status or an
  endorsement. Attribution "Data: Transport for NSW" in the manifest, the docs, the README and the notices; no logo
  on the cover (generic colors, no mode pictogram); "unofficial" in the name and the first word of the description.
- **Quotas** (API Basics page, read 2026-12-03 with `curl`; the web reader gets 403): Bronze plan 60,000 requests a
  day and 5 a second per key, all the APIs together. Own budget 10,000 by default (500 to 60,000), per Sydney date,
  written to `/data` before each request, departures and alerts alike (both carry the key); the departures interval
  stretched to fit 72 % of it (80 % of 90 %), the alerts interval (5 min at least) 18 %. One request at a time, 1 s
  apart. The count is per process and file, not per key (no print of an accepted key in `/data`): another key goes
  on counting, the safe side. When /data was unreadable at the start and becomes readable, the counts add up.
- **Key**: `Authorization: apikey <key>` (API Basics), never in a URL. Typed with "apikey " before it, that word is
  taken away. Letters, digits, `.`, `_`, `-`, 16 to 2,048 characters (the hub's tokens are JWT-like): no space, CR,
  LF.
- **Refusal**: only a 401 of `departure_mon` whose `ErrorDetails.Message` says "unauthenticated" (the documented
  answer). The hub may also answer 401 over the limits: any other 401/403 pauses the departures (1 min doubled, 6 h
  at most); a 401/403 of the alerts (secondary) is never a refusal, the alerts are spaced out (5 min doubled up to
  1 h). A refused key is never sent again (departures nor alerts) until it changes or the button's retry succeeds
  (one request, 30 s at least after the previous one with the key). In the process, the refused key itself is
  compared in memory (any other key is tried); in `/data`, two salted 8-bit prints of different labels (a new key
  sharing both: 1 in 65,536); tested with a fixed salt and a key sharing the first print.
- **Limits**: 403 "Account Over Rate Limit" or 429: the key paused (2 min doubled, `Retry-After`, 6 h at most);
  "Account Over Quota Limit": until the next Sydney midnight + 5 min, one hour at least. 5xx: the service that got
  it. Pauses kept in `/data`; one longer than a day and 12 h is not believed.
- **Stop id**: digits, 3 to 10 (the Trip Planner ids: 200060, 2000335, 10101100). Published only when the answer
  names it (a location, a platform's parent, `properties.stopId`); other stops only: "unknown", asked again after
  30 min; nothing named: "not confirmed", nothing published, except an empty board for an id confirmed before
  (salted fingerprint in `/data`). Departures that do not name the id are never published.
- **Times**: UTC `YYYY-MM-DDTHH:MM:SSZ` read strictly. An answer is used only when its `Date` is within 5 minutes of
  the local clock (no time stamp in `departure_mon` to check a frozen feed). Minutes counted against the `Date`,
  rounded down; 1 minute in the past = due; the estimated time first, else the planned one ("timetable time");
  "N min late" from 1 minute; beyond 6 h left out.
- **Texts, not numbers** for the next and following departure (as gladys-chicago-transit). Counter "departures within
  30 minutes".
- **Alerts**: `add_info` per stop, `filterPublicationStatus=current`, `filterDateValid` = the Sydney date; HTML
  stripped, common entities decoded; priority high/veryHigh = "major"; link kept only toward transportnsw.info.
- **Scene trigger**: new alert id at a stop, start (earliest validity, else availability, else creation) known and
  within 24 h; the first read only learns; 10 events per read at most; ids kept 7 days (500 at most) in `/data`,
  written before the events leave.
- **Not done in 0.1.0**: the trip planner itself (`trip`), the stop finder (ids typed by the user), GTFS-realtime
  feeds, the per-platform choice (`nameKey_dm`), the mode filter (the routes filter covers it).
- **Mutation** (milestone 1): see `scripts/mutants.json`, run one at a time with `scripts/mutants.mjs`.

## Next patch

- Review r2 minors (`_lots/lot26/reviews/nsw-departures-r2.md`): rewrite or remove mutants #20, #43, #44 of `scripts/mutants.json` (BADMATCH, `from` text to replace given in the report); `dueOfAlerts` caps at 1 h the delay read back from /data even when the stretched interval is longer (harmless).
