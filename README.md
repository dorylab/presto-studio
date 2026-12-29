# Presto Studio

Read-only data source for [Dory](https://github.com/dorylab/dory). Requires a host with API v2 and capability level 0.46.0 or newer. This source checkout is independent of the signed App Center catalog.

## Connect

Enter the coordinator origin, user, default catalog and schema. Password authentication requires HTTPS. Explorer groups schema-qualified tables by catalog. This driver sends X-Presto headers and follows same-origin statement continuation URLs.

Use a restricted account. Desktop connects from the Mac. A self-hosted Web installation connects from its Linux server. Save credentials in the Dory connection form only.

Use Explorer to select an object. Try a single SELECT in the SQL console, then run a grouped aggregate in Work. The console accepts the host's read-only subset including joins, nonrecursive CTEs, and basic aggregate and ranking windows. Actual syntax depends on the server. The driver rejects writes and unrecognized queries.

The sqlRead_aggregate method accepts a table, optional database and groupBy field, and COUNT, SUM, AVG, MIN or MAX. Supply a column for operations other than COUNT. Source aggregates are capped at 5,000 groups. Work labels partial results and can refresh complete, repeatable aggregates. Chart and Report can share a snapshot. Knowledge uses declared column metadata.

## Build and test

Use Node.js 24 and npm on macOS arm64, Linux x64 or Linux arm64.

```sh
npm ci
npm ci --prefix driver --ignore-scripts
npm test
npm run check
npm run build
npm run package:local
```

Install the local archive from `dist/local` through App Center to test a real service. The local ID is distinct from the release ID. Verify the connection, schema, cancelled requests, sample results, and access after revocation before publishing. Automated checks alone do not establish compatibility with a live deployment.

`npm run package` builds an unsigned review archive under `dist`. Pushes run verification and packaging only. Publishing requires an explicit workflow dispatch and [App Center review](https://github.com/dorylab/dory-apps#publish-a-data-source).

## Protocol dependency

The [protocol source](https://github.com/dorylab/dory/tree/eed8d4a1b70d93b422e7148f814a289073babb91/packages/app-protocol) is pinned as `vendor/protocol.tgz` for the host features used here. Its source package retains the App Kit 1.2.0 version. To reproduce it, check out that commit of Dory, install the Yarn workspace dependencies and run `npm pack` inside `packages/app-protocol`. The lockfile records the archive integrity.
