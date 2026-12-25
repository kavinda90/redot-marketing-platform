# Dependency review (P-022)

Audit date: 2026-12-25, with `npm audit`.

## Totals

`npm audit` counts affected packages, including parents of a flawed package, not advisories.

| | Critical | High | Moderate | Low | Total |
|---|---|---|---|---|---|
| Before | 0 | 13 | 1 | 0 | 14 |
| After | 0 | 3 | 2 | 0 | 5 |

## Result

- No finding is in a runtime package (one reached from `dependencies` in `package-lock.json`, ignoring optional peers).
- "Not runtime" does not mean "not on the server". `prisma` is an optional peer of `@prisma/client`, so `npm ci --omit=dev` still installs it and these packages.
- Remaining after the fixes: `deepmerge-ts` (high; lists `@prisma/config` and `prisma`) and one `@hono/node-server` advisory (moderate; lists `@prisma/dev`). P-023 resolves both.
- The override for `@hono/node-server` fixes four advisories and brings in one moderate one that 1.19.9 did not have.
- `npm audit` suggests Prisma 7.10.1. It was not applied, because it currently breaks `db pull` on this schema.
- The overrides replace versions that Prisma pins. Remove or recheck them when Prisma is upgraded (P-023).

## Findings

"Fixed in" is the first version outside the advisory's range (for lodash, the first usable one). The lockfile may hold a later one.

| Package | Advisory | Severity | Before | Fixed in | Runtime | Outcome | Reason |
|---|---|---|---|---|---|---|---|
| @hono/node-server | [GHSA-wc8c-qw6v-h7f6](https://github.com/advisories/GHSA-wc8c-qw6v-h7f6) | high | 1.19.9 | 1.19.18 | no | fixed | Override. Used by `@prisma/dev` (`prisma dev`). |
| @hono/node-server | [GHSA-92pp-h63x-v22m](https://github.com/advisories/GHSA-92pp-h63x-v22m) | moderate | 1.19.9 | 1.19.18 | no | fixed | Override. Used by `@prisma/dev` (`prisma dev`). |
| @hono/node-server | [GHSA-frvp-7c67-39w9](https://github.com/advisories/GHSA-frvp-7c67-39w9) | moderate | 1.19.9 | 1.19.18 | no | fixed | Override. Used by `@prisma/dev` (`prisma dev`). |
| @hono/node-server | [GHSA-jpvv-r467-5p4w](https://github.com/advisories/GHSA-jpvv-r467-5p4w) | moderate | 1.19.9 | 1.19.18 | no | fixed | Override. Used by `@prisma/dev` (`prisma dev`). |
| @hono/node-server | [GHSA-rmxm-3fg6-px4f](https://github.com/advisories/GHSA-rmxm-3fg6-px4f) | moderate | 1.19.9 | 2.1.3 | no | accepted | New after the override: it affects 1.19.10 to 2.1.2, so 1.19.9 did not have it. Only patched in a new major. The flaw is in `serveStatic`, which `@prisma/dev` does not use. Parent `@prisma/dev` is listed because of it. P-023 resolves it: Prisma 7.10.1 no longer depends on this package. |
| deepmerge-ts | [GHSA-ggr8-5vv4-36mx](https://github.com/advisories/GHSA-ggr8-5vv4-36mx) | high | 7.1.5 | 8.0.0 | no | accepted | Only patched in a new major. Parents `@prisma/config` and `prisma` are listed because of it. It merges this repository's own Prisma config, not outside input. P-023 (Prisma upgrade) resolves it: `@prisma/config` 7.10.1 uses 8.0.2. |
| effect | [GHSA-38f7-945m-qr2g](https://github.com/advisories/GHSA-38f7-945m-qr2g) | high | 3.18.4 | 3.20.0 | no | fixed | Override. Used by `@prisma/config`. |
| effect | [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw) | high | 3.18.4 | 3.22.1 | no | fixed | Override. Used by `@prisma/config`. |
| hono | [GHSA-9r54-q6cx-xmh5](https://github.com/advisories/GHSA-9r54-q6cx-xmh5) | moderate | 4.11.4 | 4.11.7 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-6wqw-2p9w-4vw4](https://github.com/advisories/GHSA-6wqw-2p9w-4vw4) | moderate | 4.11.4 | 4.11.7 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-r354-f388-2fhh](https://github.com/advisories/GHSA-r354-f388-2fhh) | moderate | 4.11.4 | 4.11.7 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-w332-q679-j88p](https://github.com/advisories/GHSA-w332-q679-j88p) | moderate | 4.11.4 | 4.11.7 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-gq3j-xvxp-8hrf](https://github.com/advisories/GHSA-gq3j-xvxp-8hrf) | low | 4.11.4 | 4.11.10 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-5pq2-9x2x-5p6w](https://github.com/advisories/GHSA-5pq2-9x2x-5p6w) | moderate | 4.11.4 | 4.12.4 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-p6xx-57qc-3wxr](https://github.com/advisories/GHSA-p6xx-57qc-3wxr) | moderate | 4.11.4 | 4.12.4 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-q5qw-h33p-qvwr](https://github.com/advisories/GHSA-q5qw-h33p-qvwr) | high | 4.11.4 | 4.12.4 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-r5rp-j6wh-rvv4](https://github.com/advisories/GHSA-r5rp-j6wh-rvv4) | moderate | 4.11.4 | 4.12.12 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-xf4j-xp2r-rqqx](https://github.com/advisories/GHSA-xf4j-xp2r-rqqx) | moderate | 4.11.4 | 4.12.12 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-wmmm-f939-6g9c](https://github.com/advisories/GHSA-wmmm-f939-6g9c) | moderate | 4.11.4 | 4.12.12 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-xpcf-pg52-r92g](https://github.com/advisories/GHSA-xpcf-pg52-r92g) | moderate | 4.11.4 | 4.12.12 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-qp7p-654g-cw7p](https://github.com/advisories/GHSA-qp7p-654g-cw7p) | moderate | 4.11.4 | 4.12.18 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-hm8q-7f3q-5f36](https://github.com/advisories/GHSA-hm8q-7f3q-5f36) | low | 4.11.4 | 4.12.18 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-p77w-8qqv-26rm](https://github.com/advisories/GHSA-p77w-8qqv-26rm) | moderate | 4.11.4 | 4.12.18 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-9vqf-7f2p-gf9v](https://github.com/advisories/GHSA-9vqf-7f2p-gf9v) | moderate | 4.11.4 | 4.12.16 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-69xw-7hcm-h432](https://github.com/advisories/GHSA-69xw-7hcm-h432) | moderate | 4.11.4 | 4.12.16 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-xrhx-7g5j-rcj5](https://github.com/advisories/GHSA-xrhx-7g5j-rcj5) | moderate | 4.11.4 | 4.12.21 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-3hrh-pfw6-9m5x](https://github.com/advisories/GHSA-3hrh-pfw6-9m5x) | moderate | 4.11.4 | 4.12.21 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-f577-qrjj-4474](https://github.com/advisories/GHSA-f577-qrjj-4474) | moderate | 4.11.4 | 4.12.21 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-2gcr-mfcq-wcc3](https://github.com/advisories/GHSA-2gcr-mfcq-wcc3) | moderate | 4.11.4 | 4.12.21 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-458j-xx4x-4375](https://github.com/advisories/GHSA-458j-xx4x-4375) | moderate | 4.11.4 | 4.12.14 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-rv63-4mwf-qqc2](https://github.com/advisories/GHSA-rv63-4mwf-qqc2) | moderate | 4.11.4 | 4.12.25 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-wgpf-jwqj-8h8p](https://github.com/advisories/GHSA-wgpf-jwqj-8h8p) | moderate | 4.11.4 | 4.12.25 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-88fw-hqm2-52qc](https://github.com/advisories/GHSA-88fw-hqm2-52qc) | high | 4.11.4 | 4.12.25 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-wwfh-h76j-fc44](https://github.com/advisories/GHSA-wwfh-h76j-fc44) | moderate | 4.11.4 | 4.12.25 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-j6c9-x7qj-28xf](https://github.com/advisories/GHSA-j6c9-x7qj-28xf) | moderate | 4.11.4 | 4.12.25 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-xgm2-5f3f-mvvc](https://github.com/advisories/GHSA-xgm2-5f3f-mvvc) | moderate | 4.11.4 | 4.12.27 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-w62v-xxxg-mg59](https://github.com/advisories/GHSA-w62v-xxxg-mg59) | moderate | 4.11.4 | 4.12.27 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-8j4g-w8fx-2239](https://github.com/advisories/GHSA-8j4g-w8fx-2239) | moderate | 4.11.4 | 4.12.34 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-f23p-vx2j-j53r](https://github.com/advisories/GHSA-f23p-vx2j-j53r) | moderate | 4.11.4 | 4.12.34 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-79qm-7rj5-m7r9](https://github.com/advisories/GHSA-79qm-7rj5-m7r9) | low | 4.11.4 | 4.12.34 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-gqvv-2mrq-wpjv](https://github.com/advisories/GHSA-gqvv-2mrq-wpjv) | moderate | 4.11.4 | 4.13.5 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-g6gw-c38x-mqfc](https://github.com/advisories/GHSA-g6gw-c38x-mqfc) | moderate | 4.11.4 | 4.13.5 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-crvj-82cr-hjcx](https://github.com/advisories/GHSA-crvj-82cr-hjcx) | moderate | 4.11.4 | 4.13.5 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-26pp-8wgv-hjvm](https://github.com/advisories/GHSA-26pp-8wgv-hjvm) | moderate | 4.11.4 | 4.12.12 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-hxh3-vqpv-xpqv](https://github.com/advisories/GHSA-hxh3-vqpv-xpqv) | moderate | 4.11.4 | 4.13.7 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-v8w9-8mx6-g223](https://github.com/advisories/GHSA-v8w9-8mx6-g223) | moderate | 4.11.4 | 4.12.7 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-4m76-xfj5-7975](https://github.com/advisories/GHSA-4m76-xfj5-7975) | moderate | 4.11.4 | 4.13.16 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-h7mg-cq63-vhpq](https://github.com/advisories/GHSA-h7mg-cq63-vhpq) | moderate | 4.11.4 | 4.13.16 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-46wx-v44x-9hh2](https://github.com/advisories/GHSA-46wx-v44x-9hh2) | moderate | 4.11.4 | 4.13.16 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-4h7h-rv7c-7m2v](https://github.com/advisories/GHSA-4h7h-rv7c-7m2v) | moderate | 4.11.4 | 4.13.16 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-3gg2-335m-rxc6](https://github.com/advisories/GHSA-3gg2-335m-rxc6) | low | 4.11.4 | 4.13.16 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| hono | [GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m) | low | 4.11.4 | 4.13.26 | no | fixed | Override. Used by `@prisma/dev`; also lists parent `@hono/node-server`. |
| lodash | [GHSA-r5fr-rjxr-66jc](https://github.com/advisories/GHSA-r5fr-rjxr-66jc) | high | 4.17.21 | 4.18.1 | no | fixed | Override. Parents: `chevrotain`, `@chevrotain/gast`, `@chevrotain/cst-dts-gen`, `@mrleebo/prisma-ast`, `@prisma/dev`. 4.18.0 is deprecated as a bad release, so 4.18.1. |
| lodash | [GHSA-xxjr-mmjv-4gpg](https://github.com/advisories/GHSA-xxjr-mmjv-4gpg) | moderate | 4.17.21 | 4.18.1 | no | fixed | Override. Parents: `chevrotain`, `@chevrotain/gast`, `@chevrotain/cst-dts-gen`, `@mrleebo/prisma-ast`, `@prisma/dev`. 4.18.0 is deprecated as a bad release, so 4.18.1. |
| mysql2 | [GHSA-3f6p-5ww8-9rcr](https://github.com/advisories/GHSA-3f6p-5ww8-9rcr) | high | 3.15.3 | 3.25.0 | no | fixed | Override. Used by the `prisma` command line; parent `prisma` is listed because of it. |
| mysql2 | [GHSA-rgwj-5xj2-c3m3](https://github.com/advisories/GHSA-rgwj-5xj2-c3m3) | moderate | 3.15.3 | 3.25.0 | no | fixed | Override. Used by the `prisma` command line; parent `prisma` is listed because of it. |
| mysql2 | [GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9) | high | 3.15.3 | 3.25.0 | no | fixed | Override. Used by the `prisma` command line; parent `prisma` is listed because of it. |
| valibot | [GHSA-5qjj-4xww-7phc](https://github.com/advisories/GHSA-5qjj-4xww-7phc) | moderate | 1.2.0 | 1.4.2 | no | fixed | Override. Used by `@prisma/dev`. |
