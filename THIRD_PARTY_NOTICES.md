# Third-party notices

## Transport for NSW data

Data: Transport for NSW. The integration reads, at run time, two Trip Planner endpoints of the Transport for NSW
Open Data Hub (https://opendata.transport.nsw.gov.au/): `departure_mon` and `add_info` on
`api.transport.nsw.gov.au/v1/tp`, with each user's own API key from their own Gladys. Unless otherwise stated,
the data of the Open Data Hub is licensed under the Creative Commons Attribution 4.0 licence
(https://opendata.transport.nsw.gov.au/datalicence, read on 2026-12-03), on the condition that Transport for NSW
is attributed as the source. The Open Data Hub terms
(https://opendata.transport.nsw.gov.au/sites/default/files/2024-09/TfNSW-Open-Data-Portal-Terms.pdf, file
`TfNSW-Open-Data-Portal-Terms.pdf`, read on 2026-12-03) are followed: Transport for NSW is attributed as the owner
of the data; no logo or trademark of Transport for NSW or of another transport agency is used (the cover has
none); nothing suggests an official status or an endorsement (the integration is named "NSW Departures
(unofficial)"; the attribution "Transport for NSW" is in its description and docs) and says it is
not affiliated with Transport for NSW.

No code of Transport for NSW is used: the client is written from the API documentation (API Basics page, Trip
Planner Swagger file `tripplanner_v1_swag_efa11_20251002.yml`, Trip Planner API technical documentation v3.3).
The tests build their answers from that documentation; no Transport for NSW data is stored in this repository.

## gladys-testkit

`test/kit/clock.mjs` is copied from gladys-testkit (Apache-2.0, same author as this repository).

## npm dependencies

The only runtime dependency is `@gladysassistant/integration-sdk` (Apache-2.0); its license ships in
`node_modules/@gladysassistant/integration-sdk/LICENSE` of the image.
