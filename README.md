# Bikefix

> **TL;DR:** Bikefix is an offline-friendly web app for bike repair shops and cyclists. Everything starts on your own phone or computer, and private info is scrambled before it ever leaves your device so even the cloud cannot read it. Customers can find nearby shops, book online, or scan a unique QR code at the front desk when they walk in, then chat with the shop and view their invoice when the bike is ready. Shop owners, receptionists, and mechanics each get their own tailored screen and can sync over the cloud or privately over their own shop Wi-Fi.

A local-first, offline-capable workshop management web app and storefront CMS for **Bikefix**, built with **Vanilla JavaScript**, **Native Browser APIs**, **Vite**, and **Firebase**.

> **Guides & Data Privacy Documentation:**
> - [**Cyclist Journey & Where Your Data Lives (`CUSTOMER_JOURNEY.md`)**](./CUSTOMER_JOURNEY.md) — Step-by-step guide for cyclists covering finding shops, zero-touch encrypted booking, live chat, notifications, optional `/options` reminders & Bike Passport, invoices, bike history, backups, and exactly where your data is stored at each step.
> - [**Bike Shop Owner Journey & Workshop Data Guide (`SHOP_OWNER_JOURNEY.md`)**](./SHOP_OWNER_JOURNEY.md) — Step-by-step guide for bike shops covering setup, parts & customer CSV import, private costs, storefront publishing, Pending Approval inbox, staff roles, optional `/options` workshop tools, cloud/LAN QR syncing, and invoices.
> - [**Technical Data Architecture & Pi Sync Guide (`DATA.md`)**](./DATA.md) — Full breakdown of local storage, AES-256-GCM / ECDH P-256 encryption & ECDSA P-256 signing, Firestore collections (including `shop_bookings` and >1 MiB chunking), sharded sync buckets (`jobs`, `bikes`, `parts`, `pages`), `/options` & `/notifications` state preferences, Raspberry Pi LAN setup, device revocation, and CSV schemas.

---

## Features

### Local-First Workshop Portal & Offline-Ready Routes
All lazy route chunks are precached by `public/sw.js` via build-time `precache-manifest.json` so every route works offline:
- `/` — Public Storefront & Bike Shop Map (plus direct shop routes `/shop/:shopSlug`, `/shop/:shopSlug/book`, `/shop/:shopSlug/checkin`, `/shop/:shopSlug/:pageSlug`, and CMS slugs)
- `/shop/:shopSlug/checkin` *(and `/checkin`)* — Zero-friction **Front-Desk Walk-In Check-In** page (brand-new walk-in cyclists scan the counter QR, enter their name/phone without role onboarding, and claim a live repair ticket for the shop team to fill out)
- `/jobs` *(and role shortcuts `/bike`, `/people`)* — Workshop / Reception / Mechanic / My Bikes dashboard with **Jobs** listed first (above **Bikes**), **Pending Approval** inbox, live search, active status filter tabs (`All`, `Booked`, `ToDo`, `AwaitingParts`, `AwaitingCustomer`, `Ready`, `Collected`), clickable job cards that open directly into `/job/:id`, & pagination
- `/jobs/new` — Dedicated Add / Book a Job URL (supports `?shop=`, `?parts=`, `?make=`, `?model=`, `?dropoff=`, `?notes=`, `?bike=`, `?customer=` deep links)
- `/jobs/:id` *(and `/job/:id`)* — Single repair job detail with E2EE **Job Chat** (and speaker mute toggle) right at the top, status pipeline, inline `+ Add` / `−` weight-sorted category part picker (linking straight to `/parts`), booking confirmation, prominent completed **Invoice** callout, & optional **Activity & Workshop Logs**
- `/jobs/:id/invoice` *(and `/job/:id/invoice`)* — Dedicated printable & read-only Invoice page with VAT, discounts, Paid status, shop billing details & QR code
- `/chat` *(and `/chat/:id`)* — Split-pane direct and shared-job chat threads, including QR/deep-link joins
- `/desk-qr` — Front-desk single-use walk-in tracking QR controls
- `/customers` — Dedicated Customer Directory with indexed fast search (200+ customers), linked bikes/jobs, 42-column multi-bike CSV export & bulk CSV import, & cross-device encrypted sync *(Bike Shop Owner & Receptionist)*
- `/parts` — Dedicated Parts Catalogue, RFC-4180 CSV import/export, weight ordering, part thumbnails, Customer Menu manager & cross-device encrypted sync *(Bike Shop Staff)*
- `/pages` — Dedicated Shop Pages Markdown editor, draft/published toggle, legacy import & public storefront publishing *(Bike Shop Owner)*
- `/profile` *(and `/login`)* — Local role, per-role remembered staff names, shop billing details & UK postcode / OpenStreetMap geohash map pin
- `/options` *(accessible from the Choose Role screen or `/jobs` header)* — Optional role enhancements (bike maintenance reminders, Bike Passport, seasonal tips, repair bundles, bench safety checklist & consumables recall, quick chat templates, Activity & Workshop Logs card toggle, loaner handover tags & desk summary, parts margins, queue load & booking triage). Every option starts **OFF** for a clean minimal UI by default and defaults to **Just this device (`local`)**, with opt-in per-feature **All devices (`sync`)**
- `/notifications` — Browser notification preferences (`Ready`, `Awaiting Cyclist (AwaitingCustomer)`, `Messages`, `Booking Confirmation & Sign-Off`, and bicycle freewheel sound)
- `/sync` — Encrypted Cloud / Local Wi-Fi LAN Sync, QR device pairing, Connected Devices + offline 24-digit Recovery Code revocation & selective JSON backups

### 4 Workshop Roles & Workflows
Click the active role badge in the header to switch roles (each device preserves its own role and display name across sync):
- **Bike Shop Owner (`shop`)**: Full view of all bikes, jobs, Pending Approval bookings, `/customers`, `/parts` (including private wholesale costs & CSV), `/pages` publishing, and device management.
- **Receptionist (`receptionist`)**: Front-desk view prioritizing `Ready` bikes and in-shop status, **Pending Approval** bookings, `/customers` directory & CSV import, walk-in inline customer creation + printable **Tracking QR**, and one-click `Collected` handover.
- **Mechanic (`mechanic`)**: Focused `To-Do` queue with bike-make prioritized part picker, parts/labour logging, status updates, and direct customer E2EE chat.
- **Cyclist (`customer`)**: Tracks personal bikes, optional maintenance reminders/Bike Passport & lifetime service history, discovers verified local shops, sends zero-touch encrypted booking requests, customizes alerts on `/notifications`, tracks live status & chat, and views completed invoices & receipts.

### Zero-Touch Encrypted Booking Inbox & Prominent Invoices
- **Automatic Customer → Shop Delivery (`shop_bookings/{shopId}/requests`)**: When a customer books into a published shop, their browser creates the encrypted `shared_jobs/{docId}` ticket and seals its access credentials with the shop's public **ECDH P-256** booking key (`bookingEncryptionPublicKey`, published in `shop_public/{shopId}`). Offline bookings queue automatically and flush on reconnect.
- **Live Pending Approval Queue, Instant Booking & Accepted Edit-Lock**: Incoming bookings decrypt locally on **Bike Shop Owner** and **Receptionist** devices (using the shop's private booking key synced inside the encrypted workshop vault), play a bicycle freewheel alert sound, and appear in **Pending Approval** with inline confirmed drop-off time + Accept / Reject. Shops can also enable **Instant Booking** on `/options` to publish a signed policy + active date in `shop_public` (and MCP); `onShopBookingRequestCreate` verifies the shop's signed policy and stamps eligible requests so customers receive immediate confirmation even if shop devices are offline, and stamped requests import directly into **Booked** with live **Reschedule** and **Cancel** controls. Once accepted/confirmed, Accept/Reject controls disappear across all roles and the job becomes **shop-editable only** (customer status/parts/edit/log controls and `shared_jobs` writes lock automatically while E2EE **Job Chat** stays wide open); self-booked bikes at your own shop skip Pending Approval automatically.
- **Front-Desk Walk-In Check-In QR (`Desk QR`)**: Bike Shop Owners and Receptionists display a **unique single-use QR code** (`/shop/:shopSlug/checkin?t=dsk_...`, matching ticket `#XXXX`) that automatically rotates after every claimed job. The moment a brand-new walk-in customer scans it (zero role onboarding), their phone immediately claims that exact unique ticket, the front desk computer automatically closes the QR modal and opens that claimed job with **Fill Out Walk-In Job Details** ready, and clicking **Save &amp; Send to To-Do Queue** moves it straight into the Mechanic's `To-Do` queue even with zero parts added yet.
- **Cryptographic Shop Sign-Off & Portable Verified Bike History**: Once a repair is finished, shop staff click **Sign Off &amp; Save to Bike History** to sign a canonical completion snapshot (`job.signOff`) with ECDSA P-256. Sign-off does not lock the job at `Ready` — staff can still add extras to the invoice at collection (e.g. a lock or light), which clears a preliminary sign-off for re-signing with the final total. Marking the job `Collected` signs it off if needed and locks work/parts/details/logs (while keeping `Collected → filed` handover, invoice payment status, and **Job Chat** open), and permanently stamps a cryptographically verified record into `bike.history[]` that stays on the customer's bike forever — even if the old job card is later removed. Owners can also **Export Bike History** to a portable `.json` file (omitting seller phone/email while keeping every shop's **ECDSA P-256** signature intact) and a new owner can click **Import Bike History** to keep the full signed service log for their own records.
- **Streamlined Sharing UI**: Pre-shared online & walk-in check-in bookings omit redundant `Share` buttons on `/jobs` cards and collapse backup share details on `/job/:id`, while reception-created jobs keep the one-click **Tracking QR** (auto-onboarding customers on scan) and local personal customer jobs keep manual **Share**.
- **Prominent Completed Invoices**: Once a job reaches `Ready`, `Collected`, or `filed`, a highlighted **Job Completed — Invoice Ready / Paid** callout banner on `/job/:id` links straight to `/jobs/:id/invoice` (which also displays the shop's sign-off stamp), and clicking anywhere on a job card in `/jobs` opens `/job/:id` cleanly without button clutter.

### Zero-Knowledge Sync, Hybrid LAN + Firebase & Public Storefront
- **AES-256-GCM + ECDSA P-256 Everywhere**: Workshop sync (`workshop_sync/{code}`), shared jobs (`shared_jobs/{docId}`), and job chat (`job_chats/{docId}/messages`) are gzip-compressed, encrypted (`ENC:...`), and ECDSA-signed client-side, with transparent >1 MiB chunking and server-side Cloud Function verification.
- **Hybrid Local LAN + Firebase**: Workshop staff (Owner, Receptionist, Mechanic) can sync 100% privately over their shop's **Local Wi-Fi LAN Sync Server** (storing **zero** `workshop_sync` documents in Firebase) while customers still discover the shop, book in, track repairs, and chat live over Firebase — Receptionist and Mechanic devices automatically register their own ECDSA keys on shared customer jobs using the LAN-synced `editorSecret`.
- **Public Storefront, Customer Menu & Map Listing**: Bike shop owners publish signed-only public data (`shop_public/{shopId}`) containing location, opening hours, Markdown pages, Customer Menu items, and `bookingEncryptionPublicKey` — while internal jobs, bikes, customer PII, draft pages, and wholesale costs stay strictly encrypted. See [DATA.md](./DATA.md) for full details.

---

## Project Structure

```text
bikefixing/
├── CUSTOMER_JOURNEY.md          # Customer step-by-step guide & where customer data lives
├── SHOP_OWNER_JOURNEY.md        # Bike shop owner guide, staff roles & workshop data boundaries
├── DATA.md                      # Data architecture, encryption, sync buckets, LAN Pi & CSV schemas
├── index.html                   # App entry HTML
├── firestore.rules              # Firestore zero-knowledge & ECDSA security rules
├── firebase.json                # Firebase Hosting, Firestore, Storage & Functions config
├── vite.config.js               # Vite build + precache-manifest plugin
├── public/
│   ├── manifest.webmanifest     # PWA manifest
│   ├── sw.js                    # Offline service worker (precaches all lazy chunks)
│   └── parts-template.csv       # Header-only Parts CSV template (with Visible to Customer)
├── scripts/
│   ├── bump-version.js          # Semantic version bumper (npm run bump)
│   ├── deploy.js                # Lint, build, Vitest, Playwright E2E, Git & Firebase release pipeline
│   ├── lan-sync-server.js       # Zero-dependency local Wi-Fi sync relay (no internet needed for local sync)
│   └── mcp-public-server.mjs    # Read-only stdio MCP bridge for public bike shop discovery
├── src/
│   ├── localFirst.js            # Core local-first state store, jobs/bikes/customers & sync wiring
│   ├── crypto.js                # Web Crypto helpers (AES-256-GCM, ECDSA P-256, ECDH P-256, SHA-256)
│   ├── qr.js                    # Offline ISO/IEC 18004 SVG QR generator
│   ├── markdown.js              # XSS-safe Markdown renderer & HTML-to-Markdown converter
│   ├── imageProcessor.js        # Client-side crop/focal-point & 3-tier progressive image processor
│   ├── partPicker.js            # Collapsible category tree & bike-make prioritized part search
│   ├── postcodeLookup.js        # Layered UK postcode / area -> 8-char geohash lookup
│   ├── conflictPrompt.js        # Multi-device sync conflict resolution UI
│   ├── simpleIDB.js             # IndexedDB wrapper for spillover storage & public caches
│   ├── main.js                  # App bootstrap, PWA install prompt & live sync startup
│   ├── router/index.js          # Client-side SPA router & route guards
│   ├── core/                    # Modular state schema, sync merge, pricing, mixins & constants
│   ├── sync/                    # Firestore backup, chunking, shared jobs, chat, booking inbox & LAN target
│   ├── views/
│   │   ├── HomeView.js          # Public storefront, Leaflet map & customer location finder
│   │   ├── JobsView.js          # Workshop / Reception / Mechanic / Customer dashboard
│   │   ├── JobView.js           # Single job detail, booking approval, invoice callout & E2EE chat
│   │   ├── InvoiceView.js       # Dedicated printable & customer read-only invoice page
│   │   ├── CheckInView.js       # Zero-friction /shop/:slug/checkin walk-in customer check-in
│   │   ├── ChatView.js          # Split-pane direct and shared-job E2EE chat threads
│   │   ├── CustomersView.js     # Dedicated /customers directory & CSV import page
│   │   ├── LoginView.js         # /profile & /login role, staff names & map pin settings
│   │   ├── OptionsView.js       # /options optional role enhancements & per-feature device sync
│   │   ├── NotificationsView.js # /notifications browser alert & freewheel sound preferences
│   │   ├── SyncView.js          # Cloud / LAN sync, QR pairing, Connected Devices & backups
│   │   ├── RoleOnboarding.js    # First-visit role, /options shortcut & shop setup flow
│   │   ├── printTicket.js       # Printable workshop bike tag & customer receipt
│   │   └── jobs/                # PendingBookingsPanel, DeskCheckInModal, CustomersPanel,
│   │                            # PartsCataloguePanel, BikesPanel, PagesManagerPanel,
│   │                            # RoleExtrasPanel, ShareModal
│   └── __tests__/               # Vitest unit & DOM integration test suite (5 files, 123 tests)
│       ├── jobsAndRoles.spec.js
│       ├── partsAndPages.spec.js
│       ├── publicShops.spec.js
│       ├── syncAndCrypto.spec.js
│       └── postcodeLookup.spec.js
├── tests/                       # Playwright + Emulator E2E suites (25 emulator + 3 standalone = 28 suites)
│   ├── run-e2e-emulator.mjs     # Unified E2E runner (--watch, --headed, --only, --list)
│   ├── e2e-helpers.mjs          # Preview server, emulator helpers & 2x2 watch window tiling
│   ├── e2e-booking-inbox-emulator.mjs
│   ├── e2e-walkin-desk-checkin-emulator.mjs # Street-to-fixed walk-in Desk QR check-in flow
│   ├── e2e-job-lifecycle-chat-emulator.mjs
│   ├── e2e-job-lifecycle-lan-emulator.mjs   # 4-device hybrid LAN + Firebase lifecycle test
│   └── ...                      # 24 additional cloud, LAN, parts/customers sync, options, security, PWA, offline & MCP suites
└── functions/                   # Firebase Cloud Functions (TypeScript: ECDSA guards, bookings & MCP)
```

---

## Scripts

```sh
# Install dependencies
npm install

# Development server
npm run dev

# Production build (dist/)
npm run build

# Lint source files
npm run lint

# Local Wi-Fi sync server (sync local workshop devices with no internet needed)
npm run lan-sync

# Public Storefront MCP stdio bridge
npm run mcp:public

# Unit & DOM integration tests (Vitest — 5 files, 123 tests)
npx vitest run
npm run test:unit

# Full Playwright E2E suite (25 Firestore + Functions emulator suites + 4 standalone = 29 suites)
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

# Full production pre-flight (ESLint + build web + functions + Vitest + all 28 E2E suites)
npm run test:production

# Version bump & full release pipeline (lint, build, Vitest, E2E, git push, Firebase deploy)
npm run bump -- bugfix
npm run deploy -- bugfix
```

---

## Local Wi-Fi Sync Server (Sync Local Devices With No Internet Needed)

Bike shops can sync reception PCs, owner laptops, and mechanic tablets over their **local shop Wi-Fi** with **no internet connection needed** for device-to-device syncing—keeping private workshop data inside the shop rather than sending it to Firebase/Firestore. The local server is **zero-knowledge** (it only stores and relays AES-256-GCM `ENC:...` encrypted payloads split into 4 separate buckets — `jobs`, `bikes`, `parts`, and `pages` — so blobs stay small even with 800+ parts and images), verifies **ECDSA P-256 public-key signatures** on every write (rejecting unsigned, tampered, or revoked devices with `401`/`403`), and has **zero external npm dependencies**.

> **When you still need the internet:** Local device syncing over your shop Wi-Fi works completely offline from the outside internet. However, you will still need an internet connection if you want to use online features like Cloud Sync, publishing your public storefront & Customer Menu, receiving online cyclist bookings, or chatting live with cyclists. You can also use both together: run staff syncing (Owner, Receptionist, Mechanic) privately over your shop Wi-Fi while online cyclist bookings and chat run over Firebase (`npm run test:e2e:lifecycleLAN` demonstrates all 4 roles together).

### 1. Prerequisites
- Any always-on computer on the bike shop's Wi-Fi (reception PC/Mac or a Raspberry Pi).
- **Node.js 18+** installed (`node -v` to check; download from [nodejs.org](https://nodejs.org)).

### 2. Install & Run

**Option A — From this repository:**
```sh
git clone <your-repo-url>
cd bikefixing
npm run lan-sync
```

**Option B — Standalone single file (no `npm install` needed):**
Copy `scripts/lan-sync-server.js` onto the shop PC or Raspberry Pi and run:
```sh
node lan-sync-server.js
```

When started, the server prints its local Wi-Fi address:
```text
Bikefix Local LAN Sync Server running (Zero-Knowledge ENC: only)
  Local:   http://localhost:8787
  Wi-Fi:   http://192.168.1.50:8787
  Storage: /path/to/.workshop-sync-data.json
```

**Optional Environment Variables:**
- `PORT` — Port to listen on (default: `8787`).
- `LAN_SYNC_DATA_FILE` — Path where encrypted channel blobs are persisted across reboots (default: `.workshop-sync-data.json` in the current directory).
- `LAN_SYNC_MAX_BODY_BYTES` — Optional max request body limit in bytes for large workshops.

```sh
PORT=9000 LAN_SYNC_DATA_FILE=/var/lib/bikefix/sync.json node scripts/lan-sync-server.js
```

### 3. Connect Your Workshop Devices
1. Open Bikefix on your primary workshop device and go to **Data Sync** (`/sync`).
2. Enter and save a **Master Encryption Passphrase** and note your **Sync Channel Code**.
3. Under **Local Wi-Fi Sync (No Cloud / No Firebase)**, enter the Wi-Fi URL printed by the server (e.g. `http://192.168.1.50:8787`) and click **Save & Test LAN**. *(Leave Cloud Sync unchecked to keep all private workshop buckets 100% on LAN.)*
4. To add reception PCs or mechanic tablets, enable **Pair Another Device** and scan the generated **QR code** (it automatically configures the Passphrase, Sync Code, LAN Server URL, and owner-signed pairing proof in one scan without enabling cloud workshop sync).

### 4. Auto-Start on Boot (Linux / Raspberry Pi)
Create `/etc/systemd/system/bikefix-lan-sync.service`:
```ini
[Unit]
Description=Bikefix Local LAN Sync Server
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/pi/bikefixing
ExecStart=/usr/bin/node /home/pi/bikefixing/scripts/lan-sync-server.js
Restart=always
Environment=PORT=8787

[Install]
WantedBy=multi-user.target
```
Then enable and start it:
```sh
sudo systemctl daemon-reload
sudo systemctl enable --now bikefix-lan-sync
```

> **Tip (HTTPS / Mixed Content):** If you load Bikefix from an `https://` domain rather than `http://localhost`, browsers may block `http://192.168.x.x` requests. Put a local HTTPS reverse proxy (such as [Caddy](https://caddyserver.com) or Tailscale HTTPS) in front of port `8787`, or serve the built app locally on the same LAN host.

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
