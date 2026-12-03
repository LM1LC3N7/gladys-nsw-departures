# NSW Departures for Gladys Assistant

An unofficial [Gladys Assistant](https://gladysassistant.com) integration: the
next departures (trains, metro, light rail, buses, ferries) at up to four stops
of New South Wales, and the service alerts in effect there, read from the Trip
Planner APIs of the Transport for NSW Open Data Hub. Data: Transport for NSW,
licensed under Creative Commons Attribution 4.0.

It is not affiliated with nor endorsed by Transport for NSW, and it is not an
official source. It was **never tested with a real key** nor on a real Gladys
installation: the Trip Planner answers are simulated in the tests from the
official documentation (Swagger file of 2025-10-02, API Basics page).

- User documentation: [English](docs/en.md), [français](docs/fr.md).
- Key: one free API key of the [Open Data Hub](https://opendata.transport.nsw.gov.au/),
  sent in the `Authorization` header. The default plan grants 60,000 requests
  a day (5 a second); the integration counts its requests per Sydney day,
  keeps the count in `/data`, and stays within its own daily budget (10,000 by
  default).
- Terms: [Data licence](https://opendata.transport.nsw.gov.au/datalicence)
  (CC BY 4.0) and the Open Data Hub terms (attribution, no Transport for NSW
  logo, nothing suggesting an official status). See
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Development

```bash
npm install
npm test
npm run lint
npm run format:check
node scripts/mutants.mjs      # mutation check of the guards (slow; use memcap)
node scripts/cover.mjs        # regenerates cover.png
```

The rules of the project are in [CLAUDE.md](CLAUDE.md), the decisions in
[TODO.md](TODO.md).

## License

Apache-2.0.
