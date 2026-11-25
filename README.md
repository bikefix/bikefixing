# Bikefix

A local-first, offline-capable workshop management web app and CMS for **Bikefix**, built with **Vanilla JavaScript**, **Native Browser APIs**, **Vite**, and **Firebase**.

---

## Features

### Local-First Workshop Portal (`/jobs` & `/job/:id`)
- **Zero-Login Local Storage with Auto-IndexedDB Migration**: Works 100% locally in `localStorage` and automatically migrates to IndexedDB when storage approaches quota limits or throws `QuotaExceededError`.
- **4 Workshop Roles** (click the active role badge in the header to switch roles):
  - **Bike Shop Owner**: Full view of all bikes, workshop jobs, parts, and sharing.
  - **Mechanic**: Focused `To-Do` queue with parts/labour logging and status updates.
  - **Receptionist**: Front-desk view prioritizing `Ready` bikes and in-shop status, with **Customer Name** and **Phone Number** at the top of the Add Job form and one-click `Collected` handover.
  - **Customer**: Tracks personal bikes, service history, and shared workshop jobs.
- **Reusable Bikes, Phone Linking & History**: Bikes are stored separately from jobs with owner name, phone number, colour, notes, and full service history. Marking a job `Ready` or `Collected` automatically links the bicycle's phone number onto the job.
- **Parts, CSV Import & Live Search** *(Bike Shop Staff)*: Manage shop parts/services with item price, labour price, and cost; bulk-import RFC-4180 CSVs (`Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,...`); and filter parts in real time by name, make, category, or supplier part number.
- **Inline Editing**: Bikes, parts, and jobs are all editable inline directly from `/jobs`.

### Zero-Knowledge Sharing, Chat & Multi-Device Sync (`/login`)
- **AES-256-GCM + ECDSA P-256 Shared Jobs**: Shared jobs (including linked bike history) are encrypted client-side (`ENC:...`) and signed before syncing to Firestore (`/share/{docId}`). Read-only links (`ro=1`) and co-editor invite tokens are cryptographically enforced.
- **Content-Hash Sync & Cross-Key Notifications**: Shared jobs use the local copy until real content changes (ignoring timestamp/signature-only updates) and trigger notifications (with pluggable SMS/MMS transport adapters) only when messages arrive from a different public key.
- **Multi-Device Sync & QR Pairing**: Pair personal devices via Master Passphrase, Sync Channel Code, and offline SVG QR codes (`#sync?code=...&pass=...`) backed by encrypted `/habit_data/{code}` documents with deletion tombstone propagation.

### Content & Page Management (CMS)
- **Dynamic CMS Pages (`/`, `/:slug`, `/create`, `/edit/:id`)**: Loads published pages from Firestore (`anywhere`), with in-place editing, live HTML preview, native `<dialog>` image uploads to Firebase Storage, and Typesense instant search.

---

## Project Structure

```text
bikefixing/
├── index.html                  # App entry HTML
├── vite.config.js              # Vite configuration
├── bump-version.js             # Semantic version bumper (npm run bump)
├── deploy.js                   # Build, Vitest, Playwright E2E, Git & Firebase release pipeline
├── firebase.json               # Firebase Hosting, Firestore, Storage & Functions config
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

# Unit & DOM integration tests (Vitest)
npx vitest run

# Full Playwright + Local Firestore Emulator E2E suite (5 suites)
npm run test:e2e:emulator

# Version bump & full release pipeline (build, unit tests, E2E, git push, Firebase deploy)
npm run bump -- bugfix
npm run deploy -- bugfix
```
