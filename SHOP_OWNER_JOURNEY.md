# Bikefix Bike Shop Owner Journey & Where Your Workshop Data Lives

Welcome to **Bikefix for Bike Shops**. Bikefix is designed so you **own 100% of your workshop data**, keep working even if the shop's internet goes down, collaborate live across reception PCs and mechanic tablets, and publish a cryptographically verified public storefront — **without ever exposing your customer list, jobs, or wholesale costs to the cloud**.

This guide walks you through setting up and running your bike shop on Bikefix, and explains **exactly where every piece of your workshop's data lives and who can see it**.

> **Related Documentation:** [README](./README.md) · [Customer Journey](./CUSTOMER_JOURNEY.md) · [Technical Data Architecture & Raspberry Pi Setup (`DATA.md`)](./DATA.md)

---

## The Golden Rule: Two Strictly Separated Data Worlds

Bikefix splits your workshop into **two completely separate channels**:

```mermaid
flowchart TB
    subgraph ShopDevices["Your Workshop Devices (Always Local-First)"]
        Owner["Bike Shop Owner<br/>(Full Workshop + Pages + Parts)"]
        Reception["Receptionist PC<br/>(In-Shop / Ready / Handover)"]
        Mechanic["Mechanic Tablet<br/>(Focused To-Do Queue)"]
    end

    subgraph PrivateChannel["1. PRIVATE WORKSHOP DATA (Zero-Knowledge AES-256-GCM ENC:...)"]
        CloudSync["Cloud Backup / Sync<br/>Firestore: workshop_sync/{syncCode}"]
        PiSync["OR Local Shop Wi-Fi Server<br/>Raspberry Pi / Mini PC<br/>4 Sharded ENC: Buckets<br/>(jobs, bikes, parts, pages)"]
    end

    subgraph SharedChannel["2. PER-CUSTOMER SHARED JOBS (Zero-Knowledge AES-256-GCM ENC:...)"]
        ShareDoc["shared_jobs/{docId}<br/>& job_chats/{docId}<br/>(Private costs & suppliers STRIPPED)"]
    end

    subgraph PublicChannel["3. PUBLIC STOREFRONT (Signed-Only ECDSA P-256 — No Encryption)"]
        ShopPub["shop_public/{shopId}<br/>& shop_pages/{pageId}<br/>Shop Name, Map Pin, Hours,<br/>Markdown Pages & Customer Menu ONLY"]
    end

    ShopDevices <-- "Encrypted with your<br/>Master Passphrase" --> CloudSync
    ShopDevices <-- "Encrypted with your<br/>Master Passphrase (LAN only)" --> PiSync
    ShopDevices <-- "Encrypted per job<br/>with Share Key" --> ShareDoc
    ShareDoc <-- "Only readable by that<br/>specific customer" --> Customer["Customer's Phone"]
    Owner -- "Explicitly published<br/>& ECDSA-signed" --> ShopPub
    ShopPub -- "Read-only & verified<br/>by customers & MCP AI" --> Public["Customers & Map Discovery"]
```

1. **Private Internal Workshop Data (Encrypted `ENC:...`):** All jobs, bikes, customer names/phones/emails, wholesale part `cost`, supplier IDs/part numbers, order history, barcodes, internal notes, non-public parts, and draft pages. Encrypted in your browser with your **Master Encryption Passphrase** before leaving any device.
2. **Public Storefront (`shop_public/{shopId}`, Signed-Only):** Your shop name, map pin, opening hours, public phone, published Markdown pages, and **only** parts explicitly ticked **Show on Customer Menu** (with all private cost/supplier fields stripped). Not encrypted (so customers can browse without a password), but signed with your shop's **ECDSA P-256** private key so nobody can forge your prices or impersonate your workshop.

---

## Step-by-Step Bike Shop Owner Journey

### Step 1: Set Up Your Workshop Identity, Opening Hours & Map Pin (`/jobs` & `/login`)

1. Open **`/jobs`** and select the **Bike Shop Owner** role.
2. Enter your personal **Display Name** (e.g. `Marcus`), your **Shop Name**, **Phone**, **Email**, and **Opening Hours** (e.g. `Mon–Fri 09:00–18:00, Sat 10:00–16:00`).
3. Visit **`/login`** (or click **Set Map Pin** in the Pages panel) to drop your **8-character Geohash Map Pin** on the interactive OpenStreetMap map.
4. Notice the **Data Safety Warning** banner at the top of `/jobs`: it remains visible until you either configure sync (`/sync`) or export a local backup so your workshop data is never left unprotected on a single browser.

> **Where is my shop's data at this step?**
> - Stored **100% locally** on your browser (`bikefix_local_first_v1` in `localStorage`, automatically spilling over to IndexedDB when large).
> - Your browser also generates a unique **ECDSA P-256** cryptographic signing keypair (kept locally in Web Crypto storage) used to sign your parts, pages, sync writes, and storefront.
> - **Nothing is online or visible to customers yet.**

---

### Step 2: Build Your Parts Catalogue & Private Workshop Costs (`/jobs` → `Parts`)

1. Click **`Parts`** in the `/jobs` header to manage your shop's parts and services.
2. **Add individually or bulk-import via CSV:**
   - Click **CSV Template** to download [`public/parts-template.csv`](./public/parts-template.csv) (`Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode,Visible to Customer`).
   - Hyphen-separated categories (e.g. `Transmission - Chains - 11 Speed`) automatically build collapsible nested folders in both the Parts panel and the job part picker.
   - Parts matching a bike's make are automatically prioritized at the top of the part picker when creating or editing jobs.
3. **Control what customers see vs. what stays internal:**
   - Tick **Show on Customer Menu** (or set `Visible to Customer` to `Yes` in CSV) to include an item on your public booking menu. Ticking it opens a full **Markdown editor with live preview** for rich customer-facing job descriptions (imported HTML descriptions are automatically converted to safe Markdown and enabled on the Customer Menu).
   - Workshop-only fields — **`Cost`**, **`Supplier ID`**, **`Supplier Part No`**, **`Last Order`**, **`Ordered by`**, **`Barcode`**, and **`Internal Notes`** — are automatically separated into **`privateParts[partId]`**. Staff see them on `/jobs` and `/job/:id`, while Bikefix **strictly strips them** from `shop_public` and customer-shared jobs.
   - Every saved or imported part is automatically **ECDSA-signed** with your shop keypair.

> **Where is my shop's data at this step?**
> - Public-eligible part fields (`parts`) and confidential wholesale/supplier records (`privateParts`) both live locally on your device.
> - When you enable workshop sync, both sync **inside your AES-256-GCM encrypted `parts` channel** so staff devices see everything while the cloud/LAN server sees only `ENC:...` ciphertext.
> - Confidential `privateParts` fields are **never** published to `shop_public` and **never** sent to customers.

---

### Step 3: Create or Import Your Storefront Pages (`/jobs` → `Pages`)

1. Click **`Pages`** in the `/jobs` header (visible only to the **Bike Shop Owner** role).
2. Write custom Markdown pages for any URL (`/`, `/repairs`, `/servicing`, `/contact`, etc.).
   - Uploaded images are processed **100% in your browser** (aspect-ratio crop, focal point, optional B&W) into **3 progressive tiers** (`20px` blurry placeholder `imageThumb`, `512px` `image512`, and `1024px` max `image`). Small preview thumbnails appear directly in your pages list.
   - All Markdown is rendered through an XSS-safe renderer on customer views.
3. **Transitioning from existing site pages?**
   - Click **Import Current Pages** (or **Import Pages JSON**) to import existing site pages into your shop (including transitioning Bikefix's default `shop_bikefix` storefront without duplicating cards). Edit them locally, preview them via the **Preview** link, and publish when ready.

> **Where is my shop's data at this step?**
> - Drafts and edits live locally (and inside your encrypted workshop sync once enabled).
> - Pages become publicly visible to customers only when published.

---

### Step 4: Publish Your Storefront & Appear on the Customer Map

1. Click **Publish Public Share** (in the `Pages` panel) or **Sync Customer Menu to Cloud** (in `Parts` or `/sync`).
2. **4-Point Public Map Listing Gate:** To prevent half-finished shops from showing up on the customer map, your shop is listed on the map only once **all four** conditions are met:
   1. **Shop Location:** Valid 8-character geohash map pin set.
   2. **Opening Hours:** Non-empty opening hours entered.
   3. **Customer Menu:** At least 1 part/service marked **Show on Customer Menu**.
   4. **Published to Cloud:** Published to `shop_public/{shopId}`.
3. **Built-in AI Assistant Discovery (Public MCP Server):** Once published, your ECDSA-verified opening hours, location, pages, and Customer Menu are also automatically discoverable via Bikefix's read-only **Public MCP Server** (`/mcp` and `npm run mcp:public`) — enabling customers using AI assistants to find your shop, check service prices, and get a booking link, with cryptographic signature verification on every single item.

> **Where is my shop's data at this step?**
> - **Public (`shop_public/{shopId}` & `shop_pages/{pageId}`):** Plain JSON signed with your shop's ECDSA P-256 key, containing *only* shop name, map pin, opening hours, public phone, published pages, and Customer Menu items.
> - **Strictly Excluded:** Jobs, bikes, customer PII, wholesale costs, supplier part numbers, internal notes, and non-Customer-Menu parts **never** enter `shop_public`.

---

### Step 5: Connect Your Workshop Team — Cloud Sync or Local Shop Wi-Fi (`/sync`)

Go to **`/sync`** to keep your Owner laptop, Reception PC, and Mechanic tablets in sync in real time. You can choose **Cloud Sync**, **Local Shop Wi-Fi Sync (zero cloud!)**, or both:

#### Option A: Encrypted Cloud Sync (Firebase Firestore)
1. Enter and save a strong **Master Encryption Passphrase** and note your **Sync Channel Code**.
2. Every field of your workshop state (profile, settings, bikes, parts, privateParts, shopPages, jobs, and deletion tombstones) is encrypted inside your browser (`AES-256-GCM`, `ENC:...`) and synced via Firestore `workshop_sync/{syncCode}`.

#### Option B: Local Shop Wi-Fi Sync (Raspberry Pi / Reception PC — No Cloud Needed)
1. Run `node scripts/lan-sync-server.js` (or `npm run lan-sync`) on any always-on shop computer or Raspberry Pi (see [**DATA.md §5**](./DATA.md#5-setting-up-a-raspberry-pi-or-mini-server-local-wi-fi-sync) for `systemd` auto-start and HTTPS tips).
2. Enter the server's Wi-Fi URL (e.g. `http://192.168.1.50:8787`) in `/sync` and click **Save & Test LAN**.
3. The LAN server stores **only** 4 sharded encrypted buckets (`jobs`, `bikes`, `parts`, `pages`) in `.workshop-sync-data.json`, verifies ECDSA P-256 signatures on every write (`401`/`403` for unauthorized devices), and pushes live updates over Server-Sent Events (SSE).

#### Pairing Additional Staff Devices with QR Code
1. On your configured device, toggle **Pair Another Device** on `/sync`.
2. Scan the offline ISO/IEC 18004 **QR code** from a mechanic's tablet or reception PC (or open the pairing link `#sync?code=...&pass=...`).
3. **What syncs vs. what stays per-device:**
   - **Stays Local to Each Device:** Each device keeps its own **Role** (`Owner` / `Receptionist` / `Mechanic`) and its own staff **Display Name** — pairing never turns a mechanic's tablet into an owner dashboard or overwrites who is logged in on that screen.
   - **Synced & Merged Automatically:** All jobs, bikes, parts, private costs/suppliers, shop pages, deletion tombstones, and all workshop/app settings sync automatically.
   - **Additive Merging & Conflict Prompt:** If two devices created different parts or pages while offline, Bikefix **merges them additively** so nothing is lost. If the two devices have conflicting **Shop Names** or **Opening Hours**, Bikefix prompts you to choose which value should represent the shop.

> **Where is my shop's data at this step?**
> - Full local copy on every paired shop device (`localStorage` / IndexedDB) so every screen keeps working offline.
> - Encrypted `ENC:...` ciphertext only on Firestore (`workshop_sync/{syncCode}`) and/or your shop's Raspberry Pi (`.workshop-sync-data.json`). Even if the Raspberry Pi's SD card is stolen or someone inspects Firestore directly, zero customer or workshop data can be read without your Master Passphrase.

---

### Step 6: Run Day-to-Day Operations Across Staff Roles (`/jobs` & `/job/:id`)

Each staff member switches their own device to the role that matches their workstation (click the role badge in the header):

| Role | Default View | Primary Focus | Parts & Private Costs | Shop Pages Editor |
| :--- | :--- | :--- | :---: | :---: |
| **Bike Shop Owner (`shop`)** | `Workshop` | All jobs, all statuses, bikes, search, parts, margins, storefront publishing | Full access (incl. private costs & CSV) | **Yes** |
| **Receptionist (`receptionist`)** | `Reception` | Bikes currently in shop, `Ready` bikes prioritized at top, **Customer Name & Phone** at top of `+ Job`, one-click `Collected` handover, **Print Tag** & **Print Receipt** | Full staff parts access | No |
| **Mechanic (`mechanic`)** | `To-Do` | Focused queue of jobs currently marked `ToDo`, bike-make prioritized part picker, labour logging, status updates | Full staff parts access | No |
| **Customer (`customer`)** | `My Bikes` | Personal bikes, service history, booking from shop Customer Menu, tracking shared jobs | Customer Menu only (no personal parts list, no private costs) | No |

- **Automatic Phone Linking:** Marking a job `Ready` or `Collected` automatically links the bicycle's saved phone number onto the job so reception can call or text the customer immediately.
- **Printable Workshop Tickets:** Open any job (`/job/:id`) and click **Print Tag** (for hanging on the bike frame) or **Print Receipt** (for customer handover).
- **Deletion Tombstones:** Deleting a bike, part, job, or page records a tombstone (`deletedBikeIds`, `deletedPartIds`, `deletedJobIds`, `deletedShopPageIds`) so offline devices don't accidentally resurrect deleted records when they reconnect.

> **Where is my shop's data at this step?**
> - Every edit saves locally first (instant UI, zero waiting on network), then encrypts and syncs to your paired workshop devices via Cloud Sync and/or your shop LAN server.

---

### Step 7: Accept Customer Bookings, Share Jobs & Chat (`/job/:id`)

1. **Incoming customer booking:** Click **Import** on `/jobs` and paste the customer's Share Link (or scan their QR code). The job decrypts directly in your browser and appears in your workshop queue.
   - Review the customer's requested drop-off time, then either click **Accept Job** (with your confirmed drop-off time) or **Reject Job** (with a reason). The customer gets a live update on their phone.
2. **Walk-in job created at reception:** Open the job and click **Share** to generate an encrypted Share Link / QR code for the customer:
   - **Customer View & Chat (`ro=1`)** *(recommended for walk-ins)*: Customer sees live status, parts/labour total, and can chat — but cannot overwrite workshop fields.
   - **Co-Editor Invite (`job_invites/{token}`)**: Single-use cryptographic token if you want to grant write access to a collaborator.
3. **End-to-End Encrypted Job Chat:** Send status updates or approve extra work directly inside `/job/:id`. Both sides verify each message's ECDSA signature, and notifications fire only when messages come from the other party's key.

> **Where is my shop's data at this step?**
> - Only that single repair ticket (plus its linked bike and **public-only** service line items) is encrypted with the job's Share Key and stored in Firestore `shared_jobs/{docId}` and `job_chats/{docId}/messages/{msgId}`.
> - Your wholesale `cost`, `supplierId`, `supplierPartNo`, `lastOrder`, `orderedBy`, `barcode`, `internalNotes`, other customers, and other jobs are **never** included in shared job documents.

---

### Step 8: Backups, Recovery & Protecting Your Master Passphrase (`/sync`)

Bikefix's automated production test suite verifies **field-by-field** cloud encryption & restoration across every entity (Profile, Settings, Bikes, Parts, Private Parts, Shop Pages, Jobs, and Tombstones) in real cross-browser tests. To keep your workshop 100% resilient:

1. **Keep Cloud Sync or LAN Sync Active:** Every change is continuously encrypted and synced across all paired devices.
2. **Download Periodic File Backups:** Click **Export Backup** (on `/jobs`) or **Export JSON Backup** (on `/sync`) — leave the passphrase blank for plain JSON or set a passphrase for AES-256-GCM `ENC:...` encryption.
3. **Automated Raspberry Pi Nightly Backups:** If running the LAN sync server, copy `/var/lib/bikefix/workshop-sync.json` nightly via `cron` to a USB drive or off-site storage (see [DATA.md §5.7](./DATA.md#57-automated-nightly-backups-on-the-raspberry-pi)). Because the file is already end-to-end encrypted, copying it anywhere is safe.
4. **Replacing a Broken PC or Tablet:** Open Bikefix on the new machine, go to `/sync`, scan the QR code from another paired device (or enter your Sync Channel Code + Master Passphrase), and your entire workshop restores cleanly.

> **Critical — Protect Your Master Encryption Passphrase:**
> Because Bikefix is truly zero-knowledge, **neither Bikefix nor Firebase can decrypt your workshop data or reset your Master Passphrase**. Write a copy down and keep it in your shop safe or password manager.

---

## At-a-Glance: Where Every Piece of Workshop Data Lives

| Workshop Data | Visible to Shop Staff? | Visible to Customers? | Where Stored? | Encrypted (`ENC:...`)? | Signed (ECDSA P-256)? |
| :--- | :---: | :---: | :--- | :---: | :---: |
| **All Workshop Jobs (`jobs`)** | Yes | Only the single job explicitly shared with that customer | Local + `workshop_sync/{code}` (Cloud &/or LAN `jobs` bucket) | **Yes** | **Yes** |
| **Customer Bikes & Service History (`bikes`)** | Yes | Only their own shared bike | Local + `workshop_sync/{code}` (Cloud &/or LAN `bikes` bucket) | **Yes** | **Yes** |
| **Customer Names, Phones & Emails** | Yes | Only their own shared job | Local + `workshop_sync/{code}` & `shared_jobs/{docId}` | **Yes** | **Yes** |
| **Wholesale Costs, Suppliers, Barcodes & Internal Notes (`privateParts`)** | Yes | **Never** (strictly stripped) | Local + `workshop_sync/{code}` (Cloud &/or LAN `parts` bucket) | **Yes** | **Yes** |
| **Workshop-Only Parts (`customerSelectable: false`)** | Yes | **Never** (except if added to a specific job's line items) | Local + `workshop_sync/{code}` (Cloud &/or LAN `parts` bucket) | **Yes** | **Yes** |
| **Customer Menu Parts (`customerSelectable: true`)** | Yes | **Yes** (public storefront & MCP) | Local + `workshop_sync/{code}` + `shop_public/{shopId}` | Public in `shop_public` | **Yes** |
| **Published Shop Pages (`shopPages`)** | Owner edits; all view | **Yes** (when shop selected) | Local + `workshop_sync/{code}` + `shop_public/{shopId}` & `shop_pages/{pageId}` | Public in `shop_public` | **Yes** |
| **Shop Name, Map Pin & Opening Hours** | Yes | **Yes** (once published) | Local + `workshop_sync/{code}` + `shop_public/{shopId}` | Public in `shop_public` | **Yes** |
| **Shared Customer Job & Chat** | Yes | Only that specific customer | Local + `shared_jobs/{docId}` + `job_chats/{docId}/messages` | **Yes** | **Yes** |
| **Device Role & Staff Display Name** | Per-device only | Display name only if placed on a shared job | Local device only (never overwritten by sync) | Local only | — |

---

**Next:** Want to see the experience from your customers' perspective? Read the [**Customer Journey & Data Guide**](./CUSTOMER_JOURNEY.md). Ready to set up a Raspberry Pi LAN server or inspect exact Firestore rules and schemas? Read [**DATA.md**](./DATA.md).
