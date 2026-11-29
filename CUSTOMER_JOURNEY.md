# Bikefix Customer Journey & Where Your Data Lives

Welcome to **Bikefix**. Unlike traditional booking portals that lock your bike history behind an account and store all your personal details on someone else's server, Bikefix is **local-first** and **zero-knowledge by default**.

This guide walks you through the entire customer experience — from finding a local bike shop to tracking a repair and keeping your bike's lifetime service record — and explains **exactly where your data lives at every step**.

> **Related Documentation:** [README](./README.md) · [Bike Shop Owner Journey](./SHOP_OWNER_JOURNEY.md) · [Technical Data Architecture (`DATA.md`)](./DATA.md)

---

## The Big Picture: Who Has Your Data?

```mermaid
flowchart LR
    subgraph Device["Your Device (Phone / Laptop)"]
        Local["Local Browser Storage<br/>(localStorage / IndexedDB)<br/>Bikes, Frame #, History,<br/>Draft Jobs, Your Location"]
        Key["Device ECDSA P-256 Key<br/>(Signs shared updates & chat)"]
    end

    subgraph CloudPrivate["Optional Personal Backup (Zero-Knowledge)"]
        Sync["Cloud Sync Channel<br/>workshop_sync/{syncCode}<br/>AES-256-GCM (ENC:...)"]
    end

    subgraph SharedJob["Only When You Share a Job (Zero-Knowledge)"]
        JobDoc["shared_jobs/{docId}<br/>& job_chats/{docId}<br/>AES-256-GCM (ENC:...)"]
    end

    subgraph PublicShops["Public Bike Shop Storefronts (Read-Only)"]
        ShopPub["shop_public/{shopId}<br/>Signed Shop Info, Map Pin,<br/>Pages & Customer Menu"]
    end

    PublicShops -- "Downloaded & ECDSA-verified<br/>by your browser" --> Local
    Local <-- "Encrypted with your<br/>Master Passphrase" --> Sync
    Local <-- "Encrypted with a unique<br/>per-job Share Key" --> JobDoc
    JobDoc <-- "Only readable by you<br/>& the shop with the link" --> Shop["Your Chosen Bike Shop"]
```

**Three core privacy promises:**
1. **No account required:** You do not need to create an account, password, or profile on a Bikefix server to track your bikes or book repairs.
2. **Your device is the primary home:** Your bikes, frame numbers, notes, service history, and location start and stay on your own browser (`localStorage` / IndexedDB).
3. **End-to-end encryption whenever personal data leaves your device:** Both personal cloud backups and jobs shared with a bike shop are encrypted inside your browser (`AES-256-GCM`, prefixed with `ENC:`) *before* touching the cloud. Neither Firebase nor Bikefix can read them.

---

## Step-by-Step Customer Journey

### Step 1: Discover Local Bike Shops & Browse Storefront Pages (`/`)

1. Open Bikefix to browse the storefront pages (by default showing the **Bikefix** storefront, or use the shop selector / map to pick another shop).
2. Click **Your Location** to optionally find shops near you:
   - Click **Use My GPS** or type an 8-character geohash and choose a search radius (`5 km` – `50 km`).
   - Optionally tick **Update my location on every visit** or **Auto-download nearby shops' public content** for offline browsing.
3. Click a bike shop on the map or in the selector to view its opening hours, storefront pages, and services.
4. **Automatic tamper protection:** Every shop's public storefront, pages, and Customer Menu items are signed with that shop's **ECDSA P-256** cryptographic key. Your browser verifies those signatures automatically and rejects forged or tampered listings.

> **Where is my data at this step?**
> - **Your location (`customerLocation`)** is saved **only on your device** (and inside your own encrypted multi-device sync if you turn that on later). It is **never** sent to bike shops or published publicly.
> - **Public shop pages & menus** are downloaded read-only from `shop_public/{shopId}` / `shop_pages/{pageId}` and cached in your browser's IndexedDB so they load fast and work offline.

---

### Step 2: Set Up Your Customer Role & Add Your Bike (`/jobs`)

1. Navigate to **`/jobs`** and select the **Customer** role (you can switch roles anytime by clicking the role badge in the header; in Customer mode the page shows **My Bikes**).
2. Click **`+ Bike`** and save your bicycle's details:
   - Make, model, nickname/display name, primary & secondary colour, frame number, your contact details (name, phone, email), notes, and any existing maintenance history.
3. Because bikes are stored separately from jobs, you never have to re-type your bike's details for future repairs.

> **Where is my data at this step?**
> - **100% on your device only** (`bikefix_local_first_v1` in `localStorage`, automatically migrating to IndexedDB if storage grows large).
> - **Zero bytes** have been uploaded to any server or shared with any bike shop.

---

### Step 3: Book a Repair Job Using a Shop's Customer Menu (`/jobs`)

1. Click **`+ Job`** (`Book a Repair Job for My Bike`).
2. Choose a **Bike Shop** from the dropdown.
   - Customers do **not** have to maintain a personal parts list. Selecting a shop automatically loads that shop's ECDSA-verified **Customer Menu** — only the services and parts that shop has published for customers, complete with prices and formatted descriptions.
3. Select one of your saved bikes (or create a new one), pick the services or parts you need, add any notes about the issue, and enter **When can you bring the bike in?** (your requested drop-off time).
4. Save the job.

*(Tip: AI assistants connected to Bikefix's read-only Public MCP server can also search nearby ECDSA-verified shops, inspect their public Customer Menus, and generate a pre-filled booking link for you — without ever seeing your personal data.)*

> **Where is my data at this step?**
> - **Still 100% on your device only.** Creating a draft job does not send anything to the bike shop until you explicitly share it in Step 4.

---

### Step 4: Share the Job with the Bike Shop & Confirm Drop-Off (`/job/:id`)

There are two ways to connect a job between you and a bike shop:

- **Option A — You booked it yourself:** Open the job (`/job/:id`), click **Share**, and send the generated **Share Link** (or show the **QR code** at the counter) to your bike shop.
- **Option B — The shop created the job at reception:** Click **Track** on `/jobs` and paste the shop's Share Link (or enter the Share ID & Encryption Key) to import the live repair ticket onto your phone.

Once shared:
- The bike shop can review your requested drop-off time and either:
  - **Accept Job** with a **Shop Confirmed Drop-off Time** (both your requested time and the shop's confirmed time are shown clearly on the job), or
  - **Reject Job** with a clear **Rejection Reason** (for example, if the workshop is fully booked).
- You receive a live status alert on the job page as soon as the shop responds.
- **Link permissions:**
  - **View & Chat (`ro=1`)** links let you watch live status updates, view parts/labour totals, and chat with the workshop while preventing accidental edits to workshop fields.
  - **Co-Editor links / single-use invite tokens (`job_invites/{token}`)** allow full two-way editing of the shared ticket when granted by the job's owner.

> **Where is my data at this step?**
> - **Encrypted in your browser before upload:** The job (plus its linked bike details and contact info for that repair) is encrypted with **AES-256-GCM (`ENC:...`)** using a unique per-job **Share Key**, signed with your device's **ECDSA P-256** key, and stored at Firestore `shared_jobs/{docId}`.
> - **Isolated per job:** The bike shop can **only** see the specific job and bike you shared. They cannot see your other bikes, your jobs at other shops, or your personal settings.
> - **Zero-knowledge cloud:** Firebase and Bikefix servers only see scrambled `ENC:...` ciphertext and cryptographic signatures — never your name, phone number, bike details, or repair notes.

---

### Step 5: Track Live Repair Status & Chat with Your Mechanic (`/job/:id`)

While your bike is in the workshop:
1. Watch live progress through each workshop stage:
   `Booked` → `ToDo` → `AwaitingParts` / `AwaitingCustomer` → `Ready` → `Collected`
2. Review transparent, itemized **Parts & Labour** line items and totals as the mechanic updates the job.
   - *(The shop's private wholesale costs, supplier part numbers, and internal workshop notes are stripped by the shop's browser and never sent to you.)*
3. Message the workshop directly in **Job Chat** (for example, approving an extra tyre replacement or confirming pickup time).
   - Notifications trigger automatically when a message arrives from a different cryptographic key (i.e. from the shop, not from your own device).

> **Where is my data at this step?**
> - **Job Chat messages** are encrypted in your browser (`ENC:...`) using the job's Share Key, ECDSA-signed, and appended to Firestore `job_chats/{docId}/messages/{msgId}` (append-only — messages cannot be silently altered or deleted on the server).
> - **Local cache:** Your device always keeps a full local copy and only re-applies remote updates when the actual content hash changes.

---

### Step 6: Collect Your Bike & Keep Your Lifetime Service History

1. When your job is marked **`Ready`** and then **`Collected`**, you can view or print a clean **Customer Receipt** from the job page.
2. The completed repair stays permanently linked to your bike's service history (`bikes[].history` and linked jobs) right on your device.
3. Because **you own your bike's record**, if you ever move house or visit a different bike shop next year, your entire maintenance history comes with you.

> **Where is my data at this step?**
> - Saved permanently in your browser's local storage (`localStorage` / IndexedDB) and included in any personal backup or multi-device sync you enable.

---

### Step 7: Back Up & Sync Across Your Own Devices (`/sync`)

Because Bikefix stores your data on your device by default, clearing your browser data or losing your phone could lose unbacked-up records. You have **two ways to protect your data** on **`/sync`**:

1. **Encrypted Cloud Backup & Multi-Device Sync:**
   - Enter a strong **Master Encryption Passphrase** and save it.
   - Bikefix encrypts **every field** of your bikes, service history, jobs, saved shop selection, settings, and customer location with AES-256-GCM (`ENC:...`) and backs it up to your personal sync channel (`workshop_sync/{syncCode}`).
   - To add a laptop, tablet, or replacement phone, toggle **Pair Another Device** and scan the offline **QR code** (or open the pairing link `#sync?code=...&pass=...`).
   - **What stays local vs. synced:** Only your device's **Role** and **Display Name** stay specific to each device; every bike, job, history entry, and preference syncs automatically across your paired devices.
2. **Manual File Backup (`Export JSON Backup` / `Import Backup File`):**
   - Download a portable backup file anytime — either plain JSON or encrypted with a passphrase (`ENC:...`) — and store it wherever you like (iCloud Drive, Google Drive, USB stick, etc.).

> **Where is my data at this step?**
> - In Cloud Sync, Firestore `workshop_sync/{syncCode}` stores **only** `ENC:...` ciphertext encrypted with your Master Passphrase.
> - **Important:** Because Bikefix is truly zero-knowledge, **nobody can reset or recover your Master Passphrase**. Keep a copy in your password manager or written down somewhere safe.

---

## At-a-Glance: Where Every Piece of Customer Data Lives

| Your Data | Stored on Your Device? | Sent to a Bike Shop? | Stored in Cloud (Firestore)? | Readable by Bikefix / Firebase? |
| :--- | :---: | :---: | :---: | :---: |
| **Bikes, Frame Numbers & Service History** | Always | Only the specific bike attached to a job you share | Only if you enable `/sync` (encrypted) or share a job (encrypted) | **No** (`ENC:...`) |
| **Draft Repair Jobs (Unshared)** | Always | **Never** | Only if you enable `/sync` (encrypted) | **No** (`ENC:...`) |
| **Shared Repair Job & Drop-Off Times** | Always | **Yes** — only the shop with that job's Share Link/Key | `shared_jobs/{docId}` (`ENC:...`) | **No** (`ENC:...`) |
| **Job Chat Messages** | Always | **Yes** — only on that shared job | `job_chats/{docId}/messages` (`ENC:...`) | **No** (`ENC:...`) |
| **Your Name, Phone & Email** | Always | Only on jobs you explicitly share | Encrypted inside `/sync` or `shared_jobs/{docId}` | **No** (`ENC:...`) |
| **Your Location (`customerLocation`)** | Always | **Never** | Only inside your own encrypted `/sync` (never public) | **No** (`ENC:...`) |
| **Device Role & Device Display Name** | Always *(per-device)* | Display name only if placed on a shared job | Not overwritten across devices | **No** |
| **Downloaded Shop Pages & Customer Menus** | Cached locally (IndexedDB) | Public data from the shop | Read-only from `shop_public/{shopId}` | Public *(ECDSA-signed by shop)* |

---

## Common Questions

- **Can a bike shop see my other bikes or repairs done at another shop?**
  No. Each shared job has its own independent Document ID and Encryption Key. A shop can only decrypt the specific job (and its linked bike) that you shared with them.
- **What happens if I clear my browser cache or lose my phone?**
  If you enabled **Cloud Sync** (`/sync`) or saved a **JSON Backup file**, open Bikefix on your new device, scan the QR code from another paired device (or enter your Sync Channel Code + Master Passphrase, or import your backup file), and every single field restores automatically. If you never backed up or synced, local browser data cannot be recovered by Bikefix because we never had a copy.
- **Does Bikefix work without mobile signal or Wi-Fi?**
  Yes. You can browse cached shop pages, inspect your bikes and service history, and draft jobs completely offline. Changes sync automatically once you are back online.

---

**Next:** Running a bike shop? Read the [**Bike Shop Owner Journey & Data Guide**](./SHOP_OWNER_JOURNEY.md). Want exact Firestore schemas, security rules, and Raspberry Pi instructions? Read [**DATA.md**](./DATA.md).
