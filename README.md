# Bikefix

> **TL;DR:** Bikefix is an offline-friendly web app for bike repair shops and cyclists. Everything starts on your own phone or computer, and private info is scrambled before it ever leaves your device so even the cloud cannot read it. Customers can find nearby shops, book online, or scan a unique QR code at the front desk when they walk in, then chat with the shop and view their invoice when the bike is ready. Shop owners, receptionists, and mechanics each get their own tailored screen and can sync over the cloud or privately over their own shop Wi-Fi.

A local-first, offline-capable workshop management web app and storefront CMS for **Bikefix**, built with **Vanilla JavaScript**, **Native Browser APIs**, **Vite**, and **Firebase**.

> **Guides & Data Privacy Documentation:**
> - [**Cyclist Journey & Where Your Data Lives (`CUSTOMER_JOURNEY.md`)**](./CUSTOMER_JOURNEY.md) — Step-by-step guide for cyclists covering finding shops, zero-touch encrypted booking, live chat, notifications, optional `/options` reminders & Bike Passport, invoices, bike history, backups, and exactly where your data is stored at each step.
> - [**Bike Shop Owner Journey & Workshop Data Guide (`SHOP_OWNER_JOURNEY.md`)**](./SHOP_OWNER_JOURNEY.md) — Step-by-step guide for bike shops covering setup, parts & customer CSV import, private costs, storefront publishing, Pending Approval inbox, staff roles, optional `/options` workshop tools, cloud/LAN QR syncing, and invoices.
> - [**Technical Data Architecture & Pi Sync Guide (`DATA.md`)**](./DATA.md) — Full breakdown of local storage, AES-256-GCM / ECDH P-256 encryption & ECDSA P-256 signing, Firestore collections (including `shop_bookings` and >1 MiB chunking), sharded sync buckets (`jobs`, `bikes`, `parts`, `pages`), `/options` & `/notifications` state preferences, Raspberry Pi LAN setup, device revocation, and CSV schemas.

---

## Features (summary — see the guides above for the full step-by-step detail)

### Offline-ready routes
All lazy route chunks are precached by `public/sw.js` via the build-time `precache-manifest.json`, so every route works offline:
- `/` — Public Storefront & Bike Shop Map (plus `/shop/:shopSlug`, `/book`, `/checkin`, `/:pageSlug` CMS routes)
- `/shop/:shopSlug/checkin` *(and `/checkin`)* — front-desk walk-in check-in: scan counter QR, enter name/phone (no onboarding), claim a live repair ticket
- `/jobs` *(+ `/bike`, `/people` shortcuts)* — role dashboard: Jobs first, **Pending Approval** inbox, live search, status filter tabs, pagination
- `/jobs/new` — add/book a job (`?shop=`, `?parts=`, `?make=`, `?model=`, `?dropoff=`, `?notes=`, `?bike=`, `?customer=` deep links)
- `/jobs/:id` *(and `/job/:id`)* — job detail: E2EE Job Chat, status pipeline, part picker, booking confirmation, invoice callout, workshop logs
- `/jobs/:id/invoice` *(and `/job/:id/invoice`)* — printable invoice (VAT, discounts, Paid status, billing details, QR)
- `/chat` *(and `/chat/:id`)* — split-pane direct and shared-job chat threads (QR/deep-link joins)
- `/desk-qr` — front-desk single-use walk-in tracking QR controls
- `/customers` — indexed Customer Directory, linked bikes/jobs, 42-column multi-bike CSV export/import *(Owner & Receptionist)*
- `/parts` — Parts Catalogue, RFC-4180 CSV import/export, weight ordering, thumbnails, Customer Menu *(Staff)*
- `/pages` — Shop Pages Markdown editor, draft/published toggle, public publishing *(Owner)*
- `/profile` *(and `/login`)* — role, staff names, shop billing details, UK postcode/geohash map pin
- `/options` — optional role enhancements (reminders, Bike Passport, bundles, bench checklist, triage…); all start **OFF** and **local-only**, opt-in per feature to sync
- `/notifications` — browser notification preferences + freewheel sound
- `/sync` — encrypted Cloud/LAN sync, QR pairing, Connected Devices + Recovery Code revocation, selective backups

### Booking, sign-off & invoices
Customer bookings into published shops are sealed to the shop's ECDH P-256 booking key and land in **Pending Approval** (or auto-accept with **Instant Booking**); walk-ins claim a rotating Desk QR ticket. Accepted jobs lock for customers (chat stays open). Shops **sign off** completed jobs with ECDSA P-256 — preliminary sign-off at `Ready` can be re-signed at `Collected` after collection-time extras — stamping a permanent verified record into the bike's history (exportable/importable without seller PII). Invoices become prominent at `Ready`/`Collected`/`filed`.

### Sync & privacy
Workshop sync, shared jobs and chat are gzip-compressed, AES-256-GCM encrypted (`ENC:...`) and ECDSA-signed client-side, with >1 MiB chunking. Staff can sync privately over the shop's **Local Wi-Fi LAN server** (zero `workshop_sync` documents in Firebase) while customers still use Firebase for discovery/booking/chat. Shops publish signed-only public data (`shop_public`) — internal jobs, bikes, customer PII, drafts and wholesale costs never leave encrypted storage. See [DATA.md](./DATA.md).

---

## Project Structure

```text
bikefixing/
├── CUSTOMER_JOURNEY.md          # Cyclist guide & where customer data lives
├── SHOP_OWNER_JOURNEY.md        # Shop-owner guide, staff roles & data boundaries
├── DATA.md                      # Data architecture, encryption, sync buckets, LAN Pi & CSV schemas
├── CLEANUP_PLAN.md              # Code-cleanup plan & status
├── index.html                   # App entry HTML
├── firestore.rules              # Firestore zero-knowledge & ECDSA security rules
├── firebase.json                # Firebase Hosting, Firestore, Storage & Functions config
├── vite.config.js               # Vite build + precache-manifest plugin
├── public/
│   ├── manifest.webmanifest     # PWA manifest
│   ├── sw.js                    # Offline service worker (precaches all lazy chunks)
│   └── parts-template.csv       # Header-only Parts CSV template (with Visible to Customer)
├── scripts/
│   ├── build-i18n.js            # Compiles src/i18n/translations.csv into per-language JSON bundles
│   ├── bump-version.js          # Semantic version bumper (npm run bump)
│   ├── deploy.js                # Lint, build, Vitest, Playwright E2E, Git & Firebase release pipeline
│   ├── lan-sync-server.js       # Zero-dependency local Wi-Fi sync relay (no internet needed for local sync)
│   └── mcp-public-server.mjs    # Read-only stdio MCP bridge for public bike shop discovery
├── src/
│   ├── main.js                  # Entry: app singleton, asyncUser, mount() delegating to src/app/
│   ├── app/                     # Shell HTML, chrome (header/nav/context menu), bootstrap, public shops
│   ├── localFirst.js            # Core state store orchestrator (persistence, payloads, sync wiring)
│   ├── crypto.js                # Web Crypto helpers (AES-256-GCM, ECDSA P-256, ECDH P-256, SHA-256)
│   ├── qr.js                    # Offline ISO/IEC 18004 SVG QR generator
│   ├── markdown.js              # XSS-safe Markdown renderer & HTML-to-Markdown converter
│   ├── imageProcessor.js        # Client-side crop/focal-point & 3-tier progressive image processor
│   ├── partPicker.js            # Collapsible category tree & bike-make prioritized part search
│   ├── postcodeLookup.js        # Layered UK postcode / area -> 8-char geohash lookup
│   ├── conflictPrompt.js        # Multi-device sync conflict resolution UI
│   ├── simpleIDB.js             # IndexedDB wrapper for spillover storage & public caches
│   ├── router/index.js          # Client-side SPA router & route guards
│   ├── i18n/                    # UI translations (translations.csv, runtime t()/tn(), compiled locales/*.json)
│   ├── core/                    # State schema, sync merge, pricing, geo, constants, logger & domain mixins
│   │                            #   (storage, notifications, roles, jobs, bikes, customers, sign-off, chat, …)
│   ├── sync/                    # Firestore backup, chunking, shared jobs, chat, booking inbox & LAN target
│   ├── views/
│   │   ├── HomeView.js          # Public storefront, Leaflet map & customer location finder
│   │   ├── JobsView.js          # Dashboard orchestrator (state, render, wiring)
│   │   ├── JobView.js           # Job detail orchestrator (state, chat/voice wiring)
│   │   ├── InvoiceView.js       # Dedicated printable & customer read-only invoice page
│   │   ├── CheckInView.js       # Zero-friction /shop/:slug/checkin walk-in customer check-in
│   │   ├── ChatView.js          # Split-pane direct and shared-job E2EE chat threads
│   │   ├── CustomersView.js     # Dedicated /customers directory & CSV import page
│   │   ├── LoginView.js         # /profile & /login role, staff names & map pin settings
│   │   ├── OptionsView.js       # /options optional role enhancements & per-feature device sync
│   │   ├── NotificationsView.js # /notifications browser alert & freewheel sound preferences
│   │   ├── SyncView.js          # Sync orchestrator (state, helpers, render wiring)
│   │   ├── RoleOnboarding.js    # First-visit role, /options shortcut & shop setup flow
│   │   ├── printTicket.js       # Printable workshop bike tag & customer receipt
│   │   ├── viewUtils.js         # Barrel re-exporting views/utils/* (escape/format/routing/drafts/…)
│   │   ├── jobs/                # JobsView panels, templates & event bindings (dashboard, create-job form, …)
│   │   ├── job/                 # JobView detail template & bindings, shared-job participants
│   │   ├── sync/                # SyncView page template & bindings (recovery, Firestore/LAN, backup)
│   │   ├── chat/                # Chat helpers & voice recorder
│   │   └── utils/               # textFormat, shopRoutes, historyBadges, inputDrafts, syncHash,
│   │                            # partPickerHtml, geohashMap, newJobDraft, shopFooter
│   └── __tests__/               # Vitest unit & DOM integration tests (22 files, 154 tests:
│       │                        # roles/jobs, customers, shared jobs, chat, crypto/keys, QR/LAN,
│       │                        # device/cloud sync, sync merge, parts, pages, shops, navigation, …)
│       └── testSetup.js         # Shared test fixtures (resetTestEnv, context-menu app factory)
├── tests/                       # Playwright + Emulator E2E suites (28 emulator + 5 standalone = 33 suites)
│   ├── run-e2e-emulator.mjs     # Unified E2E runner (--watch, --headed, --only, --list)
│   ├── e2e-helpers.mjs          # Preview server, emulator helpers & 2x2 watch window tiling
│   ├── e2e-booking-inbox-emulator.mjs
│   ├── e2e-walkin-desk-checkin-emulator.mjs # Street-to-fixed walk-in Desk QR check-in flow
│   ├── e2e-job-lifecycle-chat-emulator.mjs
│   ├── e2e-job-lifecycle-lan-emulator.mjs   # 4-device hybrid LAN + Firebase lifecycle test
│   └── ...                      # 29 additional cloud, LAN, sync, options, security, PWA, offline & MCP suites
└── functions/                   # Firebase Cloud Functions (TypeScript: ECDSA guards, bookings & MCP)
```

---

## Scripts

```sh
# Install dependencies
npm install

# Development server
npm run dev

# Compile translations CSV -> src/i18n/locales/*.json (also runs automatically in npm run build)
npm run build:i18n

# Production build (dist/)
npm run build

# Lint source files
npm run lint

# Local Wi-Fi sync server (sync local workshop devices with no internet needed)
npm run lan-sync

# Public Storefront MCP stdio bridge
npm run mcp:public

# Unit & DOM integration tests (Vitest — 22 files, 154 tests)
npx vitest run
npm run test:unit

# Full Playwright E2E suite (28 Firestore + Functions emulator suites + 5 standalone = 33 suites)
npm run test:e2e:emulator

# Local job capacity benchmark (stops at first reload over 5 seconds; slow timings are reported, not failed)
npm run test:e2e:emulator -- --only=job-capacity --suite-timeout=600000
# Optional: set tested volumes and machine-specific timing targets (reported only; excludes cloud/LAN sync)
JOB_CAPACITY_COUNTS=500,1000,2500,5000,10000,20000,40000 JOB_CAPACITY_MAX_PERSIST_MS=5000 JOB_CAPACITY_MAX_RELOAD_MS=5000 JOB_CAPACITY_MAX_SEARCH_MS=1000 JOB_CAPACITY_MAX_EDIT_SAVE_MS=5000 npm run test:e2e:emulator -- --only=job-capacity --suite-timeout=600000

# Watch or run targeted E2E suites in visible tiled browser windows
npm run test:e2e:lifecycle      # 2-window full Firebase job lifecycle & chat test
npm run test:e2e:lifecycleLAN   # 4-window 2x2 hybrid LAN (Owner/Reception/Mechanic) + Firebase (Cyclist) test
npm run test:e2e:walkin         # 3-window street-to-fixed Walk-In Desk QR check-in test
npm run test:e2e:three-devices  # 3-device desk + mechanic + cyclist simultaneous puncture test
npm run test:e2e:cross-browser  # Cross-browser sync & multi-device backup suites
npm run test:e2e:options        # /options 13 role tools & local/sync device isolation test
npm run test:e2e:six-shops      # 6 shops map & nearest-3 distance selector test
npm run test:e2e:watch -- <filter>

# Cloud Functions security suite only
npm run test:functions:emulator

# Full production pre-flight (ESLint + build web + functions + Vitest + all 33 E2E suites)
npm run test:production

# Version bump & full release pipeline (lint, build, Vitest, E2E, git push, Firebase deploy)
npm run bump -- bugfix
npm run deploy -- bugfix
```

---

## Local Wi-Fi Sync Server (no internet needed for device sync)

Bike shops can sync reception PCs, owner laptops and mechanic tablets over their **local shop Wi-Fi** with no outside internet — the server is zero-knowledge (stores/relays only AES-256-GCM `ENC:...` payloads in 4 buckets: `jobs`, `bikes`, `parts`, `pages`), verifies ECDSA P-256 signatures on every write, and has zero npm dependencies. Customer discovery/booking/chat still use Firebase, so the studio gets private staff sync plus online cyclist features at once.

Run it from this repo, or copy the single file to any always-on shop PC / Raspberry Pi on the same Wi-Fi:

```sh
npm run lan-sync                              # from this repository
node scripts/lan-sync-server.js               # standalone single file (no npm install needed)
PORT=9000 LAN_SYNC_DATA_FILE=/var/lib/bikefix/sync.json node scripts/lan-sync-server.js  # optional env overrides
```

On startup it prints its Wi-Fi URL (default port `8787`). Then on each workshop device open **Data Sync** (`/sync`), save the Master Passphrase + Sync Channel Code, enter the LAN URL under **Local Wi-Fi Sync** and **Save & Test LAN**; pair extra devices with the QR code there. Full Raspberry Pi setup (prerequisites, `systemd` auto-start, HTTPS/mixed-content notes, pairing details, nightly backups) is in [DATA.md §5](./DATA.md).

---

## Public Storefront MCP Server (AI Assistants)

Bikefix exposes a **read-only, zero-knowledge, ECDSA-verified Model Context Protocol (MCP)** server for public bike shop discovery and Customer Menu lookup. Every shop, Customer Menu part, and storefront page is cryptographically verified via ECDSA P-256 before being returned, and internal workshop jobs, bikes, customer PII, and private costs/suppliers are never exposed.

- **Hosted Streamable HTTP endpoint:** `https://bikefix.co.uk/mcp` (backed by Cloud Function `mcpPublic` in `europe-west2`)
- **Local `stdio` CLI bridge:** `npm run mcp:public` (`scripts/mcp-public-server.mjs`, configurable via `BIKEFIX_MCP_URL`)

### Available MCP Tools & Resources
- **Tools:** `find_bike_shops`, `get_shop_customer_menu`, `get_shop_details`, `search_services_nearby`, `create_booking_link`
- **Resources:** `bikefix://shops`, `bikefix://shops/{shopId}`, `bikefix://shops/{shopId}/menu`

### Example MCP Client Configuration (`stdio`)
```json
{
  "mcpServers": {
    "bikefix": {
      "command": "node",
      "args": ["/path/to/bikefixing/scripts/mcp-public-server.mjs"],
      "env": {
        "BIKEFIX_MCP_URL": "https://bikefix.co.uk/mcp"
      }
    }
  }
}
```

---

## Translations & Adding New Languages

Bikefix supports multiple UI languages (currently **English** `en` and **Polish** `pl`) using a single spreadsheet-friendly CSV source compiled into lazy-loaded per-language JSON bundles at build time. Users can switch languages on the **Role Onboarding** screen or in **Options** (`/options`); the choice is stored per device in `localStorage` (`bikefix_language`), and any missing key falls back to English automatically.

### How to add a new language

1. **Add a column to `src/i18n/translations.csv`**
   - Open `src/i18n/translations.csv` in a text editor or spreadsheet app (save as **UTF-8 CSV**).
   - Add the new ISO 639-1 language code to the header row (e.g. `key,en,pl,de`) and fill in translations in that column.
   - Wrap values containing commas or quotes in double quotes (`"..."`, escaping inner quotes as `""`).
   - Keep `{{variable}}` placeholders intact (e.g. `{{shopName}}`, `{{count}}`) — the build script rejects unknown or mistyped placeholders.
   - For pluralized keys (`.one`, `.few`, `.many`, `.other`), `tn()` uses the browser's `Intl.PluralRules` for the active locale, so provide the forms required by your target language (or `.one` and `.other` for languages like German/Spanish/French).

2. **Compile the CSV to JSON**
   ```sh
   npm run build:i18n
   ```
   This validates duplicate keys and placeholders and generates `src/i18n/locales/<lang>.json` (e.g. `src/i18n/locales/de.json`). Missing cells emit a warning and fall back to English at runtime.

3. **Register the language in `src/i18n/index.js`**
   Add an entry to `SUPPORTED_LOCALES` and a lazy loader to `LOCALE_LOADERS`:
   ```js
   export const SUPPORTED_LOCALES = Object.freeze([
     { code: 'en', label: 'English' },
     { code: 'pl', label: 'Polski' },
     { code: 'de', label: 'Deutsch' }
   ])

   const LOCALE_LOADERS = {
     en: async () => enMessages,
     pl: () => import('./locales/pl.json').then((m) => m.default || m),
     de: () => import('./locales/de.json').then((m) => m.default || m)
   }
   ```

4. **Verify**
   ```sh
   npm run build
   npx vitest run src/__tests__/i18n.spec.js
   ```
   Vite automatically code-splits the new locale JSON into its own lazy chunk and adds it to `precache-manifest.json` so it works offline.

---

## Bike Shop Directory Shards

Nearby non-Bikefix bike shops are stored in geohash-3 `.tsv` shards under `public/directory/` (indexed by `public/directory/index.json`) so clients only download shops near their location instead of a single nationwide list. Each row holds `<geohash>\t<name>\t<phone>\t<openingHours>\t<website>`.

You can re-run the full UK refresh + OpenStreetMap enrichment anytime with:

```sh
node scripts/fetch-uk-bike-shops.mjs && node scripts/build-shop-directory.mjs --enrich-osm-country=GB
```

Or add another country's bike shops directly from OSM (with phone, opening hours, and website included) via:

```sh
node scripts/build-shop-directory.mjs --osm-country=PL
```
