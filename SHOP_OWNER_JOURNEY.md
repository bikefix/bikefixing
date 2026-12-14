# Bikefix Bike Shop Owner Journey & Where Your Workshop Data Lives

> **TL;DR:** Bikefix lets you run your whole bike shop while keeping your data 100% yours — and it keeps working even if the shop internet goes down. Set up your shop, add your parts (your wholesale costs and suppliers stay completely hidden from customers), and publish your public page so local riders can find you and book in. Online bookings land in a **Pending Approval** list, and walk-in customers scan a fresh QR code at the front desk so their ticket pops right open on your computer and goes straight to the mechanic's To-Do queue. Once accepted, only your shop can edit the job while you and the customer keep chatting, and when finished you digitally sign it off so a verified record stays permanently in that bike's history. Owner, Reception, and Mechanic screens can sync over the cloud or privately over your own shop Wi-Fi. Keep your Master Passphrase and Recovery Code somewhere safe, because nobody else can unlock your backups.

Welcome to **Bikefix for Bike Shops**. Bikefix is designed so you **own 100% of your workshop data**, keep working even if the shop's internet goes down, collaborate live across reception PCs and mechanic tablets (via Cloud Sync **or** 100% on your shop's Local Wi-Fi LAN), receive encrypted online customer bookings straight into a **Pending Approval** queue, and publish a cryptographically verified public storefront — **without ever exposing your customer directory, jobs, or wholesale costs to the cloud**.

This guide walks you through setting up and running your bike shop on Bikefix, and explains **exactly where every piece of your workshop's data lives and who can see it**.

> **Related Documentation:** [README](./README.md) · [Customer Journey](./CUSTOMER_JOURNEY.md) · [Technical Data Architecture & Raspberry Pi Setup (`DATA.md`)](./DATA.md)

---

## The Golden Rule: Three Strictly Separated Channels

Bikefix splits your workshop into cleanly isolated channels:

```mermaid
flowchart TB
    subgraph ShopDevices["Your Workshop Devices (Always Local-First)"]
        Owner["Bike Shop Owner<br/>(Workshop + /customers + /parts + /pages)"]
        Reception["Receptionist PC<br/>(Pending Approval + /customers + Handover)"]
        Mechanic["Mechanic Tablet<br/>(Focused To-Do Queue + Parts)"]
    end

    subgraph PrivateChannel["1. PRIVATE WORKSHOP SYNC (Zero-Knowledge AES-256-GCM ENC:...)"]
        CloudSync["Cloud Backup / Sync<br/>Firestore: workshop_sync/{syncCode}"]
        PiSync["OR Local Shop Wi-Fi Server (LAN Only)<br/>Raspberry Pi / Mini PC<br/>4 Sharded ENC: Buckets<br/>(jobs, bikes+customers, parts+bookingKey, pages)"]
    end

    subgraph CustomerChannel["2. CUSTOMER BOOKING INBOX &amp; SHARED TICKETS (Zero-Knowledge ENC:...)"]
        Inbox["shop_bookings/{shopId}/requests<br/>Sealed with Shop's Public ECDH Key"]
        ShareDoc["shared_jobs/{docId}<br/>& job_chats/{docId}<br/>(Private costs & suppliers STRIPPED)"]
    end

    subgraph PublicChannel["3. PUBLIC STOREFRONT (Signed-Only ECDSA P-256 — No Encryption)"]
        ShopPub["shop_public/{shopId}<br/>& shop_pages/{pageId}<br/>Shop Name, Map Pin, Hours,<br/>Published Pages, Customer Menu &amp; Booking Public Key"]
    end

    ShopDevices <-- "Encrypted with your<br/>Master Passphrase" --> CloudSync
    ShopDevices <-- "Encrypted with your<br/>Master Passphrase (LAN only — 0 cloud workshop docs)" --> PiSync
    Customer["Customer's Phone"] -- "Sealed booking request" --> Inbox
    Inbox -- "Decrypted by Owner / Receptionist" --> ShopDevices
    ShopDevices <-- "Encrypted per job<br/>with Share Key" --> ShareDoc
    ShareDoc <-- "Only readable by that<br/>specific customer" --> Customer
    Owner -- "Explicitly published<br/>& ECDSA-signed" --> ShopPub
    ShopPub -- "Read-only & verified<br/>by customers & MCP AI" --> Public["Customers & Map Discovery"]
```

1. **Private Internal Workshop Data (Encrypted `ENC:...`):** All jobs, bikes, your `/customers` directory, customer names/phones/emails, wholesale part `cost`, supplier IDs/part numbers, order history, barcodes, internal notes, non-public parts, unpublished draft pages, and your shop's private ECDH booking decryption key (`bookingEncryptionPrivateKeyJwk`). Encrypted in your browser with your **Master Encryption Passphrase** before leaving any device.
2. **Per-Customer Bookings & Shared Tickets (Encrypted `ENC:...`):** Sealed incoming booking requests (`shop_bookings/{shopId}/requests`) and individual shared repair tickets (`shared_jobs/{docId}` & `job_chats/{docId}/messages`) — strictly stripped of wholesale costs, supplier details, other customers, and other jobs.
3. **Public Storefront (`shop_public/{shopId}`, Signed-Only):** Your shop name, map pin, opening hours, public phone, published Markdown pages, public ECDH `bookingEncryptionPublicKey`, and **only** parts explicitly ticked **Show on Customer Menu**. Not encrypted (so customers can browse without a password), but signed with your shop's **ECDSA P-256** private key so nobody can forge your prices or impersonate your workshop.

---

## Step-by-Step Bike Shop Owner Journey

### Step 1: Set Up Your Workshop Identity, Billing Info & Map Pin (`/jobs` & `/profile`)

1. Open **`/jobs`** and select the **Bike Shop Owner** role.
2. Enter your personal **Display Name** (e.g. `Marcus`), your **Shop Name**, **Phone**, **Email**, and **Opening Hours** (e.g. `Mon–Fri 09:00–18:00, Sat 10:00–16:00`).
3. Visit **`/profile`** (or `/login`) to:
   - Set your **8-character Geohash Map Pin** using **UK postcode / area lookup**, GPS, or the interactive OpenStreetMap pin picker.
   - Add optional **Invoice Billing Details** (**Business Address**, **VAT Number**, **Payment Terms**) printed automatically on every job invoice (`/jobs/:id/invoice`).
   - Save remembered **Mechanic** and **Receptionist** staff names for quick switching across `/profile` and Switch Role.
4. Notice the **Data Safety Warning** banner at the top of `/jobs`: it remains visible until you either configure sync (`/sync`) or export a local backup so your workshop data is never left unprotected on a single browser.

> **Where is my shop's data at this step?**
> - Stored **100% locally** on your browser (`bikefix_tracker_v1` in `localStorage`, automatically spilling over to IndexedDB when large).
> - Your browser also generates a unique **ECDSA P-256** cryptographic signing keypair (kept locally in Web Crypto storage) used to sign your parts, pages, sync writes, and storefront.
> - **Nothing is online or visible to customers yet.**

---

### Step 2: Build Your Parts Catalogue & Private Workshop Costs (`/parts`)

1. Open **`/parts`** (or click **`Parts`** in the `/jobs` header) to manage your shop's parts and services.
2. **Add individually or bulk-import via CSV:**
   - Click **CSV Template** to download [`public/parts-template.csv`](./public/parts-template.csv) (`Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode,Visible to Customer`).
   - Hyphen-separated categories (e.g. `Transmission - Chains - 11 Speed`) appear as compact wrapping category buttons that drill down to subcategories and parts, ordered by numeric `Weight` with inline `+ Add` / `−` quantity controls (and plain-text previews in picker rows). Parts/jobs also link straight to `/parts` when adding new catalogue items.
   - Parts matching a bike's make are automatically prioritized at the top of the part picker when creating or editing jobs, and all catalogue changes sync across your workshop devices (`parts` bucket).
   - Optionally attach compact part thumbnails (max `200×200`) shown in the catalogue and customer booking picker.
3. **Control what customers see vs. what stays internal:**
   - Tick **Show on Customer Menu** (or set `Visible to Customer` to `Yes` in CSV) to include an item on your public booking menu. Ticking it opens a full **Markdown editor with live preview** for rich customer-facing job descriptions (imported HTML descriptions are automatically converted to safe Markdown and enabled on the Customer Menu).
   - Workshop-only fields — **`Cost`**, **`Supplier ID`**, **`Supplier Part No`**, **`Last Order`**, **`Ordered by`**, **`Barcode`**, and **`Internal Notes`** — are automatically separated into **`privateParts[partId]`**. Staff see them internally, while Bikefix **strictly strips them** from `shop_public` and customer-shared jobs.
   - Every saved or imported part is automatically **ECDSA-signed** with your shop keypair.

> **Where is my shop's data at this step?**
> - Public-eligible part fields (`parts`) and confidential wholesale/supplier records (`privateParts`) both live locally on your device.
> - When you enable workshop sync, both sync **inside your AES-256-GCM encrypted `parts` bucket** so staff devices see everything while the cloud/LAN server sees only `ENC:...` ciphertext.
> - Confidential `privateParts` fields are **never** published to `shop_public` and **never** sent to customers.

---

### Step 3: Manage Your Customer Directory (`/customers`)

1. Open **`/customers`** (accessible only to **Bike Shop Owner** and **Receptionist** — hidden from Mechanics and Customers).
2. Search, add, edit, or delete customer records (auto-backfilled and deduplicated from bikes and jobs, indexed and paginated for fast live search across thousands of customers, and synced across devices inside the encrypted `bikes` bucket).
3. **Bulk Customer CSV Import & Export:** Click **CSV Template** (or **Export CSV**) to use the 42-column multi-bike format (`Workshop ID, External ID, First Name, Last Name, Email, Phone Number, Landline, Address Line 1, Address Line 2, Town, Postcode, Notes`, plus `Bike Name 1..6`..`Bike Type 1..6`) and **Import CSV** to import customers and all of their populated bikes (including 7+ columns and legacy single-bike CSVs) with idempotent re-import deduplication.
4. Click **`+ Book In`** beside any customer to jump straight into `/jobs/new` pre-filled with that customer and their saved bikes.

> **Where is my shop's data at this step?**
> - Stored locally and synced strictly inside your AES-256-GCM encrypted **`bikes` bucket** (`workshop_sync`) with `deletedCustomerIds` tombstones.
> - **Never** published into `shop_public` or visible to other customers.

---

### Step 4: Create Storefront Pages & Publish to the Public Map (`/pages`)

1. Open **`/pages`** (visible only to the **Bike Shop Owner** role) to write custom Markdown pages for any URL (`/`, `/repairs`, `/servicing`, `/contact`, etc.).
   - **Draft vs. Published:** Mark works-in-progress as **Draft** (`published: false`) so they stay strictly inside your encrypted private `pages` bucket and are excluded from `shop_public` until published.
   - Uploaded images are processed **100% in your browser** (aspect-ratio crop, focal point, optional B&W) into **3 progressive tiers** (`20px` blurry placeholder `imageThumb`, `512px` `image512`, and `1024px` max `image`).
   - Click **Import Current Pages** (or **Import Pages JSON**) to migrate existing site pages cleanly.
2. Click **Publish Public Share** (on `/pages`) or **Sync Customer Menu to Cloud** (on `/parts` or `/sync`).
3. **4-Point Public Map Listing Gate:** To prevent half-finished shops from showing up on the customer map, your shop is listed on the map only once **all four** conditions are met:
   1. **Shop Location:** Valid 8-character geohash map pin set.
   2. **Opening Hours:** Non-empty opening hours entered.
   3. **Customer Menu:** At least 1 part/service marked **Show on Customer Menu**.
   4. **Published to Cloud:** Published to `shop_public/{shopId}`.
4. **Automatic Booking Inbox Key & MCP Discovery:**
   - Publishing automatically includes your shop's public **ECDH `bookingEncryptionPublicKey`** (keeping the private decryption key strictly local + encrypted for Receptionist devices) so customers can send sealed bookings directly into your **Pending Approval** queue — or confirm immediately if you turn on **Instant Booking** in **`/options`**.
   - **Instant Booking (Optional, `/options`):** When enabled, Bikefix records the active date (`instantBookingSince`), republishes your signed `shop_public` policy, and lets the server verify and stamp incoming requests so customers receive instant confirmation with their preferred drop-off time even while your workshop devices are offline. When a shop device reconnects, stamped bookings import directly into **Booked** (skipping Pending Approval), and you can still **Reschedule** the confirmed drop-off time or **Cancel** the booking at any time from the job page.
   - Your ECDSA-verified opening hours, location, pages, and Customer Menu are also discoverable via Bikefix's read-only **Public MCP Server** (`https://bikefix.co.uk/mcp` and `npm run mcp:public`).
   - You can delist/remove your public shop data anytime via a private-key-signed removal without losing local workshop records.

> **Where is my shop's data at this step?**
> - **Public (`shop_public/{shopId}` & `shop_pages/{pageId}`):** Plain JSON signed with your shop's ECDSA P-256 key, containing *only* shop name, map pin, opening hours, public phone, published pages, Customer Menu items, and `bookingEncryptionPublicKey`.
> - **Strictly Excluded:** Jobs, bikes, `/customers` PII, draft pages, wholesale costs, supplier part numbers, internal notes, `bookingEncryptionPrivateKeyJwk`, and non-Customer-Menu parts **never** enter `shop_public`.

---

### Step 5: Connect Your Workshop Team — Cloud Sync or Local Shop Wi-Fi (`/sync`)

Go to **`/sync`** to keep your Owner laptop, Reception PC, and Mechanic tablets in sync in real time. You can choose **Cloud Sync**, **Local Shop Wi-Fi Sync (zero cloud workshop data!)**, or both:

#### Option A: Encrypted Cloud Sync (Firebase Firestore)
1. Enter and save a strong **Master Encryption Passphrase** and note your **Sync Channel Code**.
2. Every field of your workshop state (profile, settings, bikes, customers, parts, privateParts, shopPages, jobs, booking private key, and deletion tombstones) is gzip-compressed, encrypted inside your browser (`AES-256-GCM`, `ENC:...`), and synced via sharded Firestore `workshop_sync/{syncCode}` buckets (with automatic >1 MiB chunking).

#### Option B: Local Shop Wi-Fi Sync + Hybrid Customer Firebase (Recommended for Maximum Privacy!)
1. Run `node scripts/lan-sync-server.js` (or `npm run lan-sync`) on any always-on shop computer or Raspberry Pi (see [**DATA.md §5**](./DATA.md#5-setting-up-a-raspberry-pi-or-mini-server-local-wi-fi-sync) for `systemd` auto-start and HTTPS tips).
2. Enter the server's Wi-Fi URL (e.g. `http://192.168.1.50:8787`) in `/sync`, click **Save & Test LAN**, and leave **Enable Cloud Sync** unchecked.
3. The LAN server stores **only** 4 sharded encrypted buckets (`jobs`, `bikes`, `parts`, `pages`) in `.workshop-sync-data.json`, verifies ECDSA P-256 signatures on every write (`401`/`403` for unauthorized/revoked devices), and pushes live updates over Server-Sent Events (SSE). **Zero `workshop_sync` docs are ever written to Firebase!**
4. **Customers still book & chat live over Firebase:** Even in LAN-only staff mode, Receptionist receives sealed customer bookings (using the LAN-synced booking private key), and both Receptionist and Mechanic devices automatically register their ECDSA keys on `shared_jobs/{docId}` via the LAN-synced `editorSecret` so they can update statuses, add parts, and chat directly with customers live!

#### Pairing Additional Staff Devices & Revoking Lost Tablets
1. On your configured device, toggle **Pair Another Device** on `/sync` and scan the offline **QR code** from a mechanic's tablet or reception PC (`#sync?code=...&pass=...`).
2. **What syncs vs. what stays per-device:**
   - **Stays Local to Each Device:** Each device keeps its own **Role** (`Owner` / `Receptionist` / `Mechanic`) and its own staff **Display Name** — pairing never overwrites who is logged in on that screen.
   - **Owner Signing Key Isolation:** Paired Receptionist and Mechanic devices do **not** receive your Owner ECDSA signing private key (it is double-wrapped under your offline **24-digit Recovery Code**).
   - **Revoking a Lost Tablet:** Under **Connected Devices** on `/sync`, generate your 24-digit Recovery Code once and store it offline. If a tablet is lost or stolen, click **Revoke** + enter the Recovery Code to immediately revoke its key on Cloud/LAN and rotate your Master Encryption Passphrase.

---

### Step 6: Run Day-to-Day Operations Across Staff Roles (`/jobs`, `/customers`, `/job/:id`, `/jobs/:id/invoice`)

Each staff member switches their own device to the role that matches their workstation (click the role badge in the header):

| Role | Default View | Primary Focus | `/customers` & CSV | Pending Approval | Parts & Private Costs | `/pages` Editor |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: |
| **Bike Shop Owner (`shop`)** | `Workshop` | All jobs first (above Bikes), all statuses, bikes, search, parts, storefront publishing; optional `/options` margins, queue load & booking triage | **Yes** | **Yes** | Full access (incl. private costs & CSV) | **Yes** |
| **Receptionist (`receptionist`)** | `Reception` | Bikes in shop, `Ready` bikes prioritized at top, walk-in inline booking + **Tracking QR**, one-click `Collected` handover, Invoices, **Print Tag** & **Receipt**; optional `/options` desk summary, recall & loaner tags | **Yes** | **Yes** | Full staff parts access | No |
| **Mechanic (`mechanic`)** | `To-Do` | Focused queue of jobs currently marked `ToDo`, bike-make prioritized part picker, labour logging, status updates, direct chat; optional `/options` bundles, bench checklist & quick replies | No | No | Full staff parts access | No |
| **Cyclist (`customer`)** | `My Bikes` | Repair jobs list first, personal bikes & service history, zero-touch booking from Customer Menu, live status/chat, `/notifications` alerts & optional reminders/Passport, read-only Invoices & Receipts | No | No | Customer Menu only (no personal parts, no private costs) | No |

- **Optional Feature Toggles (`/options`):** All 13 workflow enhancements (`shopMargins`, `shopQueueLoad`, `shopBookingTriage`, `recCollectionAlerts`, `recDeskSummary`, `recCustomerRecall`, `mechBundles`, `mechBenchChecklist`, `mechChatTemplates`, `jobActivityLogs`, `custReminders`, `custPassport`, `custSeasonalAlerts`) start **OFF** so staff & cyclists keep an uncluttered interface, and each feature can stay **Just this device (`local`)** or opt in to **All devices (`sync`)**.

- **Self-Booking into Your Own Shop:** If you book your own bike into your own shop, Bikefix detects it automatically and skips Pending Approval (no need to accept your own job).
- **Automatic Phone Linking:** Marking a job `Ready` or `Collected` automatically links the bicycle's saved phone number onto the job so reception can contact the customer immediately.
- **Printable Workshop Tickets & Dedicated Invoices:** Open any job (`/job/:id`) for **Print Tag** (bike frame tag), **Receipt**, or the dedicated printable **Invoice page (`/jobs/:id/invoice`)** with VAT, discounts, Paid toggle, shop billing details, and QR code.

---

### Step 7: Approve Incoming Bookings, Chat, Walk-In QR & Completed Invoices

1. **Zero-Touch Incoming Online Bookings (`Pending Approval`):**
   - When a customer clicks **Send Booking Request** for your shop, their booking arrives **automatically** in the highlighted **Pending Approval** section & filter tab at the top of `/jobs` on both **Bike Shop Owner** and **Receptionist** devices, playing a bicycle freewheel alert sound!
   - Review the requested items and drop-off time, then **Accept** (with your confirmed drop-off time) or **Reject** (with a reason) right inline — or open `/job/:id` to chat first.
   - **Clean handoff & customer edit-lock:** The moment either Owner or Receptionist accepts a booking, **Pending Approval clears**, the **Accept/Reject controls disappear for everyone**, and the job becomes **shop-editable only** (the customer's status, Edit, parts/labour, and workshop log controls lock automatically and staff devices ignore post-acceptance customer overwrites — while **Job Chat** stays completely open!).
   - Pre-shared online bookings omit redundant `Share` / `Tracking QR` buttons on `/jobs` cards and collapse **Backup Sync Link &amp; QR** inside `/job/:id`.
2. **Walk-In Customers Off the Street (Unique Rotating `Desk QR` &amp; Auto-To-Do):**
   - Click **`Desk QR`** in the `/jobs` header (Owner &amp; Receptionist) to display a **unique single-use QR code** (`/shop/:shopSlug/checkin?t=dsk_...`, ticket `#XXXX`) that automatically rotates to a brand-new code after every claimed job so you always get the exact right ticket.
   - The moment a brand-new walk-in customer scans the QR on their phone, they skip role onboarding and immediately claim that exact unique ticket — **the front desk computer automatically closes the QR modal, rotates the QR for the next walk-in, and opens that claimed job** with **Fill Out Walk-In Job &amp; Bike Details** expanded!
   - Fill out the bike make/model/colour/frame number/notes (the customer can also add their name/phone on their phone simultaneously) and click **Save &amp; Send to To-Do Queue** — the job moves straight into the Mechanic's **`To-Do`** queue automatically **even if no parts have been added yet**.
   - *(You can also book walk-ins yourself inline at reception and display/print a per-job **Tracking QR** code (`ro=1`).)*
3. **End-to-End Encrypted Multi-Staff Chat (`/job/:id`):**
   - Pinned right at the top of `/job/:id` (with a speaker icon mute/unmute toggle beside the Send button), Receptionists can confirm drop-off and handover times and Mechanics can ask customers to approve extra parts/quotes — every message is ECDSA-signed by the sender's device key and encrypted with the job's Share Key.
4. **Prominent Completed Invoices &amp; Cryptographic Shop Sign-Off (`Ready` / `Collected` / `filed`):**
   - Clicking anywhere on a job card in `/jobs` opens `/job/:id`. Once a job reaches `Ready`, `Collected`, or `filed`, `/job/:id` displays a prominent **Job Completed — Invoice Ready** (or **Invoice Paid**) callout banner with the final total and an **Open &amp; Print Invoice →** button.
   - Click **Sign Off &amp; Save to Bike History** (with an optional safety-check note such as *"Test ridden, brakes &amp; gears checked"*) to sign a canonical **ECDSA P-256** completion record (`job.signOff`). Signing off does not lock the job at `Ready`: while the bike waits for collection you can still add extras to the invoice (e.g. a lock or light the customer asks for at the counter), and changing billable items simply clears the preliminary sign-off so it re-signs with the final total. Marking the job `Collected` signs it off if needed and locks work/parts/details/logs from accidental changes (while still allowing `Collected → filed` handover, invoice `PAID` updates, and **Job Chat**), displays the sign-off stamp on the invoice, and permanently writes a cryptographically verified service record into `bike.history[]` on both your workshop records and the customer's bike! Customers can also click **Export Bike History** to pass those verified **ECDSA P-256** shop sign-offs to a new owner via **Import Bike History** (without exposing seller contact details).

---

### Step 8: Backups, Recovery & Protecting Your Master Passphrase (`/sync`)

Bikefix's automated test suite verifies **field-by-field** cloud & LAN encryption, 4-device hybrid workflows (`npm run test:e2e:lifecycleLAN`), and restoration across every entity (Profile, Settings, Bikes, Customers, Parts, Private Parts, Shop Pages, Jobs, Invoices, and Tombstones):

1. **Keep Cloud Sync or LAN Sync Active:** Every change is continuously encrypted and synced across all paired devices.
2. **Download Periodic File Backups & Selective Restore:** Click **Export Backup** (on `/jobs`) or **Export JSON Backup** (on `/sync`) — plain JSON or AES-256-GCM `ENC:...` encrypted — and selectively choose which sections to import when restoring.
3. **Automated Raspberry Pi Nightly Backups:** If running the LAN sync server, copy `/var/lib/bikefix/workshop-sync.json` nightly via `cron` to a USB drive or off-site storage (see [DATA.md §5.7](./DATA.md#57-automated-nightly-backups-on-the-raspberry-pi)). Because the file is already end-to-end encrypted, copying it anywhere is safe.
4. **Replacing a Broken PC or Tablet:** Open Bikefix on the new machine, go to `/sync`, scan the QR code from another paired device (or enter your Sync Channel Code + Master Passphrase), and your entire workshop restores cleanly.

> **Critical — Protect Your Master Passphrase & 24-Digit Recovery Code:**
> Because Bikefix is truly zero-knowledge, **neither Bikefix nor Firebase can decrypt your workshop data or reset your Master Passphrase**. Keep written copies of both your Master Passphrase and offline Recovery Code in your shop safe or password manager.

---

## At-a-Glance: Where Every Piece of Workshop Data Lives

| Workshop Data | Visible to Shop Staff? | Visible to Customers? | Where Stored? | Encrypted (`ENC:...`)? | Signed (ECDSA P-256)? |
| :--- | :---: | :---: | :--- | :---: | :---: |
| **All Workshop Jobs (`jobs`) & Invoices** | Yes | Only the single job booked/shared with that customer | Local + `workshop_sync/{code}` (Cloud &/or LAN `jobs` bucket) | **Yes** | **Yes** |
| **Customer Directory (`customers`) & Bikes (`bikes`)** | Owner & Receptionist *(bikes: all staff)* | Only their own shared bike/job | Local + `workshop_sync/{code}` (Cloud &/or LAN `bikes` bucket) | **Yes** | **Yes** |
| **Wholesale Costs, Suppliers, Barcodes & Internal Notes (`privateParts`)** | Yes | **Never** (strictly stripped) | Local + `workshop_sync/{code}` (Cloud &/or LAN `parts` bucket) | **Yes** | **Yes** |
| **Workshop-Only Parts (`customerSelectable: false`)** | Yes | **Never** (except line items added to a specific job) | Local + `workshop_sync/{code}` (Cloud &/or LAN `parts` bucket) | **Yes** | **Yes** |
| **Shop Booking Private Key (`bookingEncryptionPrivateKeyJwk`)** | Owner & Receptionist | **Never** | Local + encrypted `workshop_sync/{code}` (`parts` / `jobs` buckets) | **Yes** | **Yes** |
| **Unpublished Draft Shop Pages (`published: false`)** | Owner | **Never** | Local + encrypted `workshop_sync/{code}` (`pages` bucket) | **Yes** | **Yes** |
| **Customer Menu Parts (`customerSelectable: true`)** | Yes | **Yes** (public storefront & MCP) | Local + `workshop_sync/{code}` + `shop_public/{shopId}` | Public in `shop_public` | **Yes** |
| **Published Shop Pages, Map Pin, Hours & Booking Public Key** | Owner edits; all view | **Yes** (once published) | Local + `workshop_sync/{code}` + `shop_public/{shopId}` & `shop_pages/{pageId}` | Public in `shop_public` | **Yes** |
| **Incoming Sealed Booking Requests** | Owner & Receptionist | Only the customer who sent it | `shop_bookings/{shopId}/requests/{id}` | **Yes** (`ENC:ecdh1:...`) | **Yes** |
| **Shared Customer Job & Chat** | Yes | Only that specific customer | Local + `shared_jobs/{docId}` + `job_chats/{docId}/messages` | **Yes** | **Yes** |
| **Device Role & Staff Display Name** | Per-device only | Display name only if placed on a shared job | Local device only (never overwritten by sync) | Local only | — |

---

**Next:** Want to see the experience from your customers' perspective? Read the [**Customer Journey & Data Guide**](./CUSTOMER_JOURNEY.md). Ready to set up a Raspberry Pi LAN server or inspect exact Firestore rules and schemas? Read [**DATA.md**](./DATA.md).
