# Cobalt Realty Radar — Sterlitamak pilot

This pilot is isolated on branch `pilot/sterlitamak-realty-2026-12-20`.
It does not replace or deploy the existing Avito Monitor and does not change Sky Messenger.

## Pilot scope

- City: Sterlitamak
- Segment: apartment sale listings
- Target sources: Avito, Cian, Domclick, Yandex Realty

## Current source-access findings (20 Dec 2026)

- Avito: existing parser logs show HTTP 429/439. Do not retry until the source cools down and an authorized access method is established.
- Cian: one low-volume VDS page check returned HTTP 200 but the page body was classified as a likely protection/challenge response. No authenticated access or challenge solving is attempted.
- Yandex Realty: VDS check redirected to `/showcaptcha` with title "Вы не робот?".
- Domclick: public Sterlitamak agency directory is readable; this is not evidence of access to the individual property-sales feed.
- No source connector is marked enabled. A stable official API, partner feed, authorized export, or manual import must be established per source before scheduled collection.

## Duplicate-matching proof

The public search index surfaced two candidate pairs across Cian and Yandex Realty:
1. 3-room apartment, 70.1 m², ul. Artema 133, floor 4/9, building year 1994. Cian snapshot: 6,120,000 RUB; Yandex snapshot: 5,820,000 RUB.
2. 2-room apartment, 50.6 m², prospect Oktyabrya 9A, floor 9/12, building year 1987. Both indexed snapshots: 5,000,000 RUB.

The JSON fixture is an intentionally small seed for testing the matching logic; it is not represented as a live database scrape. Listing prices are stored per source listing and as dated observations, not overwritten with a single "canonical" price.

## Matching policy

The current prototype only auto-merges when the normalized street+house address matches exactly and there is no conflict in rooms, area (tolerance 0.3 m²), floor, total floors, or building year. Missing attributes do not earn score. Price is excluded from identity matching. Lower-confidence candidates should go to manual review in the production matcher.

## Data architecture

The PostgreSQL migration draft is in `schema/postgres.sql`. It models sources, canonical properties, source-specific listings, price observations, and collection runs. The schema is not applied to the VDS yet.

## Test

```bash
python -m unittest discover -s tests -v
```
