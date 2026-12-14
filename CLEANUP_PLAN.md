# Bikefix — Code Cleanup Plan

Baseline (2026-12-14): ESLint clean (`--max-warnings=0`), 154/154 unit tests pass.
Structure (`core/` · `sync/` · `views/` · `router/`) is sound — this is consolidation, not a rewrite.
~64k LOC in `src/`, ~30k LOC in tests.

Every phase ends with the same gate: `lint --max-warnings=0` → `vitest run` → `vite build`,
plus one relevant E2E suite if `sync/` or views changed.

## Phase 0 — Safety baseline ✅ (done informally: tree was clean, tests green)

1. Commit WIP / tag current state before starting.
2. Record baseline: `npm run test:production` (or `npx vitest run` + emulator spot-check).

## Phase 1 — Delete dead code & junk ✅ (this change; no behaviour change)

| Item | Evidence |
|---|---|
| `functions/src/users.js` (590), `sync.js` (77), `color.js` (63) | Exports commented out in `functions/src/index.ts`; `users.js` contained hardcoded private keys and required uninstalled deps (`vue`, `crypo.js`). **Note:** git history still contains those keys — rotate if ever live. |
| `functions/lib/*` | Committed TS build output + sourcemaps. Now gitignored; regenerate via `npm run build` in `functions/`. |
| `src/core/types.js`, `src/core/statusBannerAutoDismiss.js` | Zero references in src/tests. |
| `src/crypto.js` legacy exports (`sign`, `verify`, `generate`, `sha256`, `getSig`, ~133 lines) | Only `CryptoKeys`/`E2EE`/`arrayBufferToBase64`/`base64ToArrayBuffer` are imported anywhere. |
| `debug_states/*.pth`, `results/*.wav` | Committed binaries unrelated to the app. |
| `yarn.lock` | npm is the only package manager used (`package-lock.json`); duplicate lockfile removed. |
| Dead `functions/` deps: `crypo.js`, `jsurl`, `moment`, `nodemailer`, `title-case` | Only `users.js` used them; remaining TS sources import only `firebase-functions`/`firebase-admin`. |
| Commented `exports.users/sync` lines in `functions/src/index.ts` | Removed with the files above. |

## Phase 2 — One config per job ✅

- **ESLint:** standardised on flat config + ESLint 9 everywhere (root v8 `.eslintrc.cjs` and `functions/.eslintrc.js` deleted). Root config adds `globals` (browser+node) preserving the old env/rules; 12 unused `catch (e)` params converted to optional catch binding. `functions/eslint.config.mjs` now ignores `lib/**`, scopes the TS unused-vars rule to `src/**/*.ts`, and both lints pass (functions was previously failing with 72 errors, mostly from linting generated `lib/`).
- `deploy.js` + `bump-version.js` moved to `scripts/` (rootDir/import/command paths updated; `npm run bump`/`deploy` and README tree updated).
- Dead scaffold `functions/index.js` removed.
- Consider `checkJs: true` in `jsconfig.json` (currently `false`) after Phase 3 splits. *(deferred)*

## Phase 3 — Split the god files (incremental, one domain per commit) ✅ complete

Keep `localFirst`'s default-export singleton API stable (router, all views, all sync targets import it) — extract internals by domain into `src/core/`, following the existing mixin pattern:

Done: `src/localFirst.js` 7,111 → **1,391 lines** (constructor/identity/events, update log, job
serialisation + payload persistence, sync wiring). Extracted verbatim into 12 new mixins, one
commit each, lint + full vitest between every extraction: `featureOptionsMixin`,
`storageMixin`, `notificationsMixin`, `rolesMixin`, `jobPartsMixin`, `bikesMixin`,
`customersMixin`, `customerCsvMixin`, `signOffMixin`, `jobsMixin`, `syncSharingMixin`,
`chatMixin`. Audit: all 180 original `LocalFirstCore` methods present exactly once across
core + mixins, no duplicates. Public API (`localFirst` default/named exports) unchanged.

Views/main (same incremental pattern — templates as pure `renderXHtml(ctx)` builders, event
bindings as `bindXEvents(wrapper, ctx)` with getter/setter accessors over closure state;
`viewUtils.js` is now a 9-line barrel re-exporting `views/utils/*`, all 36 exports preserved):

| File | Before → After | Extracted modules |
|---|---|---|
| `src/views/JobsView.js` | 3,625 → 638 | `jobs/createJobFormHtml`, `jobs/dashboardHtml`, `jobs/dashboardEvents`, `jobs/newJobFormEvents`, `jobs/jobsViewHelpers`, `jobs/jobsListEvents`, `jobs/jobsSubscriptions` |
| `src/views/SyncView.js` | 2,269 → 384 | `sync/syncPageHtml`, `sync/recoveryEvents`, `sync/pairedIdentityEvents`, `sync/firestoreEvents`, `sync/backupEvents` |
| `src/views/JobView.js` | 2,262 → 555 | `job/sharedParticipants`, `job/jobDetailHtml`, `job/bindJobDetailEvents` |
| `src/views/viewUtils.js` | 1,088 → 9 (barrel) | `utils/textFormat`, `shopRoutes`, `historyBadges`, `inputDrafts`, `syncHash`, `partPickerHtml`, `geohashMap`, `newJobDraft`, `shopFooter` |
| `src/main.js` | 714 → 107 | `app/appShellHtml`, `app/appHelpers`, `app/publicShops`, `app/chrome`, `app/bootstrap` (`asyncUser` stays in main — it closes over the `app` singleton) |

Verified per extraction (lint + build + vitest) and finally in a real browser:
`e2e-routes-offline` and `e2e-workshop-roles-pwa` PASS (app boots, all routes offline).

`syncMerge.js` (1,596) and `firestoreBookingInbox.js` (1,234) are cohesive — leave unless touched anyway.

Known flakes (pre-existing, both fixed during Phase 3): `chat.spec.js` conversation-deleted
test used a fixed 60ms sleep (now `vi.waitFor`); `deviceSync.spec.js` paired-device-welcome
`vi.waitFor` needed a 10s timeout under parallel load.

## Phase 4 — CSS ✅

- `src/assets/main.css` (3,280 lines) split by its section comments into 20 files under
  `src/assets/css/` (`tokens`, `components`, `header`, `onboarding`, `jobs`, `awaitingParts`,
  `shareDetail`, `bikes`, `partPicker`, `directory`, `shopPages`, `shopFooter`, `panels`,
  `customers`, `invoice`, `pendingApproval`, `checkin`, `signoff`, `notifications`, `chat`);
  `main.css` is now a 21-line `@import` entry preserving the original cascade order
  (verified: concatenated sections sequence-identical to the original file).
- `src/assets/base.css`: removed the unused Vue-template palette (`--vt-c-*`, `--color-*`,
  `--section-gap` — zero usages outside the file; `main.css` defines its own palette and
  overrides body color/background/font). Kept the `*` reset and body typography rules.
  Verified by line-diff (only the palette block missing) + build + `e2e-routes-offline`.

## Phase 5 — Consistency sweeps ✅

- Logging: app `console.*` sites (36 by audit time: 31 warn / 5 error) now route through
  `src/core/logger.js` (forwards args unchanged; single seam for future filtering/prefixing).
  Node-side scripts/functions keep native `console` (reviewed, intentional).
- Rendering audit (77 `innerHTML` assignments): most interpolations already escape via
  `escapeHtml`/`escapeAttr`/`html`` `; fixed the genuine user-data gaps — banner messages
  (`statusBannerMsg`/`statusBanner` in Jobs/Job views, which embed job/customer/shop names)
  and JobView detail fields (`job.name`, customer name/phone, `job.description`, bike
  make/model, log note/status/date, `bikeColor` style attributes) now escape at render sites.
  Internal-constant strings (notification rows — one intentionally contains `<code>` markup —
  option titles) left as-is. Inline `style=`: 425 occurrences are static presentation hints,
  only ~21 are dynamic (all now escapeAttr/sanitized) — wholesale conversion to classes was
  assessed as cosmetic churn with cascade risk, not done.
- `functions/` half-TS/half-JS — finished by Phase 1 deletions.

## Phase 6 — Test files ✅

Split monolith specs by topic with shared fixtures in `testSetup.js` (pure moves, no assertion changes;
verified: concatenated `it` blocks byte-identical to originals, test titles multiset unchanged):
`jobsAndRoles.spec.js` (4,443), `syncAndCrypto.spec.js` (4,101), `partsAndPages.spec.js` (3,446), `publicShops.spec.js` (2,402).

Result — 17 focused files (338–1,182 lines each), each importing only what it uses:
`rolesAndJobs`, `customers`, `sharedJobs`, `optionsAndLan`, `chat` (from jobsAndRoles) ·
`cryptoAndKeys`, `qrAndLan`, `deviceSync`, `cloudSync`, `syncMerge` (from syncAndCrypto) ·
`partsCatalogue`, `customerParts`, `backupAndRouting`, `partsUi` (from partsAndPages) ·
`shopPublishing`, `shopSync`, `shopDiscovery` (from publicShops).

## Phase 7 — Docs ✅

`README.md` trimmed (281 → 216 lines): Features condensed to a summary index linking to the
journey guides (canonical detail), LAN section reduced to run commands + link to `DATA.md` §5
(full Pi/systemd/backup guide lives there), Project Structure updated for the new module layout,
and stale counts corrected (Vitest 22 files/154 tests; E2E 28 emulator + 5 standalone = 33 suites).
MCP section kept (unique to README). Journey/DATA docs unchanged as single sources.

## Deferred: `checkJs`

Measured with a temp config (functions' tsc 5.9, `checkJs: true`, src only):
**1,388 errors** (1,335 × TS2339 property-does-not-exist — the codebase's dynamic JS shapes).
Enabling in `jsconfig.json` now would flood editor diagnostics with no gate benefit (no
typecheck step exists in build/test scripts). Revisit when adding real types/JSDoc to core
modules; consider scoped `checkJs` per-file (`// @ts-check`) starting from `core/` leaves.

---

All phases 0–7 complete. **Suggested order was:** 0 → 1 → 2 → 6 → 3 → 4 → 5 → 7.
