# Bikefix

A local-first, offline-capable workshop management web app and CMS for **Bikefix**, built with **Vanilla JavaScript**, **Native Browser APIs**, **Vite**, and **Firebase**.

> **Guides & Data Privacy Documentation:**
> - [**Customer Journey & Where Your Data Lives (`CUSTOMER_JOURNEY.md`)**](./CUSTOMER_JOURNEY.md) — Step-by-step guide for cyclists covering finding shops, booking repairs, live chat, bike history, backups, and exactly where your data is stored at each step.
> - [**Bike Shop Owner Journey & Workshop Data Guide (`SHOP_OWNER_JOURNEY.md`)**](./SHOP_OWNER_JOURNEY.md) — Step-by-step guide for bike shops covering setup, parts/CSV & private costs, storefront publishing, staff roles, cloud/LAN QR syncing, and backups.
> - [**Technical Data Architecture & Pi Sync Guide (`DATA.md`)**](./DATA.md) — Full breakdown of local storage, AES-256-GCM encryption & ECDSA signing, Firestore collections, sharded sync buckets (`jobs`, `bikes`, `parts`, `pages`), Raspberry Pi LAN setup, and the Parts CSV schema.

---

## Features

### Local-First Workshop Portal (`/jobs`, `/jobs/new`, `/jobs/:id`, `/parts`, `/pages`, `/profile`, `/sync`)
- **Dedicated Offline-Ready URLs** (all lazy route chunks are precached by `public/sw.js` via build-time `precache-manifest.json`):
  - `/` — Public Storefront & Bike Shop Map (plus dynamic shop/CMS slugs like `/repairs`, `/servicing`, `/contact`)
  - `/jobs` — Workshop / Reception / Mechanic / My Bikes dashboard
  - `/jobs/new` — Dedicated Add / Book a Job URL (supports `?shop=`, `?parts=`, `?make=`, `?model=`, `?dropoff=`, `?notes=`, `?bike=` deep links)
  - `/jobs/:id` *(and `/job/:id`)* — Single repair job detail, parts/labour, booking confirmation & E2EE chat
  - `/parts` — Dedicated Parts Catalogue, CSV Import & Customer Menu manager *(bike shop staff)*
  - `/pages` — Dedicated Shop Pages Markdown editor, legacy import & public storefront publishing *(bike shop owner)*
  - `/profile` *(and `/login`)* — Local role, contact info & shop geohash map pin
  - `/sync` — Encrypted Cloud / Local Wi-Fi LAN Sync, QR device pairing & JSON backups
  - `/pages/create` & `/pages/edit/:id` *(and `/create`, `/edit/:id`)* — Legacy CMS page creator & editor
- **Zero-Login Local Storage with Auto-IndexedDB Migration**: Works 100% locally in `localStorage` and automatically migrates to IndexedDB when storage approaches quota limits or throws `QuotaExceededError`.
- **4 Workshop Roles** (click the active role badge in the header to switch roles):
  - **Bike Shop Owner**: Full view of all bikes, workshop jobs, parts, and sharing.
  - **Mechanic**: Focused `To-Do` queue with parts/labour logging and status updates.
  - **Receptionist**: Front-desk view prioritizing `Ready` bikes and in-shop status, with **Customer Name** and **Phone Number** at the top of the Add Job form and one-click `Collected` handover.
  - **Customer**: Tracks personal bikes, service history, and shared workshop jobs.
- **Reusable Bikes, Phone Linking & History**: Bikes are stored separately from jobs with owner name, phone number, colour, notes, and full service history. Marking a job `Ready` or `Collected` automatically links the bicycle's phone number onto the job.
- **Parts, CSV Import & Live Search** *(Bike Shop Staff)*: Manage shop parts/services with item price, labour price, and cost; bulk-import RFC-4180 CSVs (`Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,...`); and filter parts in real time by name, make, category, or supplier part number.
- **Inline Editing**: Bikes, parts, and jobs are all editable inline directly from `/jobs`.

### Zero-Knowledge Sharing, Chat & Multi-Device Sync (`/sync`)
- **AES-256-GCM + ECDSA P-256 Shared Jobs**: Shared jobs (including linked bike history) are encrypted client-side (`ENC:...`) and signed before syncing to Firestore (`/shared_jobs/{docId}` & `/job_chats/{docId}/messages`). Read-only links (`ro=1`) and co-editor invite tokens (`/job_invites/{token}`) are cryptographically enforced.
- **Content-Hash Sync & Cross-Key Notifications**: Shared jobs use the local copy until real content changes (ignoring timestamp/signature-only updates) and trigger notifications (with pluggable SMS/MMS transport adapters) only when messages arrive from a different public key.
- **Multi-Device Sync & QR Pairing**: Pair personal devices via Master Passphrase, Sync Channel Code, and offline SVG QR codes (`#sync?code=...&pass=...`) backed by encrypted sharded `/workshop_sync/{code}` buckets (`jobs`, `bikes`, `parts`, `pages`) on Firestore or the local LAN server with deletion tombstone propagation.
- **Public Storefront, Customer Menu & Map Listing**: Bike shop owners publish signed-only public data (`shop_public/{shopId}`) containing location, opening hours, Markdown pages, and **Customer Menu** items — while internal jobs, bikes, customer PII, and wholesale costs stay strictly encrypted. See [DATA.md](./DATA.md) for full details.

### Content & Page Management (CMS)
- **Dynamic CMS Pages (`/`, `/:slug`, `/create`, `/edit/:id`)**: Loads published pages from Firestore (`anywhere`), with in-place editing, live HTML preview, native `<dialog>` image uploads to Firebase Storage, and Typesense instant search.

---

## Project Structure

```text
bikefixing/
├── CUSTOMER_JOURNEY.md         # Customer step-by-step guide & where customer data lives
├── SHOP_OWNER_JOURNEY.md       # Bike shop owner guide, staff roles & workshop data boundaries
├── DATA.md                     # Data architecture, encryption, sync buckets & CSV schema
├── index.html                  # App entry HTML
├── public/
│   └── parts-template.csv      # Header-only Parts CSV template (with Visible to Customer)
├── vite.config.js              # Vite configuration
├── bump-version.js             # Semantic version bumper (npm run bump)
├── deploy.js                   # Build, Vitest, Playwright E2E, Git & Firebase release pipeline
├── firebase.json               # Firebase Hosting, Firestore, Storage & Functions config
├── scripts/
│   └── lan-sync-server.js      # Zero-dependency local Wi-Fi sync relay (no Firebase needed)
├── src/
│   ├── localFirst.js           # Local-first engine, E2EE/ECDSA crypto, CSV importer & sync
│   ├── crypto.js               # Web Crypto helpers (ECDSA P-256 & SHA-256)
│   ├── qr.js                   # Offline SVG QR generator for device pairing
│   ├── main.js                 # App initialization & Firebase setup
│   ├── views/
│   │   ├── JobsView.js         # Roles, Bikes, Parts (CSV + Search), Jobs & Inline Editing
│   │   ├── JobView.js          # Single job detail, parts/labour, bike history & E2EE chat
│   │   ├── LoginView.js        # Local identity, Master Passphrase, QR sync & backup
│   │   ├── HomeView.js         # Home & dynamic CMS renderer
│   │   ├── EditView.js         # CMS page editor
│   │   └── CreateView.js       # CMS page creator
│   └── __tests__/
│       └── localFirst.spec.js  # Vitest unit & DOM integration test suite (28 tests)
├── tests/                      # Playwright + Local Firestore Emulator E2E test suites
│   ├── e2e-helpers.mjs
│   ├── e2e-customer-share-emulator.mjs
│   ├── e2e-share-roundtrip-emulator.mjs
│   ├── e2e-multi-device-sync-emulator.mjs
│   ├── e2e-encrypted-chat-emulator.mjs
│   └── e2e-security-privacy-emulator.mjs
└── functions/                  # Firebase Cloud Functions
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

# Local Wi-Fi sync server (no Firebase/cloud required)
npm run lan-sync

# Unit & DOM integration tests (Vitest)
npx vitest run

# Full Playwright + Local Firestore Emulator E2E suite (5 suites)
npm run test:e2e:emulator

# Version bump & full release pipeline (build, unit tests, E2E, git push, Firebase deploy)
npm run bump -- bugfix
npm run deploy -- bugfix
```

---

## Local Wi-Fi Sync Server (Bike Shop LAN — No Firebase Required)

Bike shops can sync reception PCs, owner laptops, and mechanic tablets over their **local shop Wi-Fi** without using Firebase/Firestore. The local server is **zero-knowledge** (it only stores and relays AES-256-GCM `ENC:...` encrypted payloads split into 4 separate buckets — `jobs`, `bikes`, `parts`, and `pages` — so blobs stay small even with 800+ parts and images), verifies **ECDSA P-256 public-key signatures** on every write (rejecting unsigned, tampered, or unauthorized devices with `401`/`403`), and has **zero external npm dependencies**.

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

```sh
PORT=9000 LAN_SYNC_DATA_FILE=/var/lib/bikefix/sync.json node scripts/lan-sync-server.js
```

### 3. Connect Your Workshop Devices
1. Open Bikefix on your first device and go to **Data Sync** (`/sync`).
2. Enter and save a **Master Encryption Passphrase** and note your **Sync Channel Code**.
3. Under **Local Wi-Fi Sync (No Cloud / No Firebase)**, enter the Wi-Fi URL printed by the server (e.g. `http://192.168.1.50:8787`) and click **Save & Test LAN**.
4. To add more tablets/phones, enable **Pair Another Device** and scan the generated **QR code** (it automatically configures the Passphrase, Sync Code, and LAN Server URL in one scan).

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
