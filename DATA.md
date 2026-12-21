# Bikefix Data Architecture, Firestore & Raspberry Pi Sync Guide

> **TL;DR:** Your phone or computer is always the main home for your data — nothing goes online unless you turn on Sync, book or share a job, or publish a shop storefront. Any private info that leaves your device (jobs, bikes, customer lists, wholesale costs, chats, and bookings) is locked with a secret key first, so Firebase or a shop Raspberry Pi only ever stores unreadable scrambled text. Only the storefront info a shop chooses to publish (name, opening hours, map pin, pages, and public service menu) is public — and it is digitally stamped so nobody can fake or tamper with it. Shops can sync staff devices over the cloud or keep all workshop records 100% inside the shop on a Raspberry Pi over local Wi-Fi.

Bikefix is **local-first** and **zero-knowledge by default**. All workshop records, bikes, customers, parts, and repair jobs live locally on your device first, and only leave the device when you explicitly enable **Data Sync**, **book/share a job**, or **publish your public storefront / Customer Menu**.

---

## Table of Contents
1. [Where Each Piece of Data Goes](#1-where-each-piece-of-data-goes)
2. [Local Storage & State Schema](#2-local-storage--state-schema)
3. [Public vs. Private Data Split & Map Listing Rules](#3-public-vs-private-data-split--map-listing-rules)
4. [Firestore Database Collections & Document Structures](#4-firestore-database-collections--document-structures)
5. [Setting Up a Raspberry Pi or Mini Server (Local Wi-Fi Sync)](#5-setting-up-a-raspberry-pi-or-mini-server-local-wi-fi-sync)
6. [Offline Conflict Resolution, Merges & Tombstones](#6-offline-conflict-resolution-merges--tombstones)
7. [Markdown Security & Progressive Images](#7-markdown-security--progressive-images)
8. [CSV Formats (Parts & Customers) & Customer Menu](#8-csv-formats-parts--customers--customer-menu)
9. [Backups, Recovery & Troubleshooting](#9-backups-recovery--troubleshooting)

---

## 1. Where Each Piece of Data Goes

| Data | Local Device (`localStorage` / IndexedDB) | Local Raspberry Pi / Mini Server | Firebase Firestore (Cloud) | Encrypted? | Signed (ECDSA P-256)? |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Workshop Jobs (`jobs`) & Invoices** | Always | `workshop_sync/:code/jobs` | `workshop_sync/{code}/buckets/jobs` *(+ `chunks` if >1 MiB)* | **Yes** (`ENC:...`) | **Yes** |
| **Reusable Bikes (`bikes`) & Customer Directory (`customers`)** | Always | `workshop_sync/:code/bikes` | `workshop_sync/{code}/buckets/bikes` *(+ `chunks` if >1 MiB)* | **Yes** (`ENC:...`) | **Yes** |
| **Internal Parts, Costs (`privateParts`) & Shop Booking Private Key** | Always *(staff)* | `workshop_sync/:code/parts` | `workshop_sync/{code}/buckets/parts` *(+ `chunks` if >1 MiB)* | **Yes** (`ENC:...`) | **Yes** |
| **Shop Pages Drafts & Published (`shopPages`)** | Always *(owner)* | `workshop_sync/:code/pages` | `workshop_sync/{code}/buckets/pages` *(+ `chunks` if >1 MiB)* | **Yes** (`ENC:...`) | **Yes** |
| **Incoming Customer Booking Requests** | Local outbox until sent; imported locally by Owner/Receptionist | Synced to staff via `jobs` bucket after import | `shop_bookings/{shopId}/requests/{requestId}` | **Yes** (`ENC:...`, ECDH P-256 + AES-256-GCM) | **Yes** |
| **Shared Customer Job** | Always | Synced across staff via `jobs` bucket | `shared_jobs/{docId}` *(+ `chunks` if >1 MiB)* | **Yes** (`ENC:...`) | **Yes** |
| **Shared Job Chat Messages** | Always | Synced in `jobs` bucket & live via Firebase | `job_chats/{docId}/messages/{msgId}` | **Yes** (`ENC:...`) | **Yes** |
| **Co-Editor Invite Tokens** | — | — | `job_invites/{tokenId}` | Metadata only | Owner key pinned |
| **Public Storefront, Hours, Customer Menu & Booking Public Key** | Always | — | `shop_public/{shopId}` *(+ `chunks` if >1 MiB)* | **No** (public) | **Yes** (shop key) |
| **Public Shop Pages (Markdown)** | Always | — | `shop_pages/{pageId}` & `shop_public/{shopId}` | **No** (public) | **Yes** (shop key) |
| **Customer Location (`customerLocation`)** | Always | `workshop_sync/:code/jobs` | `workshop_sync/{code}/buckets/jobs` | **Yes** (`ENC:...`) | **Yes** |
| **Device Role (`shop` / `mechanic` / `receptionist` / `customer`)** | Always *(per-device)* | Never overwritten | Never overwritten | Local only | — |

---

## 2. Local Storage & State Schema

| Storage Layer | Key / Store | Purpose |
| :--- | :--- | :--- |
| **`localStorage`** | `bikefix_tracker_v1` | Primary local state store for fast synchronous reads/writes. Also stores small offline retry queues (`bikefix_offline_chat_outbox`, `bikefix_dirty_shared_jobs`, `bikefix_offline_booking_outbox`) and optional device-local `/options` feature toggles & sync scopes (`bikefix_feature_options`) that stay local unless marked `sync`. On startup, legacy Habitual state and settings keys are migrated to Bikefix keys. |
| **IndexedDB** | Automatic spillover (`SimpleIDB`) | Automatically migrated when `localStorage` approaches browser quota limits or throws `QuotaExceededError` (hydrating cleanly on boot without onboarding flash). Also caches public CMS pages (`anywhere`) and public bike shop listings (`shop_public`) for offline use. |
| **Web Crypto Keys** | Local key store (`CryptoKeys`) | Per-device **ECDSA P-256** signing keypair (signs shared jobs, chat, booking requests, workshop sync writes, and public storefront bundles) plus the shop's **ECDH P-256** booking encryption keypair (publishes public key in `shop_public`; keeps private JWK strictly local and inside encrypted `workshop_sync` for Receptionist devices). |

### Local State Structure

```json
{
  "role": "shop | mechanic | receptionist | customer | null",
  "profile": {
    "displayName": "Alex",
    "ownerName": "Alex",
    "staffNames": { "mechanic": ["Dave"], "receptionist": ["Claire"] },
    "roleNames": { "shop": "Alex", "receptionist": "Claire" },
    "shopName": "Camden Bikefix",
    "shopId": "shop_camden_bikefix",
    "phone": "+44 20 7946 0001",
    "email": "workshop@example.com",
    "businessAddress": "12 High Street, Camden, London",
    "vatNumber": "GB123456789",
    "paymentTerms": "Due on collection",
    "openingHours": "Mon–Fri 9:00–18:00, Sat 10:00–16:00",
    "geohash": "gcpvj0du",
    "bookingEncryptionPublicKey": "<base64 SPKI ECDH P-256 public key>",
    "bookingEncryptionPrivateKeyJwk": "<private JWK — strictly local & encrypted sync only>",
    "lastPublicPublishAt": 1732600000000
  },
  "customerLocation": {
    "geohash": "gcpvj0du",
    "autoUpdateOnVisit": false,
    "autoDownloadNearby": false,
    "radiusKm": 15,
    "updatedAt": 1732600000000
  },
  "selectedShopId": "shop_camden_bikefix",
  "selectedShopPublicKey": "<base64 ECDSA P-256 public key>",
  "jobs": [],
  "bikes": [],
  "customers": [],
  "parts": [],
  "privateParts": {},
  "shopPages": [],
  "deletedJobIds": [],
  "deletedBikeIds": [],
  "deletedCustomerIds": [],
  "deletedPartIds": [],
  "deletedShopPageIds": [],
  "allPreferences": {
    "notificationPrefs": { "ready": true, "awaitingCustomer": true, "messages": true, "bookingUpdates": true },
    "featureOptions": {
      "custReminders": false,
      "custPassport": false,
      "custSeasonalAlerts": false,
      "mechBundles": false,
      "mechBenchChecklist": false,
      "mechChatTemplates": false,
      "jobActivityLogs": false,
      "recCollectionAlerts": false,
      "recDeskSummary": false,
      "recCustomerRecall": false,
      "shopQueueLoad": false,
      "shopBookingTriage": false
    }
  }
}
```

### Core Entities

1. **Jobs (`jobs`)**
   - Fields: `id`, `name`, `description`, `status` (`Booked`, `ToDo`, `AwaitingParts`, `AwaitingCustomer`, `Ready`, `Collected`, `filed`), `due`, `maxPrice` (auto-calculated 10% above selected items until edited), `bike` (linked bike ID), `theBike`, `customer` (`name`, `phone`, `email`), `services` (parts + labour line items), `booking` (`status`, `deliveryStatus`, `bookingRequestId`, `walkInCheckIn`, `needsShopDetails`, `deskToken`, `deskCode`, `customerDropOffTime`, `shopConfirmedTime`, `rejectionReason`, `decidedAt`, `selfBooked`), `loanerTag`, `bookingTriage`, `signOff` (`version`, `jobId`, `shopId`, `shopName`, `signedByName`, `signedByRole`, `signedByPublicKey`, `shopOwnerPublicKey`, `signedAt`, `signedDate`, `bikeName`, `frameNumber`, `summary`, `services`, `totalCost`, `invoiceNumber`, `note`, `payloadHash`, `signature`), `invoice` (`invoiceNumber`, `vatRate`, `discount`, `paid`, `paidDate`, `paymentMethod`, `notes`), `sharing` (`enabled`, `docId`, `password`, `editorSecret`, `readOnly`, `allowedPublicKeys`), `chat`, `logs`, `shopId`, `shopName`, `createdByRole`, `jobContext` (`workshop` = a job in my workshop incl. own-shop self-bookings, `personal` = a job where I am the customer; stamped at creation/import, derived for legacy jobs via `getJobContext()`, stripped from per-job shared payloads), `createdAt`, `updatedAt`.
   - Once `booking.status === 'accepted'` (for non-self-booked customer jobs), the customer's edit controls and outbound `shared_jobs` writes lock automatically and staff devices reject post-acceptance customer overwrites while keeping `/job_chats/{docId}/messages` open.
   - When shop staff click **Sign Off &amp; Save to Bike History**, `signOff` is signed with ECDSA P-256 (`bikefix_job_signoff_v1:<canonicalJson>`) and a permanent verified entry (`signoff_<jobId>`) is stamped into `bike.history[]` on both shop and customer devices. The job does **not** lock at `Ready`: while `Ready`, staff can still add extras to the invoice at collection (e.g. a lock or light), and editing billable services/invoice number after a pre-collection sign-off clears that now-stale sign-off (and its bike-history stamp) so it is re-signed with the final total. Marking the job `Collected` (or `filed`) automatically signs it off if needed and locks work fields, leaving only `Collected → filed` handover, invoice payment updates, and chat.
   - Marking a job `Ready` or `Collected` automatically links the bicycle's phone number onto the job for front-desk handover; opening any job (`/job/:id`) shows **Job Chat** (with speaker sound toggle) at the top, followed by the main card, inline `+ Add` / `−` weight-sorted parts picker, and completed **Invoice** CTA linking to `/jobs/:id/invoice`.
2. **Bikes (`bikes`)**
   - Stored separately from jobs so returning bikes keep a reusable lifetime service history (including permanent ECDSA-signed `signoff_<jobId>` completion entries that persist even if old job cards are later deleted).
   - Fields: `id`, `customerId`, `name`, `displayName`, `make`, `model`, `year`, `bikeType`, `color`, `color2`, `frameNumber`, `phone`, `customer`, `notes`, `reminders` *(optional per-bike maintenance intervals when enabled on `/options`)*, `history` *(manual notes + permanent `signedOff: true` workshop records with `signOff` cryptographic proofs and `totalCost`)*, `createdAt`, `updatedAt`.
3. **Customers (`customers`)** *(Bike Shop Owner & Receptionist only)*
   - Searchable, deduplicated workshop customer directory (auto-backfilled from bikes & jobs, indexed in `O(C + B + J)` and paginated for thousands of customers, and accessible at `/customers` and inside `/jobs`).
   - Fields: `id`, `externalId`, `firstName`, `lastName`, `name`, `phone`, `landline`, `email`, `addressLine1`, `addressLine2`, `town`, `postcode`, `notes`, `createdAt`, `updatedAt`.
   - Synced **strictly inside the encrypted `bikes` bucket** (`workshop_sync` Cloud & LAN) with `deletedCustomerIds` tombstones, and **never** leaked into `shop_public`.
4. **Parts & Services (`parts`) & Associated Private Parts (`privateParts`)** *(Bike Shop Staff only)*
   - Customers **do not** maintain their own parts list. Instead, when booking a job, a customer selects a bike shop and loads that shop's verified **Customer Menu**.
   - Every part can have an associated **private part record** stored in `privateParts[partId]` containing workshop-only fields (`cost`, `supplierId`, `supplierPartNo`, `lastOrder`, `orderedBy`, `barcode`, `internalNotes`). These sync **only** inside the encrypted `parts` bucket (`workshop_sync` Cloud & LAN) and are strictly stripped from `shop_public` and customer-shared jobs. A `Cost` column in an imported parts CSV is retained in this private record but is **not shown anywhere in the Workshop UI** for now (reserved for possible future accounting use).
   - Public fields: `id`, `shopId`, `title`, `category` (supports hyphen-separated hierarchy like `Transmission - Chains`), `make`, `model`, `itemPrice`, `labourPrice`, `price`, `weight`, `jobDescription`, `image` (compact max `200×200` thumbnail), `customerSelectable` (**Show on Customer Menu**), `ownerPublicKey`, `signature`, `updatedAt`.
5. **Shop Pages (`shopPages`)** *(Bike Shop Owner only)*
   - Per-shop page content stored in **Markdown** (converted from HTML on import and rendered with an XSS-safe Markdown renderer).
   - Supports **unpublished drafts (`published: false`)**, which stay strictly inside the owner's encrypted `pages` bucket and are excluded from `shop_public` until published.
   - Fields: `id`, `shopId`, `shopName`, `url` (e.g. `/`, `/repairs`), `title`, `content` (Markdown), `Weight`, `published`, `image`, `image512`, `imageThumb`, `ownerPublicKey`, `signature`, `updatedAt`.
6. **Tombstones (`deleted*Ids`)**
   - Deletions of jobs, bikes, customers, parts, and pages are recorded in ID tombstone arrays (`deletedJobIds`, `deletedBikeIds`, `deletedCustomerIds`, `deletedPartIds`, `deletedShopPageIds`) so deleted items stay deleted across offline multi-device merges.

---

## 3. Public vs. Private Data Split & Map Listing Rules

Bikefix strictly separates **public storefront data** from **private workshop data**:

- **Private Workshop Data**: Gzip-compressed and AES-256-GCM encrypted (`ENC:...`) with your Master Passphrase before leaving the browser. Includes all jobs, bikes, customer directory (`customers`), customer phone/email, wholesale `cost`, supplier order history (`lastOrder`, `orderedBy`), workshop-only parts, unpublished draft pages, and `bookingEncryptionPrivateKeyJwk`.
- **Public Storefront (`shop_public/{shopId}`)**: Plain JSON **signed with your ECDSA P-256 private key** (not encrypted, because customers need to read it without a password). Strictly strips `cost`, `lastOrder`, `orderedBy`, jobs, bikes, `customers`/PII, draft pages, `bookingEncryptionPrivateKeyJwk`, and any part not marked **Show on Customer Menu**. Includes the shop's public **ECDH `bookingEncryptionPublicKey`** so customers can seal booking requests directly to the shop.

### Public Map Listing Requirements
A bike shop will **not** appear on the public customer map until **all four** conditions are met:
1. **Shop Location** — a valid 8-character geohash (at least 4 characters; set via UK postcode lookup, GPS, or OpenStreetMap pin).
2. **Opening Hours** — non-empty opening hours text.
3. **Customer Menu** — at least 1 part/service marked **Show on Customer Menu** (`customerSelectable: true`).
4. **Synced to Cloud** — published to `shop_public/{shopId}` (via **Publish Public Share** or **Sync Customer Menu to Cloud**).

### Customer Verification & Location Privacy
- Every Customer Menu item, Shop Page, and `bookingEncryptionPublicKey` is signed by the bike shop owner's **ECDSA P-256** private key and verified client-side (and by the Public MCP server) against the shop's public key before use. Tampered or forged items are automatically rejected.
- Customers have a **separate `customerLocation`** (8-char geohash), distinct from the shop's location. It stays private and is included in the encrypted `jobs` bucket when workshop sync is enabled; it is never published in `shop_public`. Customers can opt in to updating it on each visit and downloading verified public content from nearby bike shops within a chosen radius (default `15 km`).

---

## 4. Firestore Database Collections & Document Structures

All Firestore security rules are defined in [`firestore.rules`](./firestore.rules) and reinforced by server-side ECDSA verification in [`functions/src/index.ts`](./functions/src/index.ts).

### 4.0.1 Workshop Device & Recovery Key Management

Every browser/device has a distinct ECDSA P-256 signing keypair. The private JWK is stored only in that browser's local key store; the public SPKI key is used as the device identifier and is included in sync signatures.

- **Channel Owner**: the first keypair that creates `/workshop_sync/{syncCode}`. It owns the channel and may revoke paired devices.
- **Authorized Devices**: public keys in `allowedPublicKeys`. They may upload valid encrypted buckets while their key is still authorized.
- **Revoked Devices**: public keys in `revokedPublicKeys` (and removed from `allowedPublicKeys`). Firestore rules and the LAN relay reject their future writes.
- **Recovery Code**: a randomly generated 24-digit code, displayed once and expected to be stored offline. Only its SHA-256 hash (normalized to digits-only) is stored with channel metadata. A revocation is owner-signed and also requires the matching Recovery Code.
- **Owner Signing Key Isolation**: shared `workshop_sync` payloads **never** carry the Owner's plaintext `privateKeyJwk`. When the Owner generates an offline Recovery Code, their ECDSA signing keypair is double-encrypted (`wrappedShopOwnerKeypair`, `ENC:...`) under the offline 24-digit Recovery Code before syncing — so paired Mechanic/Receptionist tablets holding the workshop Master Passphrase cannot extract the Owner's signing key, while a replacement Owner device can still unlock it offline with the 24-digit Recovery Code (or restore it from an encrypted local JSON backup).
- **Device Registry**: `/sync` shows the channel owner, this device, and paired/revoked public-key identifiers. Friendly names and roles are local display metadata only; authorization is enforced by public-key cryptography.
- **Key Rotation on Revocation**: revocation removes future sync authorization. Before replacing a compromised device, generate or restore a new per-device keypair and rotate the Master Encryption Passphrase. Existing ciphertext remains encrypted; device revocation is not decryption-key erasure.

The channel owner can revoke a lost or compromised device from `/sync`:

1. Open **Connected Devices**.
2. Generate and securely store the offline Recovery Code once.
3. Select **Revoke** beside the target device.
4. Enter the Recovery Code in the inline confirmation box (dashes/spaces optional) and select **Confirm Revoke**.
5. Bikefix verifies the Recovery Code hash and sends an owner-ECDSA-signed `revokeWorkshopSyncDevice` request.
6. The server removes the target key from `allowedPublicKeys`, adds it to `revokedPublicKeys`, and future cloud/LAN writes from that key are rejected.
7. Bikefix rotates the Master Encryption Passphrase and re-encrypts the local workshop state. Trusted devices must be re-paired with the new pairing link.
8. Shared-job revocation removes the target key from `allowedPublicKeys` and `chatPublicKeys`, marks it revoked, blocks future chat sends, and stops the Bikefix chat subscriber from displaying old or future chat messages for that device.

**Revocation boundaries:** Revocation prevents future authorized reads/writes and in-app access, but it cannot remotely erase plaintext or encrypted data already copied onto a compromised device. Store revocable chat/workshop secrets separately from identity keys, and treat a lost device as compromised: rotate the Master Passphrase, re-pair trusted devices, and replace any known shared-job chat/editor links if a chat secret may have been copied.

### 4.1 `workshop_sync/{syncCode}/buckets/{bucket}` *(Private Workshop Sync)*
Multi-device workshop sync is sharded into **4 separate encrypted documents** (with automatic `chunks/{chunkId}` subcollection spillover and server-side stale-chunk cleanup if any bucket exceeds Firestore's inline size threshold):

- `workshop_sync/{syncCode}/buckets/jobs` — `jobs`, `deletedJobIds`, shop profile/geohash, `bookingEncryptionPrivateKeyJwk`
- `workshop_sync/{syncCode}/buckets/bikes` — reusable `bikes`, `customers` directory, and bike/customer tombstones
- `workshop_sync/{syncCode}/buckets/parts` — shop `parts` catalogue, `privateParts`, part tombstones, and shop profile/booking key metadata
- `workshop_sync/{syncCode}/buckets/pages` — shop Markdown `shopPages` (both draft & published) and page tombstones

**Document structure:**
```json
{
  "bucket": "parts",
  "ciphertext": "ENC:<base64 salt + iv + AES-256-GCM ciphertext>",
  "chunked": false,
  "chunkPrefix": "",
  "chunkCount": 0,
  "writerPublicKey": "<base64 SPKI ECDSA P-256 public key>",
  "ownerPublicKey": "<base64 SPKI ECDSA P-256 public key>",
  "signature": "<base64 ECDSA SHA-256 signature>",
  "updatedAt": 1732600000000
}
```
> **Rule:** Only accepts `bucket in ['jobs', 'bikes', 'parts', 'pages']` with `ciphertext` matching `^ENC:.*`. Deletes are blocked (`allow delete: if false`). New devices authorize via `authorizeWorkshopSyncDevice` using a zero-knowledge SHA-256 proof of the Master Passphrase.

---

### 4.2 `shared_jobs/{docId}` & `backups/{backupId}` & `chunks/{chunkId}` *(Customer/Shop Job Sharing)*
Stores a single AES-256-GCM encrypted repair job (plus its linked bike record, invoice fields, and public-only service line items) created either automatically when a customer books into a published shop or manually via **Tracking QR** / **Share**.

**Document structure (`shared_jobs/{docId}`):**
```json
{
  "ciphertext": "ENC:<base64 AES-256-GCM payload>",
  "chunked": false,
  "ownerPublicKey": "<creator's ECDSA P-256 public key>",
  "allowedPublicKeys": ["<owner key>", "<shop/staff editor keys>"],
  "chatPublicKeys": ["<chat-only participant keys>"],
  "revokedPublicKeys": [],
  "chatAuthHash": "<SHA-256 proof of docId + chat passphrase>",
  "editorAuthHash": "<SHA-256 proof of docId + separate editorSecret>",
  "writerPublicKey": "<signer's ECDSA P-256 public key>",
  "signature": "<base64 ECDSA SHA-256 signature>",
  "hashOfdata": "<SHA-256 of decrypted job content>",
  "updatedAt": 1732600000000
}
```
> **Rules & Hybrid LAN Staff Auth:**
> - `create`: `ciphertext` must start with `ENC:`, and `ownerPublicKey == writerPublicKey`.
> - `update`: `writerPublicKey` must be either `ownerPublicKey` or in `allowedPublicKeys` (read-only recipients with `ro=1` cannot overwrite the document; they only hold the chat passphrase, never `editorSecret`).
> - **LAN-Synced Workshop Staff:** When a pre-shared customer job syncs from the Bike Shop Owner to Receptionist or Mechanic tablets over **Local LAN**, those devices hold `job.sharing.editorSecret` encrypted inside their LAN bucket and automatically call `registerSharedJobParticipant` (proving SHA-256 knowledge of `editorSecret`) before writing status/parts updates or sending customer chat messages.
> - `backups/{backupId}`: read-only snapshots written by Cloud Functions.

---

### 4.3 `job_invites/{tokenId}` *(Single-Use Co-Editor Invites)*
Allows the owner of a shared job to grant write access to a specific collaborator once via Cloud Functions (`createInviteToken` / `redeemInviteToken`).

**Document structure:**
```json
{
  "docId": "<shared_jobs docId>",
  "ownerPublicKey": "<owner's ECDSA P-256 public key>",
  "used": false,
  "redeemedByPublicKey": "",
  "createdAt": 1732600000000
}
```
> **Rule:** Can only transition once from `used == false` to `used == true`, preventing token replay.

---

### 4.4 `job_chats/{docId}/messages/{msgId}` *(Encrypted Job Chat)*
Append-only end-to-end encrypted chat messages attached to a shared job.

The app exposes split-pane chat threads at `/chat` and `/chat/:id`. A customer can also start a direct E2EE conversation with a published shop from the storefront; the shop may receive and answer it through the same chat system without exposing the conversation to the public `shop_public` record.

**Document structure:**
```json
{
  "docId": "<shared_jobs docId>",
  "msgId": "<unique message id>",
  "ciphertext": "ENC:<base64 AES-256-GCM message JSON>",
  "writerPublicKey": "<sender's ECDSA P-256 public key>",
  "signature": "<base64 ECDSA SHA-256 signature>",
  "timestamp": 1732600000000
}
```
> **Rule:** Append-only (`allow update, delete: if false`). Cloud Function `onHabitChatMessageWrite` verifies the ECDSA signature and confirms `writerPublicKey` is an authorized, non-revoked participant (`ownerPublicKey`, `allowedPublicKeys`, or `chatPublicKeys`). Notifications and the bicycle freewheel alert fire only when `writerPublicKey` differs from the current device's key.

---

### 4.5 `shop_bookings/{shopId}/requests/{requestId}` *(Zero-Knowledge Encrypted Booking Inbox)*
Allows customers to send a repair booking directly into a bike shop's live **Pending Approval** queue without manually copying Share Links — while keeping customer details and job credentials 100% unreadable to Firestore and Bikefix servers.

**How sealing works:**
1. The customer's browser generates an ephemeral **ECDH P-256** keypair, derives a shared secret with the shop's ECDSA-verified `bookingEncryptionPublicKey` from `shop_public/{shopId}` via **HKDF-SHA256**, and encrypts `{ docId, password, editorSecret, jobId, shopId, submittedAt }` with **AES-256-GCM** (`ENC:ecdh1:...`).
2. The customer signs `shop_booking:{shopId}:{requestId}:{ciphertext}` with their device ECDSA key and writes the request doc.
3. Cloud Function `onShopBookingRequestCreate` verifies the ECDSA signature and deletes forged/malformed spam automatically. For valid requests, it also verifies the shop's current ECDSA-signed `shop_public/{shopId}` bundle and stamps `instantBookingConfirmed: true` (plus `instantBookingSince` / `instantBookingPolicyUpdatedAt` / `instantBookingConfirmedAt`) when **Instant Booking** is active, or `instantBookingConfirmed: false` otherwise. Firestore rules forbid clients from writing or modifying these server-stamp fields.
4. **Bike Shop Owner** and **Receptionist** devices listen live to `where('status', '==', 'pending')`, unseal the envelope locally using `bookingEncryptionPrivateKeyJwk`, download & verify `shared_jobs/{docId}`, trigger the freewheel alert sound, and either import server-stamped **Instant Booking** requests directly as **Booked** (acknowledging `'accepted'`) or display standard requests in **Pending Approval** and post a signed acknowledgement (`onShopBookingRequestUpdate`).

**Document structure:**
```json
{
  "shopId": "shop_camden_bikefix",
  "requestId": "breq_m1abc_xyz123",
  "ciphertext": "ENC:ecdh1:<ephemeralPubKey + iv + AES-256-GCM sealed envelope>",
  "writerPublicKey": "<customer's ECDSA P-256 public key>",
  "signature": "<base64 ECDSA SHA-256 signature>",
  "status": "pending | imported | accepted | rejected | cancelled",
  "instantBookingConfirmed": true,
  "instantBookingSince": "2026-12-13",
  "instantBookingPolicyUpdatedAt": 1732600000000,
  "ackPublicKey": "<shop or receptionist ECDSA public key (on update)>",
  "ackSignature": "<signed shop_booking_ack payload (on update)>",
  "createdAt": 1732600000000
}
```
> **Rule:** `ciphertext` must start with `ENC:`; immutable `ciphertext`/`writerPublicKey`/`signature` and server-only `instantBooking*` stamp fields on updates; `onShopBookingRequestCreate` & `onShopBookingRequestUpdate` enforce ECDSA signatures server-side (while ignoring the server's own stamp update).

---

### 4.6 `shop_public/{shopId}` *(Public Storefront, Map Pin, Customer Menu & Booking Public Key)*
Read by customers (and the read-only Public MCP server) to discover local bike shops on the map, view opening hours and Markdown pages, load the shop's verified **Customer Menu**, and seal bookings directly to the shop. Large storefronts (>680 KB) automatically chunk into `shop_public/{shopId}/chunks/{chunkId}`.

**Document structure:**
```json
{
  "type": "bikefix_shop_public",
  "encrypted": false,
  "shopId": "shop_camden_bikefix",
  "shopName": "Camden Bikefix",
  "geohash": "gcpvj0du",
  "openingHours": "Mon–Fri 9:00–18:00, Sat 10:00–16:00",
  "phone": "+44 20 7946 0001",
  "bookingEncryptionPublicKey": "<base64 SPKI ECDH P-256 public key>",
  "instantBookingEnabled": true,
  "instantBookingSince": "2026-12-13",
  "instantBookingUpdatedAt": 1732600000000,
  "mapListed": true,
  "chunked": false,
  "pages": [
    {
      "id": "sp_home_1",
      "url": "/",
      "title": "Welcome",
      "content": "## Camden Bikefix\nWalk-in puncture repairs.",
      "Weight": 10,
      "published": true,
      "updatedAt": 1732600000000,
      "ownerPublicKey": "<shop ECDSA key>",
      "signature": "<page ECDSA signature>"
    }
  ],
  "publicParts": [
    {
      "id": "p_puncture",
      "shopId": "shop_camden_bikefix",
      "title": "Puncture Repair",
      "category": "Tyres",
      "itemPrice": 6,
      "labourPrice": 14,
      "price": 20,
      "customerSelectable": true,
      "updatedAt": 1732600000000,
      "ownerPublicKey": "<shop ECDSA key>",
      "signature": "<part ECDSA signature>"
    }
  ],
  "ownerPublicKey": "<shop ECDSA key>",
  "signature": "<bundle ECDSA signature>",
  "updatedAt": 1732600000000
}
```
> **Rule:** Publicly readable; updates must keep the same `shopId` and `ownerPublicKey` and include a valid `signature`. Bike shop owners can remove their public listing via a timestamped private-key-signed `deletePublicShopShare` call without affecting local workshop data.

---

### 4.7 `shop_pages/{pageId}` & `anywhere/{id}` *(CMS Pages)*
- **`shop_pages/{pageId}`**: Individually signed public Markdown pages published by a bike shop owner.
- **`anywhere/{id}`**: Default global Bikefix CMS pages displayed when no specific bike shop is selected.

---

## 5. Setting Up a Raspberry Pi or Mini Server (Local Wi-Fi Sync)

If your bike shop wants to sync reception PCs, mechanic tablets, and owner phones **100% on your local shop Wi-Fi without storing private workshop data in Firebase**, run the included zero-dependency LAN sync server ([`scripts/lan-sync-server.js`](./scripts/lan-sync-server.js)) on a **Raspberry Pi** (Pi 3, 4, 5, or Zero 2 W), an old laptop, or any mini PC.

> **Hybrid LAN + Firebase Mode:** With Local LAN Sync enabled and Firestore Cloud Workshop Sync turned **off**, **zero** `workshop_sync` documents are ever written to Firebase — all internal workshop state (jobs, bikes, customers, parts, private costs, draft pages, and booking decryption keys) stays strictly on your Pi/LAN, while customers still discover your published storefront, send sealed booking requests, track live repair progress, and chat with Receptionist & Mechanic devices over Firebase!

### 5.1 Hardware & Prerequisites
- Any always-on computer on the shop's Wi-Fi or Ethernet (a Raspberry Pi with Ethernet to the shop router is ideal).
- **Node.js 18+** (`node -v` to check). On Raspberry Pi OS (Debian/Ubuntu):
  ```sh
  sudo apt update
  sudo apt install -y nodejs
  node -v
  ```
- **Recommended: Give the Pi a Static Local IP** in your shop router's DHCP reservations (e.g. `192.168.1.50`), or enable mDNS (`avahi-daemon`, enabled by default on Raspberry Pi OS) so devices can reach it at `http://raspberrypi.local:8787`.

### 5.2 Install & Start the Server

**Option A — Single standalone file (no `npm install` or git needed):**
Copy [`scripts/lan-sync-server.js`](./scripts/lan-sync-server.js) to `/home/pi/bikefix/lan-sync-server.js` and run:
```sh
node /home/pi/bikefix/lan-sync-server.js
```

**Option B — From the repository:**
```sh
git clone <your-repo-url> ~/bikefixing
cd ~/bikefixing
npm run lan-sync
```

When started, it prints the exact local Wi-Fi URLs and storage file path:
```text
Bikefix Local LAN Sync Server running (Zero-Knowledge ENC: only)
  Local:   http://localhost:8787
  Wi-Fi:   http://192.168.1.50:8787
  Storage: /home/pi/bikefixing/.workshop-sync-data.json
```

**Environment Variables:**
- `PORT` — TCP port to listen on (default: `8787`).
- `LAN_SYNC_DATA_FILE` — Path to the persistent encrypted JSON file (default: `.workshop-sync-data.json` in the current working directory).
- `LAN_SYNC_MAX_BODY_BYTES` — Optional max request body limit in bytes.

```sh
PORT=8787 LAN_SYNC_DATA_FILE=/var/lib/bikefix/workshop-sync.json node /home/pi/bikefixing/scripts/lan-sync-server.js
```

### 5.3 Auto-Start on Boot (`systemd` on Raspberry Pi / Linux)

1. Create a persistent data directory:
   ```sh
   sudo mkdir -p /var/lib/bikefix
   sudo chown pi:pi /var/lib/bikefix
   ```
2. Create `/etc/systemd/system/bikefix-lan-sync.service`:
   ```ini
   [Unit]
   Description=Bikefix Local LAN Sync Server (Zero-Knowledge)
   After=network-online.target
   Wants=network-online.target

   [Service]
   Type=simple
   User=pi
   WorkingDirectory=/home/pi/bikefixing
   ExecStart=/usr/bin/node /home/pi/bikefixing/scripts/lan-sync-server.js
   Restart=always
   RestartSec=3
   Environment=PORT=8787
   Environment=LAN_SYNC_DATA_FILE=/var/lib/bikefix/workshop-sync.json

   [Install]
   WantedBy=multi-user.target
   ```
3. Enable and start the service:
   ```sh
   sudo systemctl daemon-reload
   sudo systemctl enable --now bikefix-lan-sync
   sudo systemctl status bikefix-lan-sync
   ```
4. View live logs anytime:
   ```sh
   journalctl -u bikefix-lan-sync -f
   ```

### 5.4 LAN Sync HTTP Endpoints & Disk Storage Structure

The server exposes a tiny, zero-knowledge HTTP + Server-Sent Events (SSE) API:

| Method & Path | Description |
| :--- | :--- |
| `GET /health` | Health check, including the node's non-internal IPv4 addresses and listening port for automatic discovery. |
| `GET /workshop_sync/:code/buckets` | Fetch all 4 encrypted buckets (`jobs`, `bikes`, `parts`, `pages`) in one request. |
| `GET /workshop_sync/:code/:bucket` | Fetch a single encrypted bucket (`jobs`, `bikes`, `parts`, or `pages`). |
| `PUT /workshop_sync/:code/:bucket` | Upload a new `ENC:...` blob for that bucket. Verified with ECDSA P-256 signature + channel `ownerPublicKey` / `allowedPublicKeys` / `pairingProof` (rejects unauthorized or revoked keys with `401`/`403`). |
| `GET /workshop_sync/:code/events` | Live **SSE** stream notifying connected workshop tablets/PCs the moment any bucket updates. |
| `GET /workshop_sync/:code/devices` | Lists channel owner, authorized, and revoked public keys for `/sync` Connected Devices. |
| `POST /workshop_sync/:code/recovery` | Registers the owner-signed SHA-256 hash of the offline 24-digit Recovery Code. |
| `POST /workshop_sync/:code/revoke` | Owner-signed + Recovery-Code-verified device revocation endpoint. |

**On-disk file structure (`/var/lib/bikefix/workshop-sync.json`):**
```json
{
  "SHOP-7K2M-9P4Q": {
    "ownerPublicKey": "<owner's ECDSA P-256 public key>",
    "allowedPublicKeys": ["<reception PC key>", "<mechanic tablet key>"],
    "revokedPublicKeys": [],
    "buckets": {
      "jobs":  { "ciphertext": "ENC:...", "writerPublicKey": "...", "signature": "...", "updatedAt": 1732600000000 },
      "bikes": { "ciphertext": "ENC:...", "writerPublicKey": "...", "signature": "...", "updatedAt": 1732600000000 },
      "parts": { "ciphertext": "ENC:...", "writerPublicKey": "...", "signature": "...", "updatedAt": 1732600000000 },
      "pages": { "ciphertext": "ENC:...", "writerPublicKey": "...", "signature": "...", "updatedAt": 1732600000000 }
    }
  }
}
```
> Because the file on the Raspberry Pi contains **only** `ENC:...` AES-256-GCM ciphertext, even if the Pi's SD card is stolen or copied, nobody can read your customer directory, jobs, or wholesale costs without your Master Passphrase.

### 5.5 Pairing Workshop Devices to the Pi
1. Open Bikefix on your primary workshop device and go to **Data Sync** (`/sync`).
2. Enter and save a strong **Master Encryption Passphrase**.
3. Under **Local Wi-Fi Sync (No Cloud / No Firebase)**, enable LAN Sync. Bikefix checks for a sync node on the same computer, then tests the node's advertised IP addresses. Its discovery settings are included in encrypted workshop sync so other authorized workshop devices can try the same addresses. You can still enter the Pi's URL manually and click **Save & Test LAN**. *(Leave Firestore Cloud Sync disabled if you want 100% LAN-only workshop sync; saving or changing your Sync Channel Code preserves LAN-only mode.)*
4. To add a reception PC or mechanic tablet, toggle **Pair Another Device** and scan the offline **QR code** (`#sync?code=...&pass=...&lan=...&lp=...`). It configures the passphrase, sync code, LAN URL, and owner-signed `pairingProof` in one scan.

### 5.6 HTTPS Is Essential for Browser-Based LAN Discovery

**Use HTTPS for both the Bikefix app and the LAN sync endpoint whenever possible.** When Bikefix is loaded from an `https://` site, browsers generally block requests from the page to an `http://192.168.x.x` sync node as mixed content. Browser local-network permissions and private-network access rules can also restrict discovery. Automatic discovery cannot bypass those browser protections, and behavior can vary by browser.

Recommended approaches:
1. **Tailscale HTTPS**: Run `tailscale serve https / http://127.0.0.1:8787` on the Raspberry Pi. Use the resulting `https://<pi-name>.<tailnet>.ts.net` address, whose certificate is trusted by clients on the tailnet.
2. **HTTPS reverse proxy**: Put Caddy or another TLS reverse proxy in front of the sync server, using a hostname and certificate trusted by every workshop device.
3. **Same-origin hosting on the Pi**: Serve Bikefix and the sync API through the same origin. This avoids mixed-content requests, but plain HTTP is still not encrypted in transit; prefer HTTPS.

Do not disable browser security warnings or change the public Bikefix site to HTTP as a workaround. Although workshop data is end-to-end encrypted, HTTPS also protects the connection and lets browsers verify the LAN endpoint. On a trusted LAN, plain HTTP may work when both the app and sync server are accessed over HTTP, but it is not the recommended setup.

### 5.7 Automated Nightly Backups on the Raspberry Pi
Because `/var/lib/bikefix/workshop-sync.json` is already end-to-end encrypted, you can safely back it up every night to a USB stick or cloud drive via `cron` (`crontab -e`):
```cron
# Copy encrypted workshop sync file every night at 23:30 (keeps 14 days)
30 23 * * * cp /var/lib/bikefix/workshop-sync.json /mnt/usb-backup/workshop-sync-$(date +\%F).json && find /mnt/usb-backup -name 'workshop-sync-*.json' -mtime +14 -delete
```

---

## 6. Offline Conflict Resolution, Merges & Tombstones

- **Per-Device Roles & Local Options Preserved**: Syncing never overwrites a device's local role (`shop`, `mechanic`, `receptionist`, `customer`) or display name. Similarly, `/options` feature toggles default to **Just this device (`local`)** and are stripped from outbound sync payloads unless explicitly set to **All devices (`sync`)**.
- **Unified `shopId`**: All staff devices paired to the same workshop sync channel share the same `shopId`, so parts, customers, and booking approvals sync seamlessly across devices.
- **Last-Write-Wins, Additive Merging & Booking Decision Priority**: Concurrent offline edits to different jobs, bikes, customers, parts, or pages merge cleanly without clobbering each other; edits to the same record resolve by newest `updatedAt` (with conflict resolution modes `local`, `cloud`, or `ask` on `/sync`), and accepted/rejected booking decisions (`booking.decidedAt`) + `sharing.editorSecret` are preserved across merges so Pending Approval clears consistently on all staff screens.
- **Deletion Tombstones (`deleted*Ids`)**: Deleting a bike, customer, part, job, or page records its ID + timestamp in tombstones. When an offline device reconnects, tombstones win over older copies so deleted records do not resurrect.

---

## 7. Markdown Security & Progressive Images

### Safe Markdown for Shop Pages
- Bike shop pages (`shopPages`) are stored as **Markdown** (existing HTML pages imported from site JSON are converted automatically via [`src/markdown.js`](./src/markdown.js)).
- When displayed to customers on `HomeView`, Markdown is rendered through an **XSS-safe renderer** that escapes raw HTML and strips dangerous URLs (`javascript:`, `data:text/html`, etc.).

### Client-Side 3-Tier Progressive Images
Images uploaded for shop pages are processed **100% client-side** in [`src/imageProcessor.js`](./src/imageProcessor.js) before saving or syncing:
- **Crop & Focal Point**: Aspect-ratio presets (`original`, `16:9`, `4:3`, `1:1`, `3:4`, or custom) with X/Y focal sliders and optional **Black & White** filter.
- **3 Progressive Tiers**:
  1. `imageThumb` — tiny `20px` wide blurry placeholder shown immediately.
  2. `image512` — `512px` wide medium image loaded first.
  3. `image` — capped at **`1024px`** max width, loaded automatically only when displayed wider than `512px`.
- Parts also support compact max `200×200` Base64 thumbnails published in `shop_public` and displayed in the catalogue & customer part picker.

---

## 8. CSV Formats (Parts & Customers) & Customer Menu

### 8.1 Parts CSV Format *(Bike Shop Staff)*
A header-only CSV template is available at [`public/parts-template.csv`](./public/parts-template.csv) (and via the **CSV Template** button on `/parts` and the `/jobs` Parts panel):

```csv
Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode,Visible to Customer
```

- **Collapsible Category Picker & Weight Sorting**: Hyphen-separated categories (e.g. `Transmission - Cassettes/Freewheels - 9 Speed`) render as compact wrapping category buttons that drill down to subcategories and parts, sorted by numeric `Weight` ascending, with raw HTML/Markdown syntax stripped from picker descriptions, inline `+ Add` / `−` quantity buttons, and a quick link to `/parts`.
- **`Visible to Customer`** *(also accepts `Customer Menu`, `Customer Selectable`, or `Public`)*: Set to `Yes`, `true`, `1`, or `Y` to include the row on the shop's public **Customer Menu**; leave blank or `No` for internal workshop-only items.
- **Internal Fields**: `Cost`, `Supplier_ID`, `Supplier Part No`, `Last Order`, `Ordered by`, and `Barcode` stay strictly in encrypted workshop sync (`privateParts`) and are never included in `shop_public`.

### 8.2 Customers CSV Format *(Bike Shop Owner & Receptionist only)*
A header-only 42-column Customer CSV template can be downloaded (or exported from existing data) via **`/customers`** (or the Customers panel on `/jobs`):

```csv
Workshop ID,External ID,First Name,Last Name,Email,Phone Number,Landline,Address Line 1,Address Line 2,Town,Postcode,Notes,Bike Name 1,Bike Make 1,Bike Model 1,Bike Year 1,Bike Type 1,...,Bike Name 6,Bike Make 6,Bike Model 6,Bike Year 6,Bike Type 6
```

- Exports up to 6 bikes per customer into `Bike Name 1..6`..`Bike Type 1..6`; imports all populated bike slots dynamically (including `7+` numbered columns if present, same-row bikes sharing a label, partial slots with `Bike Year`/`Bike Type`/`Bike Notes`, plus legacy single-bike headers), deduplicating customers and pre-existing bikes idempotently on re-import.
- Restricted strictly to **Bike Shop Owner** and **Receptionist** roles (hidden from Mechanics and Customers) and synced across workshop devices inside the encrypted `bikes` bucket.

---

## 9. Backups, Recovery & Troubleshooting

- **Export / Selective Import JSON Backups (`/sync`)**: Export your full local state as plain JSON or encrypted with an AES-256-GCM (`ENC:...`) passphrase (exporting sync settings without plaintext passphrases), and selectively choose which sections to import when restoring.
- **Replacing a Lost Device**: Install Bikefix on the new device, go to `/sync`, enter your **Sync Channel Code** + **Master Encryption Passphrase** (or scan the QR code from another paired workshop device), and pull all 4 buckets. If replacing the Shop Owner device, unlock the wrapped Owner ECDSA signing key using your offline 24-digit Recovery Code (or encrypted JSON backup).
- **Moving to a New Raspberry Pi**: Copy `/var/lib/bikefix/workshop-sync.json` to the new Pi, start `lan-sync-server.js`, and update the LAN URL in `/sync` (or keep the same static IP).
- **Important — Never Lose Your Master Passphrase**: Because Bikefix is zero-knowledge, neither Firebase nor your Raspberry Pi can decrypt your workshop buckets without your Master Passphrase. Store a written copy in a safe place at the shop.
