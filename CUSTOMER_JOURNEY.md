# Bikefix Cyclist Journey & Where Your Data Lives

> **TL;DR:** You do not need an account or password to use Bikefix. Your bikes and repair history live on your own phone or computer and stay yours forever — even if you switch bike shops. To book a repair, pick a nearby shop and tap book, or just scan the unique QR code at the shop's front desk when you walk in. Once the shop accepts your job, only the shop can edit the job details while you can still watch live progress and chat together. When the repair is finished, the shop digitally signs it off and stamps a verified record permanently into your bike's history. You can also turn on optional reminders, Bike Passport, and browser alerts in `/options` and `/notifications`. All personal details are scrambled before going online, so only you and the shop fixing your bike can read them. Turn on Sync or save a backup file if you ever want to move your history to a new phone.

Welcome to **Bikefix**. Unlike traditional booking portals that lock your bike history behind an account and store all your personal details on someone else's server, Bikefix is **local-first** and **zero-knowledge by default**.

This guide walks you through the entire cyclist experience — from finding a local bike shop and sending a zero-touch encrypted booking, to chatting with reception & mechanics, viewing your final invoice, turning on maintenance reminders & browser alerts, and keeping your bike's lifetime service record — and explains **exactly where your data lives at every step**.

> **Related Documentation:** [README](./README.md) · [Bike Shop Owner Journey](./SHOP_OWNER_JOURNEY.md) · [Technical Data Architecture (`DATA.md`)](./DATA.md)

---

## The Big Picture: Who Has Your Data?

```mermaid
flowchart LR
    subgraph Device["Your Device (Phone / Laptop)"]
        Local["Local Browser Storage<br/>(localStorage / IndexedDB)<br/>Bikes, Frame #, History,<br/>Draft Jobs, Your Location"]
        Key["Device ECDSA P-256 Key<br/>(Signs bookings, updates & chat)"]
    end

    subgraph CloudPrivate["Optional Personal Backup (Zero-Knowledge)"]
        Sync["Cloud Sync Channel<br/>workshop_sync/{syncCode}<br/>AES-256-GCM (ENC:...)"]
    end

    subgraph BookingInbox["Zero-Touch Booking Inbox (Zero-Knowledge)"]
        Inbox["shop_bookings/{shopId}/requests<br/>Sealed with Shop's Public ECDH Key<br/>(ENC:ecdh1:...)"]
    end

    subgraph SharedJob["Shared Repair Ticket (Zero-Knowledge)"]
        JobDoc["shared_jobs/{docId}<br/>& job_chats/{docId}<br/>AES-256-GCM (ENC:...)"]
    end

    subgraph PublicShops["Public Bike Shop Storefronts (Read-Only)"]
        ShopPub["shop_public/{shopId}<br/>Signed Shop Info, Map Pin,<br/>Pages, Customer Menu &amp; Booking Key"]
    end

    PublicShops -- "Downloaded & ECDSA-verified<br/>by your browser" --> Local
    Local <-- "Encrypted with your<br/>Master Passphrase" --> Sync
    Local -- "Sealed to shop's<br/>public ECDH key" --> Inbox
    Inbox -- "Decrypted only by<br/>Owner / Receptionist" --> Shop["Your Chosen Bike Shop"]
    Local <-- "Encrypted with a unique<br/>per-job Share Key" --> JobDoc
    JobDoc <-- "Only readable by you<br/>& the shop staff" --> Shop
```

**Three core privacy promises:**
1. **No account required:** You do not need to create an account, password, or profile on a Bikefix server to track your bikes or book repairs.
2. **Your device is the primary home:** Your bikes, frame numbers, notes, service history, and location start and stay on your own browser (`localStorage` / IndexedDB).
3. **End-to-end encryption whenever personal data leaves your device:** Personal cloud backups, sealed booking requests, shared repair tickets, and chat messages are all encrypted inside your browser (`AES-256-GCM`, prefixed with `ENC:`) *before* touching the cloud. Neither Firebase nor Bikefix can read them.

---

## Step-by-Step Customer Journey

### Step 1: Discover Local Bike Shops & Browse Storefront Pages (`/map`, `/` & `/shop/:slug`)

1. Open Bikefix on **`/`** for the default **Bikefix** storefront, tap the **Map** icon (**`/map`**) to discover nearby bike shops, or visit a shop's direct URL like `/shop/camden-cycles`.
2. On **`/map`**, click **Location** to optionally find shops near you:
   - Click **Use My GPS**, type a **UK postcode / area name**, or enter an 8-character geohash and choose a search radius (`5 km` – `50 km`).
   - Optionally tick **Update location on each visit** or **Download nearby shop info automatically** for offline browsing.
3. Click **View Shop** on any Bikefix shop to open its storefront (`/shop/:slug`), or click **Book** to jump straight into booking a repair (`/shop/:slug/book`). There is no global selected shop to manage or clear outside of booking.
4. **Automatic tamper protection:** Every shop's public storefront, pages, Customer Menu items, and public booking encryption key are signed with that shop's **ECDSA P-256** cryptographic key. Your browser verifies those signatures automatically and rejects forged or tampered listings.
5. **Optional direct chat:** Open a shop and use **Chat** to start an encrypted conversation without first creating a repair job. The conversation remains separate from your bike and repair history.

> **Where is my data at this step?**
> - **Your location (`customerLocation`)** is saved **only on your device** (and inside your own encrypted multi-device sync if you turn that on later). It is **never** sent to bike shops or published publicly.
> - **Public shop pages & menus** are downloaded read-only from `shop_public/{shopId}` / `shop_pages/{pageId}` and cached in your browser's IndexedDB so they load fast and work offline.

---

### Step 2: Set Up Your Cyclist Role & Add Your Bike (`/jobs` & `/options`)

1. Navigate to **`/jobs`** (or click **Options** directly on the Choose Role screen) and select **I'm a Cyclist** (you can switch roles anytime by clicking the role badge in the header; in Cyclist mode the page shows **My Bikes**, with your **Jobs** list shown first and **Bikes** underneath).
2. Click **`+ Add Bike`** under **Bikes** and save your bicycle's details:
   - Make, model, nickname/display name, primary & secondary colour, frame number, your contact details (name, phone, email), notes, and any existing maintenance history.
3. Because bikes are stored separately from jobs, you never have to re-type your bike's details for future repairs.
4. *(Optional)* Open **`/options`** from the header or Choose Role screen to toggle **Bike Maintenance Reminders & Care Log** (per-bike intervals like oiling your chain or checking wear), **Printable Bike Passport & Spend Summary**, or **Seasonal Care Tips**. Every option starts **OFF** and stays on **Just this device** unless you switch it to **All devices (Sync)**.

> **Where is my data at this step?**
> - **100% on your device only** (`bikefix_tracker_v1` in `localStorage`, automatically migrating to IndexedDB if storage grows large).
> - **Zero bytes** have been uploaded to any server or shared with any bike shop.

---

### Step 3: Book a Repair & Send It Automatically to the Bike Shop (`/jobs` or `/jobs/new`)

1. Click **`+ Job`** — or open a shop's direct booking URL (`/shop/:shopSlug/book`).
2. Choose a **Bike Shop** inside the booking form (with search, map, and a **Change shop** button if you want to switch while booking). No shop selection is persisted globally once you leave or finish booking.
   - Cyclists do **not** have to maintain a personal parts list. Picking a shop for a booking automatically loads that shop's ECDSA-verified **Customer Menu** — only the services and parts that shop has published, complete with prices, thumbnails, and formatted descriptions.
3. Select one of your saved bikes (or create a new one), pick the services or parts you need, review the auto-calculated **Max price before contacting you** (default 10% above selected items until you edit it), add any notes about the issue, and enter **When can you bring the bike in?** (your requested drop-off time).
4. Click **Send Booking Request**:
   - After saving a job, Bikefix also offers browser alerts via **`/notifications`** so you can choose which alerts to receive (`Bike Ready`, `Awaiting Cyclist`, `Messages`, `Booking Confirmation & Sign-Off`, and bicycle freewheel sound).
   - **Automatic Zero-Touch Delivery:** Your browser encrypts the repair job (`shared_jobs/{docId}`) with a unique per-job Share Key, then **seals** that Share Key using the shop's ECDSA-verified public **ECDH P-256** booking key (`bookingEncryptionPublicKey`) and delivers it straight into the shop's **Pending Approval** queue (`shop_bookings/{shopId}/requests/{requestId}`).
   - **Offline-Ready:** If you have no signal when booking, Bikefix saves the job locally and queues the sealed request in your offline outbox — sending it automatically the moment you reconnect.
   - **No redundant Share clutter:** Because the job is already pre-shared with the shop, `/jobs` shows a clean **Sent to &lt;Shop&gt;** badge without a redundant `Share` button (a collapsed **Backup Sync Link &amp; QR** toggle stays available inside `/job/:id` if you ever want to open it on another device). If you create a personal local job *without* choosing a shop, it stays 100% on your device and keeps the manual **Share** button.

*(Tip: AI assistants connected to Bikefix's read-only Public MCP server can also search nearby ECDSA-verified shops, inspect their public Customer Menus, and generate a pre-filled `/jobs/new?...` booking link for you — without ever seeing your personal data.)*

> **Where is my data at this step?**
> - **Encrypted in your browser before upload:** The job (plus its linked bike and contact info for that repair) is encrypted with **AES-256-GCM (`ENC:...`)** using a unique per-job **Share Key**, signed with your device's **ECDSA P-256** key, and stored at Firestore `shared_jobs/{docId}`.
> - **Sealed Booking Envelope:** Only the chosen bike shop's Owner and Receptionist devices hold the private ECDH decryption key needed to unseal `shop_bookings/{shopId}/requests/{requestId}`.
> - **Isolated per job:** The bike shop can **only** see the specific job and bike you booked. They cannot see your other bikes, your jobs at other shops, or your personal settings.
> - **Zero-knowledge cloud:** Firebase and Bikefix servers only see scrambled `ENC:...` ciphertext and cryptographic signatures — never your name, phone number, bike details, or repair notes.

---

### Step 4: Drop-Off Confirmation (or Scanning a Walk-In Tracking QR) (`/job/:id`)

- **If you booked in-app (Step 3):**
  - If the shop has **Instant Booking** enabled (marked with a **`⚡ Instant Booking`** badge on the map, storefront header, and booking form), your booking is confirmed immediately with your preferred drop-off time once verified against the shop's signed public policy — no Pending Approval wait. Even if the shop's workshop devices are temporarily offline, your confirmation is stamped server-side and the encrypted job imports directly as **Booked** when they reconnect; the shop can still **Reschedule** your confirmed drop-off time or **Cancel** with a reason, which updates your job live.
  - Otherwise, the bike shop's Owner or Receptionist receives your booking live in **Pending Approval** and either:
    - **Accepts** with a **Shop Confirmed Drop-off Time** (both your requested time and the shop's confirmed time appear clearly with a green `✅ Accepted` banner — and the job automatically locks so **only the bike shop can edit** status, details, parts/labour, or workshop logs, while **Job Chat** stays completely open!), or
    - **Rejects** with a clear **Rejection Reason** (for example, if the workshop is fully booked).
  - You see the shop's response live on `/jobs` and `/job/:id`.
- **If you walked in off the street (Front-Desk Check-In QR):**
  - Point your phone camera at the unique single-use QR code shown on the front desk screen (`/shop/:shopSlug/checkin?t=...`). Even if you have never used Bikefix before, there is no account creation or role picker — scanning immediately claims your unique ticket (e.g. `#K4M9`) and pops it open on the front desk computer!
  - Optionally enter your **Name** and **Phone Number** on your phone (or let the desk fill everything in while you hold your bike) and tap **Save My Details &amp; Open Live Ticket** — as the shop fills in your bike details and sends it to the workshop `To-Do` queue, your phone and saved bike records update live.
- **Or if reception already typed up a job for you:**
  - Scan the shop's printed or on-screen **Tracking QR** code (`ro=1`). Even on a brand-new phone, Bikefix automatically sets up Cyclist mode and opens your live repair ticket straight away.
  - **View & Chat (`ro=1`)** links let you watch live status updates, view parts/labour totals & invoices, and chat with the workshop without accidentally overwriting workshop fields.

---

### Step 5: Track Live Repair Status & Chat with Reception & Mechanics (`/job/:id`)

While your bike is in the workshop:
1. Watch live progress through each workshop stage:
   `Booked` → `ToDo` → `AwaitingParts` / `AwaitingCustomer` → `Ready` → `Collected`
2. Review transparent, itemized **Parts & Labour** line items and totals as the mechanic updates the job.
   - *(The shop's private wholesale costs, supplier part numbers, and internal workshop notes are stripped by the shop's browser and never sent to you.)*
3. Message reception or your mechanic directly in **Job Chat** right at the top of `/job/:id` (for example, confirming drop-off with reception or approving a worn chain & cassette quote from the mechanic).
   - Incoming messages from the shop play a gentle bicycle freewheel sound (which you can toggle on/off anytime with the speaker icon next to **Send**) and align opposite your own messages.
   - Works seamlessly even if the bike shop syncs internally over its own Local Wi-Fi LAN server!

> **Where is my data at this step?**
> - **Job Chat messages** are encrypted in your browser (`ENC:...`) using the job's Share Key, ECDSA-signed, and appended to Firestore `job_chats/{docId}/messages/{msgId}` (append-only — messages cannot be silently altered or deleted on the server).
> - **Local cache:** Your device always keeps a full local copy and only re-applies remote updates when the actual content hash changes.

---

### Step 6: Shop Sign-Off, Completed Invoice & Permanent Verified Bike History

1. As soon as your job is completed (**`Ready`**, **`Collected`**, or **`filed`**):
   - Tap any job card on `/jobs` to open `/job/:id`, where a prominent **Job Completed — Invoice Ready** (or **Invoice Paid**) callout banner appears with an **Open &amp; Print Invoice →** button taking you directly to your dedicated printable **Invoice page (`/jobs/:id/invoice`)** with itemized parts, labour, VAT/discounts, shop billing details, Paid status, and the shop's sign-off stamp.
   - You can also print a compact **Receipt** right from `/job/:id` (workshop-only **Print Tag** is hidden for customers).
2. **Cryptographic Shop Sign-Off (`✅ Signed Off by <Shop>`):**
   - When the bike shop clicks **Sign Off &amp; Save to Bike History**, their device signs the completed work summary, total, date, and sign-off note with **ECDSA P-256**. The job stays editable while `Ready` so extras you ask for at collection (e.g. a lock or light) can still be added to the invoice — that clears the preliminary sign-off to be re-signed with the final total. Once the job is marked **Collected**, it is signed off if needed and the finished work details lock (while still letting you chat if you have a follow-up question).
   - Your browser verifies that signature automatically (`🔐 Verified Signature`) and permanently stamps the signed-off repair into **`bikes[].history`**.
3. **Stays on Your Bike Forever &amp; Hand Over When Selling (`Export` / `Import Bike History`):**
   - Even if you later archive or delete the old job card from `/jobs`, the cryptographically verified signed-off service record stays permanently attached to your bike's history on your device.
   - If you sell or give away the bike, open its **History** drawer (or job detail page) and click **Export Bike History**. Bikefix downloads a portable `.json` file containing the bike specs, frame number, and full service log — **without sharing your personal phone number or email** — while keeping every bike shop's **ECDSA P-256** signature intact.
   - The new owner simply clicks **Import Bike History** under **Bikes** on `/jobs` (below the Jobs list) and selects that file; their browser automatically re-verifies every shop signature (`🔐 Verified Signature`) so they can keep the bike and its complete signed service log for their own records.

> **Where is my data at this step?**
> - Saved permanently in your browser's local storage (`localStorage` / IndexedDB) and included in any personal backup or multi-device sync you enable.

---

### Step 7: Back Up & Sync Across Your Own Devices (`/sync`)

Because Bikefix stores your data on your device by default, clearing your browser data or losing your phone could lose unbacked-up records. You have **two ways to protect your data** on **`/sync`**:

1. **Encrypted Cloud Backup & Multi-Device Sync:**
   - Enter a strong **Master Encryption Passphrase** and save it.
   - Bikefix encrypts **every field** of your bikes, service history, jobs, settings, and customer location with AES-256-GCM (`ENC:...`) and backs it up to your personal sync channel (`workshop_sync/{syncCode}`).
   - To add a laptop, tablet, or replacement phone, toggle **Pair Another Device** and scan the offline **QR code** (or open the pairing link `#sync?code=...&pass=...`).
   - **What stays local vs. synced:** Only your device's **Role** and **Display Name** stay specific to each device; every bike, job, history entry, and preference syncs automatically across your paired devices.
2. **Manual File Backup (`Export JSON Backup` / `Import Backup File`):**
   - Download a portable backup file anytime — either plain JSON or encrypted with a passphrase (`ENC:...`) — and selectively choose which sections to restore when importing.

> **Where is my data at this step?**
> - In Cloud Sync, Firestore `workshop_sync/{syncCode}` stores **only** `ENC:...` ciphertext encrypted with your Master Passphrase.
> - **Important:** Because Bikefix is truly zero-knowledge, **nobody can reset or recover your Master Passphrase**. Keep a copy in your password manager or written down somewhere safe.

---

## At-a-Glance: Where Every Piece of Cyclist Data Lives

| Your Data | Stored on Your Device? | Sent to a Bike Shop? | Stored in Cloud (Firestore)? | Readable by Bikefix / Firebase? |
| :--- | :---: | :---: | :---: | :---: |
| **Bikes, Frame Numbers & Service History** | Always | Only the specific bike attached to a job you book/share | Only if you enable `/sync` (encrypted) or book/share a job (encrypted) | **No** (`ENC:...`) |
| **Personal Local Jobs (No Shop Selected)** | Always | **Never** (unless you manually click Share) | Only if you enable `/sync` (encrypted) | **No** (`ENC:...`) |
| **Sealed Booking Request** | Local outbox until delivered | **Yes** — unsealed only by chosen shop's Owner/Receptionist | `shop_bookings/{shopId}/requests/{id}` (`ENC:ecdh1:...`) | **No** (`ENC:...`) |
| **Shared Repair Job, Drop-Off Times & Invoice** | Always | **Yes** — only the shop for that booking/link | `shared_jobs/{docId}` (`ENC:...`) | **No** (`ENC:...`) |
| **Job Chat Messages** | Always | **Yes** — only on that shared job | `job_chats/{docId}/messages` (`ENC:...`) | **No** (`ENC:...`) |
| **Your Name, Phone & Email** | Always | Only on jobs you book or share with that shop | Encrypted inside `/sync` or `shared_jobs/{docId}` | **No** (`ENC:...`) |
| **Your Location (`customerLocation`)** | Always | **Never** | Only inside your own encrypted `/sync` (never public) | **No** (`ENC:...`) |
| **Device Role & Device Display Name** | Always *(per-device)* | Display name only if placed on a shared job | Not overwritten across devices | **No** |
| **Downloaded Shop Pages & Customer Menus** | Cached locally (IndexedDB) | Public data from the shop | Read-only from `shop_public/{shopId}` | Public *(ECDSA-signed by shop)* |

---

## Common Questions

- **Can a bike shop see my other bikes or repairs done at another shop?**
  No. Each booked or shared job has its own independent Document ID and Encryption Key. A shop can only decrypt the specific job (and its linked bike) that you booked with them.
- **What happens if I clear my browser cache or lose my phone?**
  If you enabled **Cloud Sync** (`/sync`) or saved a **JSON Backup file**, open Bikefix on your new device, scan the QR code from another paired device (or enter your Sync Channel Code + Master Passphrase, or import your backup file), and every single field restores automatically. If you never backed up or synced, local browser data cannot be recovered by Bikefix because we never had a copy.
- **Does Bikefix work without mobile signal or Wi-Fi?**
  Yes. You can browse cached shop pages, inspect your bikes and service history, view invoices, and create booking requests completely offline. Queued bookings and chat messages send automatically once you are back online.

---

**Next:** 
Running a bike shop? Read the [**Bike Shop Owner Journey & Data Guide**](./SHOP_OWNER_JOURNEY.md)
Want exact Firestore schemas, security rules, and Raspberry Pi instructions? Read [**DATA.md**](./DATA.md).
