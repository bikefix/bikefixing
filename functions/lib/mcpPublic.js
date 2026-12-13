"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __rest = (this && this.__rest) || function (s, e) {
    var t = {};
    for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p) && e.indexOf(p) < 0)
        t[p] = s[p];
    if (s != null && typeof Object.getOwnPropertySymbols === "function")
        for (var i = 0, p = Object.getOwnPropertySymbols(s); i < p.length; i++) {
            if (e.indexOf(p[i]) < 0 && Object.prototype.propertyIsEnumerable.call(s, p[i]))
                t[p[i]] = s[p[i]];
        }
    return t;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getShopPublicBundleSignaturePayload = getShopPublicBundleSignaturePayload;
exports.verifyAndSanitizeShopBundle = verifyAndSanitizeShopBundle;
exports.loadVerifiedPublicShopById = loadVerifiedPublicShopById;
exports.createMcpPublicHandler = createMcpPublicHandler;
const functions = __importStar(require("firebase-functions/v1"));
const crypto = __importStar(require("crypto"));
const MCP_PROTOCOL_VERSION = "2025-03-26";
const SERVER_INFO = {
    name: "bikefix-public-mcp",
    version: "1.0.0",
};
const DEFAULT_APP_BASE_URL = "https://bikefix.co.uk";
const GEOHASH_BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";
function normalizeGeohash(raw, maxLen = 8) {
    const cleaned = String(raw || "")
        .trim()
        .toLowerCase()
        .replace(/[^0-9bcdefghjkmnpqrstuvwxyz]/g, "");
    return cleaned.slice(0, maxLen);
}
function decodeGeohashCenter(geohash) {
    const hash = normalizeGeohash(geohash, 12);
    if (!hash)
        return null;
    let latMin = -90;
    let latMax = 90;
    let lngMin = -180;
    let lngMax = 180;
    let isEven = true;
    for (let i = 0; i < hash.length; i++) {
        const idx = GEOHASH_BASE32.indexOf(hash[i]);
        if (idx === -1)
            break;
        for (let mask = 16; mask >= 1; mask >>= 1) {
            if (isEven) {
                const mid = (lngMin + lngMax) / 2;
                if (idx & mask)
                    lngMin = mid;
                else
                    lngMax = mid;
            }
            else {
                const mid = (latMin + latMax) / 2;
                if (idx & mask)
                    latMin = mid;
                else
                    latMax = mid;
            }
            isEven = !isEven;
        }
    }
    return {
        lat: (latMin + latMax) / 2,
        lng: (lngMin + lngMax) / 2,
    };
}
function haversineDistanceKm(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) *
            Math.cos(toRad(lat2)) *
            Math.sin(dLng / 2) *
            Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}
function spkiBase64ToPem(base64) {
    const clean = base64.replace(/[\r\n\s]/g, "");
    const lines = clean.match(/.{1,64}/g) || [clean];
    return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----`;
}
function verifyEcdsaSignature(publicKeyBase64, signatureBase64, dataString) {
    if (!publicKeyBase64 || !signatureBase64 || !dataString)
        return false;
    try {
        const pem = spkiBase64ToPem(publicKeyBase64);
        const sigBuffer = Buffer.from(signatureBase64, "base64");
        try {
            const verifier1363 = crypto.createVerify("SHA256");
            verifier1363.update(dataString);
            verifier1363.end();
            if (verifier1363.verify({ key: pem, dsaEncoding: "ieee-p1363" }, sigBuffer)) {
                return true;
            }
        }
        catch (_a) {
            // fallback to DER
        }
        const verifierDer = crypto.createVerify("SHA256");
        verifierDer.update(dataString);
        verifierDer.end();
        return verifierDer.verify(pem, sigBuffer);
    }
    catch (_b) {
        return false;
    }
}
function getPartSignaturePayload(part) {
    return JSON.stringify({
        id: part.id,
        shopId: part.shopId,
        title: part.title,
        category: part.category || "General",
        make: part.make || "",
        itemPrice: Number(part.itemPrice || 0),
        labourPrice: Number(part.labourPrice || 0),
        price: Number(part.price || 0),
        customerSelectable: Boolean(part.customerSelectable),
        updatedAt: part.updatedAt,
    });
}
function getShopPageSignaturePayload(page) {
    return JSON.stringify({
        id: page.id,
        shopId: page.shopId,
        url: page.url,
        title: page.title,
        content: page.content,
        image: page.image || "",
        Weight: Number.isFinite(Number(page.Weight)) ? Number(page.Weight) : 10,
        published: page.published !== false,
        updatedAt: page.updatedAt,
    });
}
function getShopPublicBundleSignaturePayload(bundle) {
    return JSON.stringify(Object.assign(Object.assign(Object.assign(Object.assign(Object.assign({ shopId: bundle.shopId, shopName: bundle.shopName, geohash: normalizeGeohash(bundle.geohash || "", 8), openingHours: String(bundle.openingHours || "").trim(), phone: String(bundle.phone || "").trim() }, (bundle.bookingEncryptionPublicKey ?
        { bookingEncryptionPublicKey: String(bundle.bookingEncryptionPublicKey).trim() } :
        {})), (bundle.instantBookingEnabled !== undefined ?
        { instantBookingEnabled: Boolean(bundle.instantBookingEnabled) } :
        {})), (bundle.instantBookingSince ?
        { instantBookingSince: String(bundle.instantBookingSince).trim() } :
        {})), (Number(bundle.instantBookingUpdatedAt) > 0 ?
        { instantBookingUpdatedAt: Number(bundle.instantBookingUpdatedAt) } :
        {})), { pages: (bundle.pages || []).map((p) => ({
            id: p.id,
            url: p.url,
            title: p.title,
            content: p.content,
            Weight: Number.isFinite(Number(p.Weight)) ? Number(p.Weight) : 10,
            updatedAt: p.updatedAt,
            signature: p.signature || "",
        })), publicParts: (bundle.publicParts || []).map((p) => ({
            id: p.id,
            title: p.title,
            itemPrice: Number(p.itemPrice || 0),
            labourPrice: Number(p.labourPrice || 0),
            price: Number(p.price || 0),
            customerSelectable: true,
            updatedAt: p.updatedAt,
            signature: p.signature || "",
        })), updatedAt: bundle.updatedAt }));
}
/**
 * Cryptographically verifies a `shop_public` Firestore document and strips
 * every internal/private field (defense in depth). Returns null if invalid/tampered.
 */
function verifyAndSanitizeShopBundle(docId, raw) {
    if (!raw || typeof raw !== "object")
        return null;
    const shopId = String(raw.shopId || docId || "").trim();
    const pk = String(raw.ownerPublicKey || "").trim();
    const sig = String(raw.signature || "").trim();
    if (!shopId || !pk || !sig)
        return null;
    const bundlePayload = getShopPublicBundleSignaturePayload(Object.assign(Object.assign({}, raw), { shopId }));
    if (!verifyEcdsaSignature(pk, sig, bundlePayload)) {
        return null;
    }
    const verifiedParts = [];
    for (const p of Array.isArray(raw.publicParts) ? raw.publicParts : []) {
        if (!p || !p.id || !Boolean(p.customerSelectable))
            continue;
        if (!p.signature || p.ownerPublicKey !== pk)
            continue;
        const partPayload = getPartSignaturePayload(p);
        if (!verifyEcdsaSignature(pk, p.signature, partPayload))
            continue;
        const itemPrice = Number(p.itemPrice || 0) || 0;
        const labourPrice = Number(p.labourPrice || 0) || 0;
        const totalPrice = Number.isFinite(Number(p.price))
            ? Number(p.price)
            : itemPrice + labourPrice;
        // Explicitly allowlist ONLY public fields (never cost, supplierId, orderedBy, lastOrder, etc.)
        verifiedParts.push({
            id: String(p.id),
            shopId: String(p.shopId || shopId),
            title: String(p.title || p.displayName || "Service"),
            category: String(p.category || "General"),
            make: String(p.make || ""),
            model: String(p.model || ""),
            itemPrice,
            labourPrice,
            totalPrice,
            jobDescription: String(p.jobDescription || p.content || ""),
            updatedAt: typeof p.updatedAt === "number" ? p.updatedAt : 0,
        });
    }
    const verifiedPages = [];
    for (const sp of Array.isArray(raw.pages) ? raw.pages : []) {
        if (!sp || !sp.id || sp.published === false)
            continue;
        if (!sp.signature || sp.ownerPublicKey !== pk)
            continue;
        const pagePayload = getShopPageSignaturePayload(sp);
        if (!verifyEcdsaSignature(pk, sp.signature, pagePayload))
            continue;
        verifiedPages.push({
            id: String(sp.id),
            url: String(sp.url || "/"),
            title: String(sp.title || ""),
            content: String(sp.content || ""),
            weight: Number.isFinite(Number(sp.Weight)) ? Number(sp.Weight) : 10,
            updatedAt: typeof sp.updatedAt === "number" ? sp.updatedAt : 0,
        });
    }
    verifiedPages.sort((a, b) => a.weight - b.weight);
    const geohash = normalizeGeohash(raw.geohash || "", 8);
    const openingHours = String(raw.openingHours || "").trim();
    const center = geohash.length >= 4 ? decodeGeohashCenter(geohash) : null;
    const mapListed = Boolean(geohash.length >= 4 && openingHours.length > 0 && verifiedParts.length > 0);
    const verifiedCustomerCount = Math.max(0, Number(raw.verifiedCustomerCount || 0) || 0);
    const verifiedShop = Boolean(raw.verifiedShop) || verifiedCustomerCount >= 3;
    const instantBookingEnabled = Boolean(raw.instantBookingEnabled);
    const instantBookingSince = instantBookingEnabled ?
        String(raw.instantBookingSince || "").trim() :
        "";
    const instantBookingUpdatedAt = Math.max(0, Number(raw.instantBookingUpdatedAt || 0) || 0);
    return {
        shopId,
        shopName: String(raw.shopName || shopId),
        openingHours,
        phone: String(raw.phone || "").trim(),
        geohash,
        lat: center ? Number(center.lat.toFixed(6)) : null,
        lng: center ? Number(center.lng.toFixed(6)) : null,
        mapListed,
        verifiedShop,
        verifiedCustomerCount,
        instantBookingEnabled,
        instantBookingSince,
        instantBookingUpdatedAt,
        ownerPublicKey: pk,
        updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0,
        publicParts: verifiedParts,
        pages: verifiedPages,
    };
}
async function hydrateChunkedPublicBundle(db, docId, raw) {
    if (!raw || !raw.chunked || !raw.chunkPrefix || !raw.chunkCount || raw.chunkCount <= 0) {
        return raw;
    }
    const chunksCol = db.collection("shop_public").doc(docId).collection("chunks");
    const snaps = await Promise.all(Array.from({ length: raw.chunkCount }, (_, i) => chunksCol.doc(`${raw.chunkPrefix}_${i}`).get()));
    const parts = [];
    for (const snap of snaps) {
        if (!snap.exists)
            return raw;
        const cData = snap.data() || {};
        if (typeof cData.data !== "string" ||
            (raw.ownerPublicKey && cData.ownerPublicKey !== raw.ownerPublicKey)) {
            return raw;
        }
        parts.push(cData.data);
    }
    try {
        const parsed = JSON.parse(parts.join(""));
        return Object.assign(Object.assign({}, raw), { pages: Array.isArray(parsed.pages) ? parsed.pages : [], publicParts: Array.isArray(parsed.publicParts) ? parsed.publicParts : [] });
    }
    catch (_a) {
        return raw;
    }
}
async function loadAllVerifiedPublicShops(db) {
    const snap = await db.collection("shop_public").get();
    const hydrated = await Promise.all(snap.docs.map(async (doc) => ({
        id: doc.id,
        data: await hydrateChunkedPublicBundle(db, doc.id, doc.data()),
    })));
    const verified = [];
    for (const entry of hydrated) {
        const shop = verifyAndSanitizeShopBundle(entry.id, entry.data);
        if (shop)
            verified.push(shop);
    }
    verified.sort((a, b) => a.shopName.localeCompare(b.shopName));
    return verified;
}
async function loadVerifiedPublicShopById(db, shopId) {
    const cleanId = String(shopId || "").trim();
    if (!cleanId)
        return null;
    const doc = await db.collection("shop_public").doc(cleanId).get();
    if (!doc.exists)
        return null;
    const hydrated = await hydrateChunkedPublicBundle(db, doc.id, doc.data());
    return verifyAndSanitizeShopBundle(doc.id, hydrated);
}
function resolveOriginCoords(args) {
    if (typeof args.lat === "number" &&
        Number.isFinite(args.lat) &&
        typeof args.lng === "number" &&
        Number.isFinite(args.lng)) {
        return { lat: args.lat, lng: args.lng };
    }
    if (typeof args.geohash === "string" && args.geohash.trim()) {
        return decodeGeohashCenter(args.geohash);
    }
    return null;
}
const MCP_TOOLS = [
    {
        name: "find_bike_shops",
        description: "Find ECDSA-verified public bike shops on Bikefix by optional location (geohash or lat/lng + radiusKm) or keyword query. By default returns only map-eligible shops with opening hours, location, and at least one Customer Menu service.",
        inputSchema: {
            type: "object",
            properties: {
                geohash: {
                    type: "string",
                    description: "Optional geohash (e.g. 'gcpvj0du') to search near.",
                },
                lat: { type: "number", description: "Optional latitude in decimal degrees." },
                lng: { type: "number", description: "Optional longitude in decimal degrees." },
                radiusKm: {
                    type: "number",
                    description: "Search radius in km when location is provided (default 25).",
                },
                query: {
                    type: "string",
                    description: "Optional keyword filter matching shop name, opening hours, or menu services.",
                },
                includeUnlisted: {
                    type: "boolean",
                    description: "Include shops not yet meeting public map listing requirements (default false).",
                },
            },
            additionalProperties: false,
        },
    },
    {
        name: "get_shop_customer_menu",
        description: "Get a bike shop's ECDSA-verified public Customer Menu (parts, repair services, prices, and Markdown descriptions). Never exposes internal workshop costs or private parts.",
        inputSchema: {
            type: "object",
            required: ["shopId"],
            properties: {
                shopId: {
                    type: "string",
                    description: "The shopId (e.g. 'shop_camden_cycles') from find_bike_shops.",
                },
                query: {
                    type: "string",
                    description: "Optional keyword filter across title, category, make, or description.",
                },
                category: {
                    type: "string",
                    description: "Optional category filter (e.g. 'Servicing', 'Tyres', 'Brakes').",
                },
                bikeMake: {
                    type: "string",
                    description: "Optional bike make (e.g. 'Brompton', 'Shimano') to prioritize matching parts.",
                },
            },
            additionalProperties: false,
        },
    },
    {
        name: "get_shop_details",
        description: "Get full ECDSA-verified public details for a bike shop, including opening hours, phone, location, published Markdown storefront pages, and Customer Menu summary.",
        inputSchema: {
            type: "object",
            required: ["shopId"],
            properties: {
                shopId: {
                    type: "string",
                    description: "The shopId (e.g. 'shop_camden_cycles').",
                },
            },
            additionalProperties: false,
        },
    },
    {
        name: "search_services_nearby",
        description: "Search across all ECDSA-verified bike shops' Customer Menus for a specific repair service or part (e.g. 'brake bleed', 'puncture', 'drivetrain') and compare prices and opening hours.",
        inputSchema: {
            type: "object",
            required: ["query"],
            properties: {
                query: {
                    type: "string",
                    description: "Service or part keyword to search for.",
                },
                geohash: { type: "string", description: "Optional geohash to filter and sort by distance." },
                lat: { type: "number", description: "Optional latitude in decimal degrees." },
                lng: { type: "number", description: "Optional longitude in decimal degrees." },
                radiusKm: { type: "number", description: "Radius in km when location is supplied (default 25)." },
            },
            additionalProperties: false,
        },
    },
    {
        name: "create_booking_link",
        description: "Validate selected Customer Menu items for a bike shop, compute a transparent price estimate (parts + labour), and return a Bikefix URL where the customer can submit their zero-knowledge encrypted booking.",
        inputSchema: {
            type: "object",
            required: ["shopId"],
            properties: {
                shopId: { type: "string", description: "Target bike shop ID." },
                partIds: {
                    type: "array",
                    items: { type: "string" },
                    description: "Optional list of Customer Menu part/service IDs from get_shop_customer_menu.",
                },
                bikeMake: { type: "string", description: "Optional customer bicycle make (e.g. 'Brompton')." },
                bikeModel: { type: "string", description: "Optional customer bicycle model (e.g. 'P Line')." },
                preferredDropOffTime: {
                    type: "string",
                    description: "Optional preferred drop-off date/time (e.g. '2026-12-01 09:30').",
                },
                notes: { type: "string", description: "Optional repair notes." },
            },
            additionalProperties: false,
        },
    },
];
const MCP_RESOURCES = [
    {
        uri: "bikefix://shops",
        name: "Verified Bike Shops Directory",
        description: "List of ECDSA-verified public bike shops with opening hours and menu counts.",
        mimeType: "application/json",
    },
];
const MCP_RESOURCE_TEMPLATES = [
    {
        uriTemplate: "bikefix://shops/{shopId}",
        name: "Bike Shop Public Storefront",
        description: "Verified shop profile, opening hours, storefront pages, and Customer Menu.",
        mimeType: "application/json",
    },
    {
        uriTemplate: "bikefix://shops/{shopId}/menu",
        name: "Bike Shop Customer Menu",
        description: "Verified public Customer Menu parts, prices, and Markdown descriptions.",
        mimeType: "application/json",
    },
];
function toolResult(data, summaryText, isError = false) {
    return Object.assign({ content: [{ type: "text", text: summaryText }], structuredContent: data }, (isError ? { isError: true } : {}));
}
async function handleToolCall(db, name, rawArgs) {
    const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
    if (name === "find_bike_shops") {
        const includeUnlisted = Boolean(args.includeUnlisted);
        const query = String(args.query || "").trim().toLowerCase();
        const origin = resolveOriginCoords(args);
        const radiusKm = typeof args.radiusKm === "number" && args.radiusKm > 0 ? args.radiusKm : 25;
        const allShops = await loadAllVerifiedPublicShops(db);
        let results = allShops
            .filter((s) => includeUnlisted || s.mapListed)
            .map((s) => {
            const distanceKm = origin && s.lat !== null && s.lng !== null
                ? Number(haversineDistanceKm(origin.lat, origin.lng, s.lat, s.lng).toFixed(2))
                : null;
            return {
                shopId: s.shopId,
                shopName: s.shopName,
                openingHours: s.openingHours,
                phone: s.phone,
                geohash: s.geohash,
                lat: s.lat,
                lng: s.lng,
                distanceKm,
                mapListed: s.mapListed,
                menuItemCount: s.publicParts.length,
                pageCount: s.pages.length,
                verified: true,
                verifiedShop: s.verifiedShop,
                verifiedCustomerCount: s.verifiedCustomerCount,
                instantBookingEnabled: s.instantBookingEnabled,
                instantBookingSince: s.instantBookingSince,
                instantBookingUpdatedAt: s.instantBookingUpdatedAt,
                _parts: s.publicParts,
            };
        });
        if (origin) {
            results = results.filter((s) => s.distanceKm !== null && s.distanceKm <= radiusKm);
        }
        if (query) {
            results = results.filter((s) => {
                const hay = [
                    s.shopName,
                    s.openingHours,
                    s.shopId,
                    ...s._parts.map((p) => `${p.title} ${p.category} ${p.make} ${p.jobDescription}`),
                ]
                    .join(" ")
                    .toLowerCase();
                return hay.includes(query);
            });
        }
        if (origin) {
            results.sort((a, b) => { var _a, _b; return ((_a = a.distanceKm) !== null && _a !== void 0 ? _a : Infinity) - ((_b = b.distanceKm) !== null && _b !== void 0 ? _b : Infinity); });
        }
        const cleanShops = results.map((_a) => {
            var { _parts: _ignored } = _a, rest = __rest(_a, ["_parts"]);
            return rest;
        });
        const summary = cleanShops.length === 0
            ? "No verified bike shops matched your criteria."
            : cleanShops
                .map((s) => `- ${s.shopName} (${s.shopId}) | Hours: ${s.openingHours || "Not listed"} | ${s.menuItemCount} menu item(s)${s.instantBookingEnabled ?
                ` | Instant Booking${s.instantBookingSince ? ` (since ${s.instantBookingSince})` : ""}` :
                ""}${s.distanceKm !== null ? ` | ${s.distanceKm} km away` : ""}`)
                .join("\n");
        return toolResult({ count: cleanShops.length, shops: cleanShops }, summary);
    }
    if (name === "get_shop_customer_menu") {
        const shopId = String(args.shopId || "").trim();
        if (!shopId) {
            return toolResult({ error: "shopId is required" }, "Missing required parameter: shopId", true);
        }
        const shop = await loadVerifiedPublicShopById(db, shopId);
        if (!shop) {
            return toolResult({ error: "not_found", shopId }, `Bike shop "${shopId}" was not found or failed ECDSA signature verification.`, true);
        }
        const query = String(args.query || "").trim().toLowerCase();
        const category = String(args.category || "").trim().toLowerCase();
        const bikeMake = String(args.bikeMake || "").trim().toLowerCase();
        let items = [...shop.publicParts];
        if (category) {
            items = items.filter((p) => p.category.toLowerCase().includes(category));
        }
        if (query) {
            items = items.filter((p) => `${p.title} ${p.category} ${p.make} ${p.model} ${p.jobDescription}`
                .toLowerCase()
                .includes(query));
        }
        if (bikeMake) {
            items.sort((a, b) => {
                const am = a.make.toLowerCase().includes(bikeMake) ? 0 : 1;
                const bm = b.make.toLowerCase().includes(bikeMake) ? 0 : 1;
                return am - bm || a.title.localeCompare(b.title);
            });
        }
        const data = {
            shopId: shop.shopId,
            shopName: shop.shopName,
            openingHours: shop.openingHours,
            verified: true,
            count: items.length,
            items,
        };
        const summary = items.length === 0
            ? `${shop.shopName} has no matching verified Customer Menu items.`
            : `${shop.shopName} Customer Menu (${items.length} verified item(s)):\n` +
                items
                    .map((p) => `- [${p.id}] ${p.title} (${p.category}) — £${p.totalPrice.toFixed(2)} (parts £${p.itemPrice.toFixed(2)} + labour £${p.labourPrice.toFixed(2)})${p.jobDescription ? `\n  ${p.jobDescription.replace(/\n+/g, " ")}` : ""}`)
                    .join("\n");
        return toolResult(data, summary);
    }
    if (name === "get_shop_details") {
        const shopId = String(args.shopId || "").trim();
        if (!shopId) {
            return toolResult({ error: "shopId is required" }, "Missing required parameter: shopId", true);
        }
        const shop = await loadVerifiedPublicShopById(db, shopId);
        if (!shop) {
            return toolResult({ error: "not_found", shopId }, `Bike shop "${shopId}" was not found or failed ECDSA signature verification.`, true);
        }
        const data = {
            shopId: shop.shopId,
            shopName: shop.shopName,
            openingHours: shop.openingHours,
            phone: shop.phone,
            geohash: shop.geohash,
            lat: shop.lat,
            lng: shop.lng,
            mapListed: shop.mapListed,
            verified: true,
            verifiedShop: shop.verifiedShop,
            verifiedCustomerCount: shop.verifiedCustomerCount,
            instantBookingEnabled: shop.instantBookingEnabled,
            instantBookingSince: shop.instantBookingSince,
            instantBookingUpdatedAt: shop.instantBookingUpdatedAt,
            menuItemCount: shop.publicParts.length,
            publicParts: shop.publicParts,
            pages: shop.pages,
        };
        const summary = `${shop.shopName} (${shop.shopId})\n` +
            `Opening Hours: ${shop.openingHours || "Not listed"}\n` +
            `Phone: ${shop.phone || "Not listed"}\n` +
            `Location: ${shop.geohash || "Not listed"}\n` +
            `Instant Booking: ${shop.instantBookingEnabled ?
                `Enabled${shop.instantBookingSince ? ` (since ${shop.instantBookingSince})` : ""}` :
                "Disabled"}\n` +
            `Customer Menu: ${shop.publicParts.length} verified item(s), ${shop.pages.length} storefront page(s).`;
        return toolResult(data, summary);
    }
    if (name === "search_services_nearby") {
        const query = String(args.query || "").trim().toLowerCase();
        if (!query) {
            return toolResult({ error: "query is required" }, "Missing required parameter: query", true);
        }
        const origin = resolveOriginCoords(args);
        const radiusKm = typeof args.radiusKm === "number" && args.radiusKm > 0 ? args.radiusKm : 25;
        const allShops = await loadAllVerifiedPublicShops(db);
        const matches = [];
        for (const shop of allShops) {
            if (!shop.mapListed)
                continue;
            const distanceKm = origin && shop.lat !== null && shop.lng !== null
                ? Number(haversineDistanceKm(origin.lat, origin.lng, shop.lat, shop.lng).toFixed(2))
                : null;
            if (origin && (distanceKm === null || distanceKm > radiusKm))
                continue;
            for (const part of shop.publicParts) {
                const hay = `${part.title} ${part.category} ${part.make} ${part.model} ${part.jobDescription}`.toLowerCase();
                if (hay.includes(query)) {
                    matches.push({
                        shopId: shop.shopId,
                        shopName: shop.shopName,
                        openingHours: shop.openingHours,
                        distanceKm,
                        part,
                    });
                }
            }
        }
        matches.sort((a, b) => {
            var _a, _b;
            if (origin) {
                const dDiff = ((_a = a.distanceKm) !== null && _a !== void 0 ? _a : Infinity) - ((_b = b.distanceKm) !== null && _b !== void 0 ? _b : Infinity);
                if (dDiff !== 0)
                    return dDiff;
            }
            return a.part.totalPrice - b.part.totalPrice;
        });
        const summary = matches.length === 0
            ? `No verified Customer Menu services matched "${args.query}".`
            : matches
                .map((m) => `- ${m.part.title} at ${m.shopName} (£${m.part.totalPrice.toFixed(2)}, Hours: ${m.openingHours}${m.distanceKm !== null ? `, ${m.distanceKm} km` : ""})`)
                .join("\n");
        return toolResult({ query: String(args.query), count: matches.length, matches }, summary);
    }
    if (name === "create_booking_link") {
        const shopId = String(args.shopId || "").trim();
        if (!shopId) {
            return toolResult({ error: "shopId is required" }, "Missing required parameter: shopId", true);
        }
        const shop = await loadVerifiedPublicShopById(db, shopId);
        if (!shop) {
            return toolResult({ error: "not_found", shopId }, `Bike shop "${shopId}" was not found or failed ECDSA signature verification.`, true);
        }
        const requestedIds = Array.isArray(args.partIds)
            ? args.partIds.map((x) => String(x || "").trim()).filter(Boolean)
            : [];
        const selectedParts = [];
        const unknownPartIds = [];
        for (const pid of requestedIds) {
            const found = shop.publicParts.find((p) => p.id === pid);
            if (found)
                selectedParts.push(found);
            else
                unknownPartIds.push(pid);
        }
        const partsTotal = Number(selectedParts.reduce((sum, p) => sum + p.itemPrice, 0).toFixed(2));
        const labourTotal = Number(selectedParts.reduce((sum, p) => sum + p.labourPrice, 0).toFixed(2));
        const estimatedTotal = Number((partsTotal + labourTotal).toFixed(2));
        const params = new URLSearchParams();
        params.set("shop", shop.shopId);
        if (selectedParts.length > 0) {
            params.set("parts", selectedParts.map((p) => p.id).join(","));
        }
        if (typeof args.bikeMake === "string" && args.bikeMake.trim()) {
            params.set("make", args.bikeMake.trim());
        }
        if (typeof args.bikeModel === "string" && args.bikeModel.trim()) {
            params.set("model", args.bikeModel.trim());
        }
        if (typeof args.preferredDropOffTime === "string" && args.preferredDropOffTime.trim()) {
            params.set("dropoff", args.preferredDropOffTime.trim());
        }
        if (typeof args.notes === "string" && args.notes.trim()) {
            params.set("notes", args.notes.trim().slice(0, 300));
        }
        const baseUrl = (process.env.BIKEFIX_APP_URL || DEFAULT_APP_BASE_URL).replace(/\/+$/, "");
        const shopSlug = shop.shopId
            .toLowerCase()
            .replace(/^shop_/, "")
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "");
        const bookingUrl = shopSlug
            ? `${baseUrl}/shop/${encodeURIComponent(shopSlug)}/jobs/new?${params.toString()}`
            : `${baseUrl}/jobs/new?${params.toString()}`;
        const data = {
            shopId: shop.shopId,
            shopName: shop.shopName,
            openingHours: shop.openingHours,
            selectedParts,
            unknownPartIds,
            estimate: {
                currency: "GBP",
                partsTotal,
                labourTotal,
                estimatedTotal,
            },
            bookingUrl,
        };
        const summary = `Booking link ready for ${shop.shopName} (Hours: ${shop.openingHours || "Not listed"}):\n` +
            `Selected services: ${selectedParts.length} | Estimate: £${estimatedTotal.toFixed(2)} (parts £${partsTotal.toFixed(2)} + labour £${labourTotal.toFixed(2)})\n` +
            `${bookingUrl}`;
        return toolResult(data, summary);
    }
    return toolResult({ error: "unknown_tool", name }, `Unknown MCP tool: ${name}`, true);
}
async function handleResourceRead(db, uri) {
    const cleanUri = String(uri || "").trim();
    if (cleanUri === "bikefix://shops") {
        const shops = (await loadAllVerifiedPublicShops(db))
            .filter((s) => s.mapListed)
            .map((s) => ({
            shopId: s.shopId,
            shopName: s.shopName,
            openingHours: s.openingHours,
            phone: s.phone,
            geohash: s.geohash,
            lat: s.lat,
            lng: s.lng,
            menuItemCount: s.publicParts.length,
            verified: true,
        }));
        return {
            contents: [
                {
                    uri: cleanUri,
                    mimeType: "application/json",
                    text: JSON.stringify({ shops }, null, 2),
                },
            ],
        };
    }
    const menuMatch = cleanUri.match(/^bikefix:\/\/shops\/([^/]+)\/menu$/);
    if (menuMatch) {
        const shopId = decodeURIComponent(menuMatch[1]);
        const shop = await loadVerifiedPublicShopById(db, shopId);
        if (!shop) {
            throw { code: -32002, message: `Verified shop not found: ${shopId}` };
        }
        return {
            contents: [
                {
                    uri: cleanUri,
                    mimeType: "application/json",
                    text: JSON.stringify({
                        shopId: shop.shopId,
                        shopName: shop.shopName,
                        openingHours: shop.openingHours,
                        items: shop.publicParts,
                    }, null, 2),
                },
            ],
        };
    }
    const shopMatch = cleanUri.match(/^bikefix:\/\/shops\/([^/]+)$/);
    if (shopMatch) {
        const shopId = decodeURIComponent(shopMatch[1]);
        const shop = await loadVerifiedPublicShopById(db, shopId);
        if (!shop) {
            throw { code: -32002, message: `Verified shop not found: ${shopId}` };
        }
        return {
            contents: [
                {
                    uri: cleanUri,
                    mimeType: "application/json",
                    text: JSON.stringify(shop, null, 2),
                },
            ],
        };
    }
    throw { code: -32002, message: `Unknown resource URI: ${cleanUri}` };
}
async function processSingleJsonRpc(db, msg) {
    var _a, _b;
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || !msg.method) {
        return {
            jsonrpc: "2.0",
            id: (_a = msg === null || msg === void 0 ? void 0 : msg.id) !== null && _a !== void 0 ? _a : null,
            error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
        };
    }
    const id = msg.id !== undefined ? msg.id : null;
    const isNotification = msg.id === undefined;
    try {
        switch (msg.method) {
            case "initialize":
                return {
                    jsonrpc: "2.0",
                    id,
                    result: {
                        protocolVersion: MCP_PROTOCOL_VERSION,
                        capabilities: {
                            tools: { listChanged: false },
                            resources: { subscribe: false, listChanged: false },
                        },
                        serverInfo: SERVER_INFO,
                        instructions: "Read-only public Bikefix MCP server. All bike shops, opening hours, Customer Menu parts, and pages are cryptographically verified via ECDSA P-256 signatures before being returned.",
                    },
                };
            case "notifications/initialized":
            case "notifications/cancelled":
                return null;
            case "ping":
                return { jsonrpc: "2.0", id, result: {} };
            case "tools/list":
                return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
            case "tools/call": {
                const params = msg.params || {};
                const toolName = String(params.name || "");
                const toolArgs = (params.arguments || {});
                const result = await handleToolCall(db, toolName, toolArgs);
                return { jsonrpc: "2.0", id, result };
            }
            case "resources/list":
                return { jsonrpc: "2.0", id, result: { resources: MCP_RESOURCES } };
            case "resources/templates/list":
                return {
                    jsonrpc: "2.0",
                    id,
                    result: { resourceTemplates: MCP_RESOURCE_TEMPLATES },
                };
            case "resources/read": {
                const uri = String(((_b = msg.params) === null || _b === void 0 ? void 0 : _b.uri) || "");
                const result = await handleResourceRead(db, uri);
                return { jsonrpc: "2.0", id, result };
            }
            default:
                if (isNotification)
                    return null;
                return {
                    jsonrpc: "2.0",
                    id,
                    error: { code: -32601, message: `Method not found: ${msg.method}` },
                };
        }
    }
    catch (err) {
        if (isNotification)
            return null;
        const rpcErr = err;
        return {
            jsonrpc: "2.0",
            id,
            error: {
                code: typeof (rpcErr === null || rpcErr === void 0 ? void 0 : rpcErr.code) === "number" ? rpcErr.code : -32603,
                message: (rpcErr === null || rpcErr === void 0 ? void 0 : rpcErr.message) || "Internal MCP server error",
            },
        };
    }
}
function createMcpPublicHandler(db) {
    return functions
        .region("europe-west2")
        .https.onRequest(async (req, res) => {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id");
        if (req.method === "OPTIONS") {
            res.status(204).send("");
            return;
        }
        if (req.method === "GET") {
            res.status(200).json({
                name: SERVER_INFO.name,
                version: SERVER_INFO.version,
                protocolVersion: MCP_PROTOCOL_VERSION,
                transport: "streamable-http",
                readOnly: true,
                zeroKnowledge: true,
                tools: MCP_TOOLS.map((t) => t.name),
                resources: MCP_RESOURCES.map((r) => r.uri),
            });
            return;
        }
        if (req.method !== "POST") {
            res.status(405).json({ error: "Method not allowed. Use POST for MCP JSON-RPC." });
            return;
        }
        const body = req.body;
        if (Array.isArray(body)) {
            const responses = (await Promise.all(body.map((item) => processSingleJsonRpc(db, item)))).filter((r) => r !== null);
            if (responses.length === 0) {
                res.status(202).send("");
                return;
            }
            res.status(200).json(responses);
            return;
        }
        const single = await processSingleJsonRpc(db, body);
        if (single === null) {
            res.status(202).send("");
            return;
        }
        res.status(200).json(single);
    });
}
//# sourceMappingURL=mcpPublic.js.map