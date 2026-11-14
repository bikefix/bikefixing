# Bikefix

A lightweight, offline-capable web application and content management system for **Bikefix**, built with **Vanilla JavaScript**, **Native Browser APIs**, **Vite**, and **Firebase**.

---

## Features

### Content & Page Management (CMS)
- **Dynamic CMS Pages**: Loads published pages in real time from Firebase Firestore (`anywhere` collection) and renders them dynamically by route path and `Weight` ordering.
- **In-Place Page Editing & Creation**: Authenticated users see quick `Edit` actions on page cards and can create or update page titles, HTML content (with live preview), URLs, tags, and sort weights.
- **Image Upload & Responsive Delivery**: Built-in image uploader using the native `<dialog>` element and Firebase Cloud Storage (`pub/`), with automatic thumbnail (`20x20`) background placeholders and `400x400` lazy-loaded images.
- **Online Booking Integration**: Floating quick-action button linking customers directly to the Bikebook booking flow.

### Offline-First & State Management
- **IndexedDB Caching (`SimpleIDB`)**: Pages, parts, and user data are cached locally in IndexedDB (`bfDatabase` / `bfStore`) for instant startup and offline resilience.
- **Native Event-Driven Store**: Reactive state management built on native `EventTarget` and `CustomEvent` APIs (`store.commit`, `store.getters`, `store.subscribe`) without external state libraries.

### Authentication, Security & Search
- **Multi-Provider Authentication**: Supports Email, Google, and Phone authentication via Firebase Auth and FirebaseUI, plus JWT session inspection from IndexedDB (`firebaseLocalStorageDb`).
- **Web Crypto ECDSA Signatures**: Generates P-256 ECDSA keypairs in the browser using the native Web Crypto API (`crypto.subtle`) to cryptographically sign user and permission updates.
- **Typesense Instant Search**: Connects to Typesense for fast job and customer search across `name`, `phone`, `email`, `theBikeMake`, `theBikeModel`, and `theServices`.

### Native Browser Capabilities Used
- **Routing**: History API (`pushState`, `popstate`), `URLPattern` route matching, link click interception, and dynamic `import()` code-splitting.
- **Networking**: Native `fetch()` API for parts and JSON endpoints.
- **Cryptography & Encoding**: `window.crypto.subtle` (ECDSA P-256 & SHA-256), `TextEncoder`, `TextDecoder`, `atob`, and `btoa`.
- **Internationalization**: `Intl.NumberFormat` (GBP currency formatting) and `Intl.DateTimeFormat` (time formatting).
- **UI & DOM**: Native `<dialog>` modal, `<img loading="lazy" decoding="async">`, CSS Custom Properties, CSS Grid, and dark color scheme (`color-scheme: dark`).

### Backend Cloud Functions (`functions/`)
- **Typesense Indexing (`updateTypesenceJobs`)**: Syncs Firestore job changes (`users/{uID}/jobs/{id}`) to Typesense.
- **Realtime Database Sync (`sync.js`)**: Mirrors published CMS pages (`anywhere`), service info pages (`services`), and public parts (`bikeshop/bfx/parts`) to Firebase Realtime Database.
- **Job & User Workflows (`users.js`)**: Handles user creation, ECDSA permission signature verification, job claiming, version history, push notifications, and automated status/chat email notifications.

---

## Site Map

### Application Routes

```mermaid
flowchart TD
    Root["/ (HomeView)"] --> CMS["/:slug (Dynamic CMS Pages)"]
    Root --> Book["External: Bikebook Booking"]
    Root --> Edit["/edit/:id (EditView)"]
    Root --> Create["/create (CreateView)"]
    Root --> Login["/login (LoginView)"]
    Root --> Jobs["/jobs (JobsView)"]
    Jobs --> JobDetail["/job/:id (JobView)"]
```

| Route | View Module | Description |
| :--- | :--- | :--- |
| `/` | [`src/views/HomeView.js`](src/views/HomeView.js) | Home page displaying published CMS cards matching `/` or `/home`, sorted by `Weight`, plus the floating **Book In** button. |
| `/:slug` | [`src/views/HomeView.js`](src/views/HomeView.js) | Dynamic CMS route fallback displaying any published Firestore `anywhere` documents whose `url` matches the current pathname. |
| `/edit/:id` | [`src/views/EditView.js`](src/views/EditView.js) | Page editor for document `:id` with live HTML preview, native `<dialog>` image uploader to Firebase Storage, and embedded login status. |
| `/create` | [`src/views/CreateView.js`](src/views/CreateView.js) | Form to create a new CMS page in the Firestore `anywhere` collection with live HTML preview. |
| `/login` | [`src/views/LoginView.js`](src/views/LoginView.js) | Authentication view using FirebaseUI (Email, Google, Phone) when signed out, or user status and **Logout** button when signed in. |
| `/jobs` | [`src/views/JobsView.js`](src/views/JobsView.js) | Workshop jobs portal and authentication entry point. |
| `/job/:id` | [`src/views/JobView.js`](src/views/JobView.js) | Individual job view for job `:id` and authentication entry point. |

### Project Structure

```text
bikefixing/
├── index.html               # App entry HTML
├── vite.config.js           # Vite configuration
├── firebase.json            # Firebase Hosting, Firestore, Storage & Functions config
├── firestore.rules          # Firestore security rules
├── storage.rules            # Cloud Storage security rules
├── public/
│   ├── bikefix.png          # Header logo
│   └── favicon.ico          # Site favicon
├── src/
│   ├── main.js              # App initialization, Firebase setup & global helpers
│   ├── store.js             # Native EventTarget reactive state store
│   ├── simpleIDB.js         # Native IndexedDB key-value wrapper (bfDatabase)
│   ├── crypto.js            # Native Web Crypto API (ECDSA P-256 & SHA-256)
│   ├── assets/
│   │   ├── base.css         # Base variables and resets
│   │   └── main.css         # Dark theme, grid, cards, forms, and dialog styles
│   ├── router/
│   │   └── index.js         # Native History API & URLPattern SPA router
│   └── views/
│       ├── HomeView.js      # Home & dynamic CMS page renderer
│       ├── EditView.js      # CMS page editor & image upload modal
│       ├── CreateView.js    # CMS page creator
│       ├── LoginView.js     # FirebaseUI login / logout widget
│       ├── JobsView.js      # Jobs view
│       ├── JobView.js       # Single job detail view
│       └── AboutView.js     # Simplified page edit view
└── functions/               # Firebase Cloud Functions (Typesense sync, emails, permissions)
```

---

## Getting Started

### Install Dependencies

```sh
npm install
```

### Start Development Server (with Hot Reload)

```sh
npm run dev
```

### Build for Production

```sh
npm run build
```

### Preview Production Build Locally

```sh
npm run preview
```

### Lint & Format

```sh
npm run lint
npm run format
```
