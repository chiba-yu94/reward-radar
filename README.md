# Freebie Trail

A Japanese and English directory of free consumer giveaways and gifts. Consumer surveys and task rewards have a Rewards section. Affiliate placements have been retired from public builds; historical review records are retained internally. Official terms, residence eligibility, spending and verification dates are visible on each listing. Any operating proceeds support independent game development, including PATCH_03.

Production: [Japanese](https://freebietrail.com/ja/) · [English](https://freebietrail.com/en/)

## Run locally

Requires Python 3.11+ and Node.js 22+. The collector and static site have no runtime package dependencies. Wrangler is pinned as a deployment tool.

```sh
npm ci --ignore-scripts
npm test
python3 -m radar.discovery
python3 -m radar.pipeline collect --observation var/observation.json
python3 -m radar.pipeline publish --observation var/observation.json
npm run build
WRANGLER_SEND_METRICS=false npm run dev
```

Open `http://127.0.0.1:8787/ja/` or `http://127.0.0.1:8787/en/`. Run `node site/smoke.mjs` in a second terminal. Use `npm run test:ux` for the bilingual four-width screenshot and interaction matrix, and `npm run test:seo` for canonical, sitemap and internal-link checks. To build with no network, omit collection and run `python3 -m radar.pipeline publish` from the reviewed inputs.

- [Architecture](docs/ARCHITECTURE.md) and [Security](docs/SECURITY.md)
- [Sources](docs/DATA_SOURCES.md), [Localization](docs/LOCALIZATION.md) and [Ranking](docs/RANKING_METHOD.md)
- [Monetization](docs/MONETIZATION.md), [運用手順](docs/OPERATIONS_JA.md) and [費用管理](docs/COST_CONTROL_JA.md)
- [公開報告](reports/LAUNCH_REPORT_JA.md), [セキュリティ検証](reports/SECURITY_AUDIT_JA.md) and [公募パルス終了報告](reports/KOUBO_PULSE_RETIREMENT_JA.md)

Support: [support@freebietrail.com](mailto:support@freebietrail.com)

Browser regression checks (Chrome installed, Wrangler dev running): `npm run test:browser`. Set `TEST_ORIGIN` to exercise a deployed site.

## Listing quality QA

Run `npm run qa` for the offline publication gate and full geographic review inventory. Use `python3 -m radar.qa --dataset var/published.json --check-links` after publication for the sanitized-data comparison and permission-scoped link diagnostics. Unknown eligibility is a review warning, never inferred from shipping or advertising markets.

For reproducible date/browser regressions, run `npm test` or `npm run build:qa` (frozen reviewed fixtures; build clock: `2026-11-08T12:00:00Z`), start `npm run dev`, then run `npm run test:dates`. All current public cards, affiliate-directory cards and their Japanese/English details are compared. `npm run test:ux`, `npm run test:seo` and `npm run test:analytics` retain the layout, URL and consent checks. To restore a current local build after fixed-clock tests, run `python3 -m radar.pipeline publish` followed by `npm run build`.
