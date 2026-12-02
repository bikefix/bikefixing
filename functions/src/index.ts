import * as functions from "firebase-functions/v1";
// const functions = require("firebase-functions/v1")
import * as Typesense from "typesense";
import {initializeApp} from "firebase-admin/app";
import {getFirestore, FieldValue} from "firebase-admin/firestore";
import * as crypto from "crypto";
import {createMcpPublicHandler} from "./mcpPublic";

const app = initializeApp();
const db = getFirestore(app);

const typesense = new Typesense.Client({
  nodes: [
    {
      host: "ts.bikefix.co.uk",
      port: 443,
      protocol: "https",
    },
  ],
  apiKey: "WB8FxLnGo4Jx0xiyPi39YcDGFuGzvkTn2zqcM9ppPI35epzZ",
  connectionTimeoutSeconds: 20000,
});

export type user = {
    displayName: string | undefined
    name: string | undefined
    email: string | undefined
    phone: string | undefined
    phoneNumber: string | undefined
}
export type dateHash = string

export type part = {
    id: string
    displayName: string
    title: string
    "Last Order": string
    "Ordered by": string
    "Supplier Part No": string
    Supplier_ID: string
    category: string
    cost: number
    itemPrice: number
    jobDescription: string
    labourPrice: number
    make: string
    model: string
    weight: number
    content: string
}
export interface chat {
    [key: string]: msg
}
export type msg = {
    date: dateHash
    txt: string | null
    image: string | null
    video: string | null
}
export type Bike = {
    id: string
    displayName: string
    model: string
    make: string
    color: string
}

export type Job = {
    displayName: string
    id: string
    due: dateHash
    dueAtShop: dateHash
    bike: string
    updated: dateHash
    phone: string
    email: string
    sig: string
    path: string
    name: string
    chat: chat
    services: part[]
    to: string
    status: string
    Booked: dateHash | string
    ToDo: dateHash | string
    Ready: dateHash | string
    AwaitingCustomer: dateHash | string
    AwaitingParts: dateHash | string
    Collected: dateHash | string
    filed: dateHash | string
    theBike: Bike | null | undefined
    theBikeMake: string
    theBikeModel: string
    theServices: string
    forCustomer: user
}

const statuses = [
  "Booked",
  "ToDo",
  "Ready",
  "AwaitingCustomer",
  "AwaitingParts",
  "Collected",
  "filed",
];
/**
 * @param {dateHash} dateHash
 * @return {Date} date
 */
function dateFormHash(dateHash: dateHash): Date {
  return new Date(parseInt(dateHash||"11111" as dateHash, 36) * (15*60*1000));
}
/**
 * @param {Job} job
 * @return {string} status of job
 */
function getStatus(job: Job) {
  return statuses.reduce((a, v) => {
    console.log(dateFormHash(job[a as keyof Job] as dateHash));
    if (job[v as keyof Job] &&
      ((job[a as keyof Job] || "11111") < (job[v as keyof Job] || "11112"))) {
      return v;
    }
    return a;
  }, "Booked");
}

/*
 * This function is triggered when a new job is created or updated
 * It will update the Typesense index
 */
exports.updateTypesenceJobs = functions.region("europe-west2").
    firestore.document("users/{uID}/jobs/{id}").
    onWrite(async (change, context) => {
      if (process.env.FUNCTIONS_EMULATOR === "true") {
        return null;
      }
      const {uID, id} = context.params;
      if (
        change.before.exists &&
        change.after.exists &&
        JSON.stringify(change.before.data()) === JSON.stringify(change.after.data())
      ) {
        return null;
      }
      console.log("Updating Typesense for user", uID, "job", id);

      const userRef = db.doc("users/"+uID);
      const user = await userRef.get();

      if (!change.after.exists) { // deleted
        return typesense.collections("jobs").documents(id).delete();
      }
      let job = change.after.data() as Job;
      job.status = getStatus(job);

      const userData = job.forCustomer || (user.data() as user) || ({} as user);
      const n = job.forCustomer ? job.forCustomer.name : userData.displayName;
      const e = job.forCustomer ? job.forCustomer.email : userData.email;
      const userPhone = userData.phone || userData.phoneNumber;
      const p = job.forCustomer ? job.forCustomer.phone : userPhone;
      job = {
        ...job,
        name: n || "",
        phone: p || "",
        email: e || "",
        bike: job.bike || "",
        updated: job.updated || "",
        due: job.due || "",
        dueAtShop: job.dueAtShop || "",
        Booked: job.Booked || "",
        ToDo: job.ToDo || "",
        Ready: job.Ready || "",
        AwaitingCustomer: job.AwaitingCustomer || "",
        AwaitingParts: job.AwaitingParts || "",
        Collected: job.Collected || "",
        filed: job.filed || "",
        status: getStatus(job as Job),
        id: change.after.id,
      } as Job;
      if (job.bike) {
        const bike = await userRef.collection("bikes").doc(job.bike).get();
        job.theBike = bike.data() as Bike;
      }

      job.theBikeMake = (job.theBike ? job.theBike.make : "") || "";
      job.theBikeModel = (job.theBike ? job.theBike.model : "") || "";
      if (Array.isArray(job.services)) {
        job.theServices = job.services.map((s) => s.title).join(", ");
      } else {
        job.theServices = "";
      }

      if (job.to) {
        return typesense.collections("jobs").documents(id).delete();
      }

      if (!change.before.exists) { // new
        return typesense.collections("jobs").documents().create(job);
      }
      return typesense.collections("jobs").documents(id).update(job);
    });

function spkiBase64ToPem(base64: string): string {
  const clean = base64.replace(/[\r\n\s]/g, "");
  const lines = clean.match(/.{1,64}/g) || [clean];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----`;
}

export function verifySignature(
  publicKeyBase64: string,
  signatureBase64: string,
  dataString: string
): boolean {
  if (!publicKeyBase64 || !signatureBase64 || !dataString) return false;
  try {
    const pem = spkiBase64ToPem(publicKeyBase64);
    const sigBuffer = Buffer.from(signatureBase64, "base64");
    const dataBuf = typeof dataString === "string" ? dataString : JSON.stringify(dataString);

    try {
      const verifier1363 = crypto.createVerify("SHA256");
      verifier1363.update(dataBuf);
      verifier1363.end();
      if (verifier1363.verify({key: pem, dsaEncoding: "ieee-p1363"}, sigBuffer)) {
        return true;
      }
    } catch (_e1) {
      // fallback to DER
    }

    const verifierDer = crypto.createVerify("SHA256");
    verifierDer.update(dataBuf);
    verifierDer.end();
    return verifierDer.verify(pem, sigBuffer);
  } catch (err) {
    console.error("Server signature verification error:", err);
    return false;
  }
}

const ROLLBACK_GUARD_COLLECTION = "_function_guards";
const ROLLBACK_TOKEN_TTL_MS = 300_000;
const ROLLBACK_CIRCUIT_WINDOW_MS = 15_000;
const MAX_ROLLBACKS_PER_WINDOW = 3;

function isValidSignedShareData(
  docId: string,
  data: FirebaseFirestore.DocumentData | null | undefined
): boolean {
  if (!data) return false;
  if (typeof data.ciphertext !== "string" || !data.ciphertext.startsWith("ENC:")) {
    return false;
  }
  if (
    typeof data.writerPublicKey !== "string" ||
    !data.writerPublicKey.trim() ||
    typeof data.signature !== "string" ||
    !data.signature.trim()
  ) {
    return false;
  }
  const payloadString = `${docId}:${data.ciphertext}:${data.hashOfdata || ""}`;
  return verifySignature(data.writerPublicKey, data.signature, payloadString);
}

function hasSameShareSecurityFields(
  beforeData: FirebaseFirestore.DocumentData,
  afterData: FirebaseFirestore.DocumentData
): boolean {
  const beforeAllowed = Array.isArray(beforeData.allowedPublicKeys) ?
    [...beforeData.allowedPublicKeys].sort() : [];
  const afterAllowed = Array.isArray(afterData.allowedPublicKeys) ?
    [...afterData.allowedPublicKeys].sort() : [];
  return (
    beforeData.ciphertext === afterData.ciphertext &&
    (beforeData.hashOfdata || "") === (afterData.hashOfdata || "") &&
    beforeData.writerPublicKey === afterData.writerPublicKey &&
    beforeData.signature === afterData.signature &&
    beforeData.ownerPublicKey === afterData.ownerPublicKey &&
    JSON.stringify(beforeAllowed) === JSON.stringify(afterAllowed)
  );
}

/**
 * Safely performs a single rollback or delete on shared_jobs/{docId} with 4 atomic loop-prevention layers:
 * 0. Event-ID idempotency guard against Cloud Functions at-least-once retry deliveries.
 * 1. Never rolls back to a `beforeData` that is not itself cryptographically valid (deletes once instead,
 *    and deletes never fire `.onCreate` or `.onUpdate`).
 * 2. Records an unspoofable rollback token in server-only `_function_guards` so the
 *    follow-up trigger recognizes its own rollback even if an attacker hijacked ownerPublicKey.
 * 3. Trips an atomic per-doc circuit breaker if >3 rollbacks happen within 15s.
 */
async function performGuardedShareRollback(
  docId: string,
  ref: FirebaseFirestore.DocumentReference,
  beforeData: FirebaseFirestore.DocumentData | null | undefined,
  afterData: FirebaseFirestore.DocumentData | null | undefined,
  eventId: string
): Promise<FirebaseFirestore.WriteResult | null> {
  const guardRef = db.collection(ROLLBACK_GUARD_COLLECTION).doc(`share_${docId}`);
  const now = Date.now();
  const hasValidBefore = Boolean(beforeData && isValidSignedShareData(docId, beforeData));

  const action = await db.runTransaction(async (tx): Promise<"noop" | "rollback" | "delete"> => {
    const guardSnap = await tx.get(guardRef);
    const guardData = guardSnap.exists ? guardSnap.data() || {} : {};

    // Layer 0: Idempotency guard for Cloud Functions at-least-once event redelivery
    if (eventId && guardData.lastHandledEventId === eventId) {
      return "noop";
    }

    // Layer 2: Recognize our own rollback write (even across owner/allowedPublicKeys hijacks)
    const pending = guardData.pendingRollback;
    if (
      pending &&
      afterData &&
      typeof pending.expiresAt === "number" &&
      pending.expiresAt > now &&
      pending.expectedCiphertext === afterData.ciphertext &&
      pending.expectedSignature === afterData.signature &&
      pending.expectedWriterPublicKey === afterData.writerPublicKey &&
      (pending.expectedOwnerPublicKey || "") === (afterData.ownerPublicKey || "")
    ) {
      tx.set(guardRef, {
        pendingRollback: FieldValue.delete(),
        lastConsumedRollbackAt: now,
        ...(eventId ? {lastHandledEventId: eventId} : {}),
      }, {merge: true});
      return "noop";
    }

    // Layer 3: Hard circuit breaker against runaway write loops
    const windowStart = typeof guardData.rollbackWindowStart === "number" ?
      guardData.rollbackWindowStart : 0;
    const inWindow = now - windowStart < ROLLBACK_CIRCUIT_WINDOW_MS;
    const nextCount = inWindow ? (Number(guardData.rollbackCount) || 0) + 1 : 1;
    const nextWindowStart = inWindow ? windowStart : now;

    if (nextCount > MAX_ROLLBACKS_PER_WINDOW) {
      console.error(
        `[onShareDocumentWrite] CIRCUIT BREAKER TRIPPED for ${docId} (${nextCount} rollbacks in ${ROLLBACK_CIRCUIT_WINDOW_MS}ms). Halting writes to prevent infinite loop.`
      );
      return "noop";
    }

    // Layer 1: Only restore a cryptographically valid `beforeData`; otherwise delete once
    // (deletes do not trigger `.onCreate` or `.onUpdate`, preventing delete<->recreate loops).
    if (hasValidBefore && beforeData) {
      tx.set(guardRef, {
        pendingRollback: {
          expectedCiphertext: beforeData.ciphertext,
          expectedSignature: beforeData.signature,
          expectedWriterPublicKey: beforeData.writerPublicKey,
          expectedOwnerPublicKey: beforeData.ownerPublicKey || "",
          triggeredByEventId: eventId || "",
          expiresAt: now + ROLLBACK_TOKEN_TTL_MS,
        },
        ...(eventId ? {lastHandledEventId: eventId} : {}),
        rollbackWindowStart: nextWindowStart,
        rollbackCount: nextCount,
        totalRollbacks: (Number(guardData.totalRollbacks) || 0) + 1,
        lastRollbackAt: now,
      }, {merge: true});
      return "rollback";
    }

    tx.set(guardRef, {
      ...(eventId ? {lastHandledEventId: eventId} : {}),
      rollbackWindowStart: nextWindowStart,
      rollbackCount: nextCount,
      totalDeletes: (Number(guardData.totalDeletes) || 0) + 1,
      lastRollbackAt: now,
    }, {merge: true});
    return "delete";
  });

  if (action === "rollback" && beforeData) {
    return ref.set(beforeData);
  }
  if (action === "delete") {
    return ref.delete();
  }
  return null;
}

exports.onShareDocumentCreate = functions.region("europe-west2").
    firestore.document("shared_jobs/{docId}").
    onCreate(async (snap, context) => {
      const docId = context.params.docId;
      const afterData = snap.data();
      if (!afterData) return null;

      // Every newly created shared_jobs doc MUST have valid ENC: ciphertext, a valid ECDSA
      // signature, and a matching ownerPublicKey (if set); otherwise delete it immediately.
      if (
        !isValidSignedShareData(docId, afterData) ||
        (afterData.ownerPublicKey && afterData.ownerPublicKey !== afterData.writerPublicKey)
      ) {
        return performGuardedShareRollback(
          docId,
          snap.ref,
          null,
          afterData,
          context.eventId
        );
      }
      // Valid creation: perform ZERO Firestore writes -> runs strictly once!
      return null;
    });

exports.onShareDocumentWrite = functions.region("europe-west2").
    firestore.document("shared_jobs/{docId}").
    onUpdate(async (change, context) => {
      const docId = context.params.docId;
      const beforeData = change.before.data();
      const afterData = change.after.data();
      if (!afterData) return null;

      // Fast no-op exit: if security-relevant fields are unchanged (e.g. timestamp touch),
      // perform ZERO Firestore reads/writes and stop immediately.
      if (beforeData && hasSameShareSecurityFields(beforeData, afterData)) {
        return null;
      }

      // Every updated shared_jobs doc MUST remain validly ECDSA-signed with ENC: ciphertext.
      if (!isValidSignedShareData(docId, afterData)) {
        return performGuardedShareRollback(
          docId,
          change.after.ref,
          beforeData,
          afterData,
          context.eventId
        );
      }

      if (beforeData && (beforeData.ownerPublicKey || beforeData.signature)) {
        const owner = beforeData.ownerPublicKey || beforeData.writerPublicKey;
        const ownerChanged = Boolean(
          beforeData.ownerPublicKey && afterData.ownerPublicKey !== beforeData.ownerPublicKey
        );
        const allowed = Array.isArray(beforeData.allowedPublicKeys) ?
          beforeData.allowedPublicKeys : [];
        const isAllowed = allowed.includes(afterData.writerPublicKey) ||
          owner === afterData.writerPublicKey;
        if (ownerChanged || !isAllowed) {
          return performGuardedShareRollback(
            docId,
            change.after.ref,
            beforeData,
            afterData,
            context.eventId
          );
        }
      }
      // Valid update: perform ZERO Firestore writes -> runs strictly once per user update!
      return null;
    });

export interface JobMessageNotificationEvent {
  docId: string;
  msgId: string;
  writerPublicKey: string;
  recipientPublicKeys: string[];
  timestamp: number;
}

export interface ExternalMessageTransportAdapter {
  name: string;
  send(event: JobMessageNotificationEvent): Promise<void>;
}

const externalMessageTransports: ExternalMessageTransportAdapter[] = [];

export function registerExternalMessageTransport(adapter: ExternalMessageTransportAdapter) {
  externalMessageTransports.push(adapter);
}

const SHOP_VERIFICATION_COLLECTION = "_shop_verification";
const VERIFIED_SHOP_MIN_CUSTOMERS = 3;

function hashPublicKeyHex(publicKeyBase64: string): string {
  return crypto.createHash("sha256").update(publicKeyBase64).digest("hex");
}

/**
 * Zero-knowledge shop verification:
 * Tracks distinct ECDSA-verified writerPublicKeys per job chat without ever reading
 * encrypted message content. Once a chat has back-and-forth messages (>= 2 distinct
 * signed keys) involving a registered shop's ownerPublicKey, credits that shop with
 * each distinct customer key hash. At >= 3 distinct customers, marks `verifiedShop: true`
 * on `shop_public/{shopId}` (server-only, unforgeable by clients).
 */
async function recordBackAndForthChatForShopVerification(
  docId: string,
  writerPublicKey: string
): Promise<void> {
  const chatTrackRef = db.collection(SHOP_VERIFICATION_COLLECTION).doc(`chat_${docId}`);
  const participantKeys = await db.runTransaction(async (tx) => {
    const chatSnap = await tx.get(chatTrackRef);
    const prevKeys: string[] =
      chatSnap.exists && Array.isArray(chatSnap.data()?.participantKeys) ?
        chatSnap.data()!.participantKeys :
        [];

    const participantSet = new Set<string>(prevKeys.filter((k) => typeof k === "string" && k));
    const hadWriter = participantSet.has(writerPublicKey);
    participantSet.add(writerPublicKey);
    const nextKeys = Array.from(participantSet);

    if (!hadWriter || !chatSnap.exists) {
      tx.set(chatTrackRef, {
        docId,
        participantKeys: nextKeys,
        hasBackAndForth: nextKeys.length >= 2,
        updatedAt: Date.now(),
      }, {merge: true});
    }
    return nextKeys;
  });

  // Only count as back-and-forth once at least 2 distinct signed participants have messaged
  if (participantKeys.length < 2) {
    return;
  }

  // Check if any participant in this back-and-forth conversation is a published bike shop
  for (const candidateShopPk of participantKeys) {
    const shopsSnap = await db
      .collection("shop_public")
      .where("ownerPublicKey", "==", candidateShopPk)
      .get();
    if (shopsSnap.empty) continue;

    const customerKeyHashes = participantKeys
      .filter((pk) => pk !== candidateShopPk)
      .map((pk) => hashPublicKeyHex(pk));
    if (customerKeyHashes.length === 0) continue;

    for (const shopDoc of shopsSnap.docs) {
      const shopId = shopDoc.id;
      const shopTrackRef = db.collection(SHOP_VERIFICATION_COLLECTION).doc(`shop_${shopId}`);

      await db.runTransaction(async (tx) => {
        const [shopTrackSnap, freshShopSnap] = await Promise.all([
          tx.get(shopTrackRef),
          tx.get(shopDoc.ref),
        ]);
        const prevHashes: string[] =
          shopTrackSnap.exists && Array.isArray(shopTrackSnap.data()?.customerKeyHashes) ?
            shopTrackSnap.data()!.customerKeyHashes :
            [];

        const mergedSet = new Set<string>(prevHashes.filter((h) => typeof h === "string" && h));
        const beforeSize = mergedSet.size;
        customerKeyHashes.forEach((h) => mergedSet.add(h));
        const nextHashes = Array.from(mergedSet);
        const nextCount = nextHashes.length;
        const isVerified = nextCount >= VERIFIED_SHOP_MIN_CUSTOMERS;

        const currentShopData = freshShopSnap.exists ? freshShopSnap.data() || {} : {};
        const currentCount = Number(currentShopData.verifiedCustomerCount || 0);
        const currentVerified = Boolean(currentShopData.verifiedShop);

        if (nextCount !== beforeSize || !shopTrackSnap.exists) {
          tx.set(shopTrackRef, {
            shopId,
            ownerPublicKey: candidateShopPk,
            customerKeyHashes: nextHashes,
            verifiedCustomerCount: nextCount,
            verifiedShop: isVerified,
            updatedAt: Date.now(),
          }, {merge: true});
        }

        if (freshShopSnap.exists && (currentCount !== nextCount || currentVerified !== isVerified)) {
          tx.set(shopDoc.ref, {
            verifiedCustomerCount: nextCount,
            verifiedShop: isVerified,
          }, {merge: true});
        }
      });
    }
  }
}

exports.onHabitChatMessageWrite = functions.region("europe-west2").
    firestore.document("job_chats/{docId}/messages/{msgId}").
    onCreate(async (snap, context) => {
      const {docId, msgId} = context.params;
      const afterData = snap.data();
      if (!afterData) return null;

      const {ciphertext, writerPublicKey, signature} = afterData;
      if (
        typeof ciphertext !== "string" ||
        !ciphertext.startsWith("ENC:") ||
        typeof writerPublicKey !== "string" ||
        !writerPublicKey.trim() ||
        typeof signature !== "string" ||
        !signature.trim()
      ) {
        return snap.ref.delete();
      }
      const payloadString = `${docId}:${msgId}:${ciphertext}`;
      if (!verifySignature(writerPublicKey, signature, payloadString)) {
        return snap.ref.delete();
      }
      const shareSnap = await db.collection("shared_jobs").doc(docId).get();
      if (!shareSnap.exists) {
        return snap.ref.delete();
      }
      const shareData = shareSnap.data() || {};
      const allowed = Array.isArray(shareData.allowedPublicKeys) ?
        shareData.allowedPublicKeys : [];
      const owner = shareData.ownerPublicKey || shareData.writerPublicKey;
      if (!allowed.includes(writerPublicKey) && owner !== writerPublicKey) {
        return snap.ref.delete();
      }

      // Record back-and-forth verified chat participation for shop verification (3+ distinct customers)
      try {
        await recordBackAndForthChatForShopVerification(docId, writerPublicKey);
      } catch (err) {
        console.warn(`[onHabitChatMessageWrite] Shop verification tracking note for ${docId}:`, err);
      }

      // Notify participants in the shared job whose public key differs from writerPublicKey
      const allParticipants = Array.from(new Set([...allowed, ...(owner ? [owner] : [])]));
      const recipientPublicKeys = allParticipants.filter((pk) => pk && pk !== writerPublicKey);
      if (recipientPublicKeys.length > 0 && externalMessageTransports.length > 0) {
        const evt: JobMessageNotificationEvent = {
          docId,
          msgId,
          writerPublicKey,
          recipientPublicKeys,
          timestamp: Date.now(),
        };
        await Promise.all(
          externalMessageTransports.map((t) =>
            t.send(evt).catch((err) => console.error(`Transport ${t.name} error:`, err))
          )
        );
      }
      return null;
    });

/**
 * Server-verified callable write for shared jobs (/shared_jobs/{docId}).
 * Enforces AES-256-GCM ENC: prefix, ECDSA P-256 signature verification,
 * and allowedPublicKeys authorization.
 */
exports.verifyAndWriteShare = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {
        docId,
        ciphertext,
        hashOfdata,
        writerPublicKey,
        signature,
        ownerPublicKey,
      } = data || {};

      if (!docId || !ciphertext || !writerPublicKey || !signature) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing required fields (docId, ciphertext, writerPublicKey, signature)."
        );
      }
      if (typeof ciphertext !== "string" || !ciphertext.startsWith("ENC:")) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Zero-knowledge ciphertext (ENC:...) is required."
        );
      }

      const payloadString = `${docId}:${ciphertext}:${hashOfdata || ""}`;
      if (!verifySignature(writerPublicKey, signature, payloadString)) {
        throw new functions.https.HttpsError(
          "unauthenticated",
          "Invalid ECDSA signature for shared job payload."
        );
      }

      const shareRef = db.collection("shared_jobs").doc(docId);
      const snap = await shareRef.get();

      if (snap.exists) {
        const existing = snap.data() || {};
        const allowed: string[] = Array.isArray(existing.allowedPublicKeys) ?
          existing.allowedPublicKeys : [];
        const existingOwner = existing.ownerPublicKey || existing.writerPublicKey;

        if (
          allowed.length > 0 &&
          !allowed.includes(writerPublicKey) &&
          existingOwner !== writerPublicKey
        ) {
          throw new functions.https.HttpsError(
            "permission-denied",
            "Writer public key is not authorized for this shared job."
          );
        }

        const updatedAllowed = Array.from(
          new Set([...allowed, writerPublicKey, ...(existingOwner ? [existingOwner] : [])])
        );
        await shareRef.set({
          ciphertext,
          hashOfdata: hashOfdata || "",
          writerPublicKey,
          signature,
          ownerPublicKey: existingOwner || ownerPublicKey || writerPublicKey,
          allowedPublicKeys: updatedAllowed,
          updatedAt: FieldValue.serverTimestamp(),
        }, {merge: true});
      } else {
        const initialOwner = ownerPublicKey || writerPublicKey;
        await shareRef.set({
          ciphertext,
          hashOfdata: hashOfdata || "",
          writerPublicKey,
          signature,
          ownerPublicKey: initialOwner,
          allowedPublicKeys: [initialOwner],
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      return {success: true, docId};
    });

/**
 * Create a single-use co-editor invite token for a shared job.
 */
exports.createInviteToken = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {docId, ownerPublicKey, signature} = data || {};
      if (!docId || !ownerPublicKey || !signature) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing docId, ownerPublicKey, or signature."
        );
      }

      const authPayload = `${docId}:create_invite`;
      if (!verifySignature(ownerPublicKey, signature, authPayload)) {
        throw new functions.https.HttpsError(
          "unauthenticated",
          "Invalid signature for invite creation."
        );
      }

      const shareSnap = await db.collection("shared_jobs").doc(docId).get();
      if (!shareSnap.exists) {
        throw new functions.https.HttpsError("not-found", "Shared job document does not exist.");
      }

      const existing = shareSnap.data() || {};
      const allowed: string[] = Array.isArray(existing.allowedPublicKeys) ?
        existing.allowedPublicKeys : [];
      if (
        existing.ownerPublicKey &&
        existing.ownerPublicKey !== ownerPublicKey &&
        !allowed.includes(ownerPublicKey)
      ) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "Only authorized owners/editors can create invite tokens."
        );
      }

      const token = "inv_" + crypto.randomBytes(12).toString("hex");
      await db.collection("job_invites").doc(token).set({
        docId,
        ownerPublicKey,
        used: false,
        createdAt: FieldValue.serverTimestamp(),
      });

      return {success: true, token, docId};
    });

/**
 * Redeem a single-use co-editor invite token and add recipientPublicKey to allowedPublicKeys.
 */
exports.redeemInviteToken = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {docId, token, recipientPublicKey} = data || {};
      if (!docId || !token || !recipientPublicKey) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing docId, token, or recipientPublicKey."
        );
      }

      const inviteRef = db.collection("job_invites").doc(token);
      const inviteSnap = await inviteRef.get();
      if (!inviteSnap.exists) {
        throw new functions.https.HttpsError("not-found", "Invite token not found.");
      }

      const inviteData = inviteSnap.data() || {};
      if (inviteData.docId !== docId) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Invite token does not match shared job ID."
        );
      }
      if (inviteData.used === true) {
        throw new functions.https.HttpsError(
          "already-exists",
          "This invite link has already been used."
        );
      }

      const shareRef = db.collection("shared_jobs").doc(docId);
      const shareSnap = await shareRef.get();
      if (!shareSnap.exists) {
        throw new functions.https.HttpsError("not-found", "Shared job document no longer exists.");
      }

      const shareData = shareSnap.data() || {};
      const allowed: string[] = Array.isArray(shareData.allowedPublicKeys) ?
        shareData.allowedPublicKeys : [];
      const updatedAllowed = Array.from(new Set([...allowed, recipientPublicKey]));

      await db.runTransaction(async (tx) => {
        tx.update(shareRef, {
          allowedPublicKeys: updatedAllowed,
          updatedAt: FieldValue.serverTimestamp(),
        });
        tx.update(inviteRef, {
          used: true,
          usedAt: FieldValue.serverTimestamp(),
          usedBy: recipientPublicKey,
        });
      });

      return {success: true, docId};
    });

/**
 * Server-verified callable write for encrypted job chat messages (/job_chats/{docId}/messages/{msgId}).
 */
exports.verifyAndWriteChatMessage = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {docId, msgId, ciphertext, writerPublicKey, signature} = data || {};
      if (!docId || !msgId || !ciphertext || !writerPublicKey || !signature) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing required fields (docId, msgId, ciphertext, writerPublicKey, signature)."
        );
      }
      if (typeof ciphertext !== "string" || !ciphertext.startsWith("ENC:")) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Zero-knowledge ciphertext (ENC:...) is required for chat messages."
        );
      }

      const payloadString = `${docId}:${msgId}:${ciphertext}`;
      if (!verifySignature(writerPublicKey, signature, payloadString)) {
        throw new functions.https.HttpsError(
          "unauthenticated",
          "Invalid ECDSA signature for chat message."
        );
      }

      const shareSnap = await db.collection("shared_jobs").doc(docId).get();
      if (!shareSnap.exists) {
        throw new functions.https.HttpsError("not-found", "Shared job document does not exist.");
      }

      const shareData = shareSnap.data() || {};
      const allowed: string[] = Array.isArray(shareData.allowedPublicKeys) ?
        shareData.allowedPublicKeys : [];
      const owner = shareData.ownerPublicKey || shareData.writerPublicKey;
      if (!allowed.includes(writerPublicKey) && owner !== writerPublicKey) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "Writer public key is not authorized for this shared job chat."
        );
      }

      await db.collection("job_chats").doc(docId).collection("messages").doc(msgId).set({
        docId,
        msgId,
        ciphertext,
        writerPublicKey,
        signature,
        timestamp: FieldValue.serverTimestamp(),
      });

      return {success: true, docId, msgId};
    });

/**
 * Private-key-verified deletion of a bike shop's public cloud data (`shop_public/{shopId}`
 * and any legacy `shop_pages` owned by the same public key).
 * Direct client deletes remain forbidden in `firestore.rules`; callers must sign a fresh
 * timestamped challenge (`delete_shop_public:{shopId}:{timestamp}`) with the ECDSA P-256
 * private key corresponding to the shop's `ownerPublicKey`.
 */
exports.deletePublicShopShare = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {shopId, ownerPublicKey, timestamp, signature} = data || {};
      const cleanShopId = String(shopId || "").trim();
      const cleanPk = String(ownerPublicKey || "").trim();
      const ts = Number(timestamp);
      const cleanSig = String(signature || "").trim();

      if (!cleanShopId || !cleanPk || !Number.isFinite(ts) || !cleanSig) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing required fields (shopId, ownerPublicKey, timestamp, signature)."
        );
      }

      const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
      if (Math.abs(Date.now() - ts) > MAX_CLOCK_SKEW_MS) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Delete request timestamp is expired or invalid."
        );
      }

      const payloadString = `delete_shop_public:${cleanShopId}:${ts}`;
      if (!verifySignature(cleanPk, cleanSig, payloadString)) {
        throw new functions.https.HttpsError(
          "unauthenticated",
          "Invalid ECDSA signature — possession of the shop's private key is required."
        );
      }

      const shopRef = db.collection("shop_public").doc(cleanShopId);
      const shopSnap = await shopRef.get();

      let deletedPublicDoc = false;
      if (shopSnap.exists) {
        const existingOwnerPk = String(shopSnap.data()?.ownerPublicKey || "").trim();
        if (!existingOwnerPk || existingOwnerPk !== cleanPk) {
          throw new functions.https.HttpsError(
            "permission-denied",
            "Only the holder of this shop's private key can remove its public data."
          );
        }
        await shopRef.delete();
        deletedPublicDoc = true;
      }

      // Also remove any legacy public shop_pages owned by this exact key for this shop
      const legacyPagesSnap = await db
        .collection("shop_pages")
        .where("shopId", "==", cleanShopId)
        .where("ownerPublicKey", "==", cleanPk)
        .get();
      let deletedPagesCount = 0;
      if (!legacyPagesSnap.empty) {
        const batch = db.batch();
        legacyPagesSnap.docs.forEach((doc) => {
          batch.delete(doc.ref);
          deletedPagesCount += 1;
        });
        await batch.commit();
      }

      return {
        success: true,
        deleted: deletedPublicDoc || deletedPagesCount > 0,
        shopId: cleanShopId,
        deletedPagesCount,
      };
    });

/**
 * Level 1 Public Storefront MCP Server (Streamable HTTP JSON-RPC 2.0).
 * Read-only, ECDSA-verified access to public bike shops, opening hours,
 * Customer Menus, and storefront pages (strictly zero private data).
 */
exports.mcpPublic = createMcpPublicHandler(db);

//exports.users = require("./users")
//exports.sync  = require("./sync")
