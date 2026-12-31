import * as functions from "firebase-functions/v1";
import {initializeApp} from "firebase-admin/app";
import {getFirestore, FieldValue} from "firebase-admin/firestore";
import * as crypto from "crypto";
import {createMcpPublicHandler, loadVerifiedPublicShopById} from "./mcpPublic";

const app = initializeApp();
const db = getFirestore(app);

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
  const cleanKey = publicKeyBase64.replace(/[\r\n\s]/g, "");
  if (!/^[A-Za-z0-9+/=]{32,}$/.test(cleanKey)) return false;

  let keyObj: crypto.KeyObject;
  try {
    keyObj = crypto.createPublicKey({
      key: spkiBase64ToPem(cleanKey),
      format: "pem",
    });
  } catch {
    // Untrusted/malformed SPKI public key (e.g. forged or corrupted request)
    return false;
  }

  try {
    const sigBuffer = Buffer.from(signatureBase64, "base64");
    if (sigBuffer.length === 0) return false;
    const dataBuf = typeof dataString === "string" ? dataString : JSON.stringify(dataString);

    try {
      const verifier1363 = crypto.createVerify("SHA256");
      verifier1363.update(dataBuf);
      verifier1363.end();
      if (verifier1363.verify({key: keyObj, dsaEncoding: "ieee-p1363"}, sigBuffer)) {
        return true;
      }
    } catch {
      // fallback to DER
    }

    const verifierDer = crypto.createVerify("SHA256");
    verifierDer.update(dataBuf);
    verifierDer.end();
    return verifierDer.verify(keyObj, sigBuffer);
  } catch {
    return false;
  }
}

const ROLLBACK_GUARD_COLLECTION = "_function_guards";
const ROLLBACK_TOKEN_TTL_MS = 300_000;
const ROLLBACK_CIRCUIT_WINDOW_MS = 15_000;
const MAX_ROLLBACKS_PER_WINDOW = 3;
const CHUNK_DELETE_BATCH_LIMIT = 400;

function timingSafeEqualHex(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const cleanA = a.trim().toLowerCase();
  const cleanB = b.trim().toLowerCase();
  if (!cleanA || cleanA.length !== cleanB.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(cleanA, "utf8"), Buffer.from(cleanB, "utf8"));
  } catch {
    return false;
  }
}

async function deleteDocsInBatches(
  docs: FirebaseFirestore.QueryDocumentSnapshot[]
): Promise<number> {
  if (!docs || docs.length === 0) return 0;
  for (let i = 0; i < docs.length; i += CHUNK_DELETE_BATCH_LIMIT) {
    const batch = db.batch();
    docs.slice(i, i + CHUNK_DELETE_BATCH_LIMIT).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  return docs.length;
}

/**
 * Deletes superseded chunk documents under `<doc>/chunks/*` when a parent document
 * rotates to a new `chunkPrefix` or transitions from chunked back to inline storage.
 * Performs ZERO reads/writes on inline documents or unchanged chunk prefixes.
 */
async function cleanupSupersededChunks(
  docRef: FirebaseFirestore.DocumentReference,
  beforeData: FirebaseFirestore.DocumentData | null | undefined,
  afterData: FirebaseFirestore.DocumentData | null | undefined
): Promise<number> {
  const prevPrefix = typeof beforeData?.chunkPrefix === "string" ?
    beforeData.chunkPrefix.trim() : "";
  const nextPrefix = typeof afterData?.chunkPrefix === "string" ?
    afterData.chunkPrefix.trim() : "";
  const wasChunked = Boolean(beforeData?.chunked || prevPrefix);
  if (!wasChunked) return 0;
  if (afterData?.chunked && prevPrefix && prevPrefix === nextPrefix) {
    return 0;
  }

  const chunksCol = docRef.collection("chunks");
  let docsToDelete: FirebaseFirestore.QueryDocumentSnapshot[] = [];
  if (prevPrefix) {
    const snap = await chunksCol.where("chunkPrefix", "==", prevPrefix).get();
    docsToDelete = snap.docs.filter((d) => d.data()?.chunkPrefix !== nextPrefix);
  } else if (!afterData?.chunked) {
    const snap = await chunksCol.get();
    docsToDelete = snap.docs;
  }
  return deleteDocsInBatches(docsToDelete);
}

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

function isValidSignedSyncData(
  prefix: "workshop_sync" | "rider_sync",
  syncCode: string,
  data: FirebaseFirestore.DocumentData | null | undefined
): boolean {
  if (
    !data ||
    typeof data.ciphertext !== "string" ||
    !data.ciphertext.startsWith("ENC:")
  ) {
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
  const normalizedCode = String(syncCode || "").trim().toUpperCase();
  const payloadString = `${prefix}:${normalizedCode}:${data.ciphertext}:${data.hashOfdata || ""}`;
  return verifySignature(data.writerPublicKey, data.signature, payloadString);
}

function isValidSignedWorkshopSyncData(
  syncCode: string,
  data: FirebaseFirestore.DocumentData | null | undefined
): boolean {
  return isValidSignedSyncData("workshop_sync", syncCode, data);
}

function isValidSignedRiderSyncData(
  syncCode: string,
  data: FirebaseFirestore.DocumentData | null | undefined
): boolean {
  return isValidSignedSyncData("rider_sync", syncCode, data);
}

function hasSameShareSecurityFields(
  beforeData: FirebaseFirestore.DocumentData,
  afterData: FirebaseFirestore.DocumentData
): boolean {
  const beforeAllowed = Array.isArray(beforeData.allowedPublicKeys) ?
    [...beforeData.allowedPublicKeys].sort() : [];
  const afterAllowed = Array.isArray(afterData.allowedPublicKeys) ?
    [...afterData.allowedPublicKeys].sort() : [];
  const beforeChat = Array.isArray(beforeData.chatPublicKeys) ?
    [...beforeData.chatPublicKeys].sort() : [];
  const afterChat = Array.isArray(afterData.chatPublicKeys) ?
    [...afterData.chatPublicKeys].sort() : [];
  const beforeRevoked = Array.isArray(beforeData.revokedPublicKeys) ?
    [...beforeData.revokedPublicKeys].sort() : [];
  const afterRevoked = Array.isArray(afterData.revokedPublicKeys) ?
    [...afterData.revokedPublicKeys].sort() : [];
  return (
    beforeData.ciphertext === afterData.ciphertext &&
    (beforeData.hashOfdata || "") === (afterData.hashOfdata || "") &&
    (beforeData.chunkPrefix || "") === (afterData.chunkPrefix || "") &&
    Boolean(beforeData.chunked) === Boolean(afterData.chunked) &&
    beforeData.writerPublicKey === afterData.writerPublicKey &&
    beforeData.signature === afterData.signature &&
    beforeData.ownerPublicKey === afterData.ownerPublicKey &&
    JSON.stringify(beforeAllowed) === JSON.stringify(afterAllowed) &&
    JSON.stringify(beforeChat) === JSON.stringify(afterChat) &&
    JSON.stringify(beforeRevoked) === JSON.stringify(afterRevoked)
  );
}

function hasSameWorkshopSyncSecurityFields(
  beforeData: FirebaseFirestore.DocumentData,
  afterData: FirebaseFirestore.DocumentData
): boolean {
  const beforeAllowed = Array.isArray(beforeData.allowedPublicKeys) ?
    [...beforeData.allowedPublicKeys].sort() : [];
  const afterAllowed = Array.isArray(afterData.allowedPublicKeys) ?
    [...afterData.allowedPublicKeys].sort() : [];
  const beforeRevoked = Array.isArray(beforeData.revokedPublicKeys) ?
    [...beforeData.revokedPublicKeys].sort() : [];
  const afterRevoked = Array.isArray(afterData.revokedPublicKeys) ?
    [...afterData.revokedPublicKeys].sort() : [];
  return (
    beforeData.ciphertext === afterData.ciphertext &&
    (beforeData.hashOfdata || "") === (afterData.hashOfdata || "") &&
    (beforeData.chunkPrefix || "") === (afterData.chunkPrefix || "") &&
    Boolean(beforeData.chunked) === Boolean(afterData.chunked) &&
    beforeData.writerPublicKey === afterData.writerPublicKey &&
    beforeData.signature === afterData.signature &&
    beforeData.ownerPublicKey === afterData.ownerPublicKey &&
    (beforeData.channelAuthHash || "") === (afterData.channelAuthHash || "") &&
    (beforeData.recoveryKeyHash || "") === (afterData.recoveryKeyHash || "") &&
    JSON.stringify(beforeAllowed) === JSON.stringify(afterAllowed) &&
    JSON.stringify(beforeRevoked) === JSON.stringify(afterRevoked)
  );
}

/**
 * Safely performs a single rollback or delete with 4 atomic loop-prevention layers:
 * 0. Event-ID idempotency guard against Cloud Functions at-least-once retry deliveries.
 * 1. Never rolls back to a `beforeData` that is not itself cryptographically valid (deletes once instead,
 *    and deletes never fire `.onCreate` or `.onUpdate`).
 * 2. Records an unspoofable rollback token in server-only `_function_guards` so the
 *    follow-up trigger recognizes its own rollback even if an attacker hijacked ownerPublicKey.
 * 3. Trips an atomic per-doc circuit breaker if >3 rollbacks happen within 15s.
 */
async function performGuardedRollback(
  guardDocId: string,
  ref: FirebaseFirestore.DocumentReference,
  beforeData: FirebaseFirestore.DocumentData | null | undefined,
  afterData: FirebaseFirestore.DocumentData | null | undefined,
  eventId: string,
  isValidBefore: boolean
): Promise<FirebaseFirestore.WriteResult | null> {
  const guardRef = db.collection(ROLLBACK_GUARD_COLLECTION).doc(guardDocId);
  const now = Date.now();
  const hasValidBefore = Boolean(beforeData && isValidBefore);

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
        `[performGuardedRollback] CIRCUIT BREAKER TRIPPED for ${guardDocId} (${nextCount} rollbacks in ${ROLLBACK_CIRCUIT_WINDOW_MS}ms). Halting writes to prevent infinite loop.`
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

function performGuardedShareRollback(
  docId: string,
  ref: FirebaseFirestore.DocumentReference,
  beforeData: FirebaseFirestore.DocumentData | null | undefined,
  afterData: FirebaseFirestore.DocumentData | null | undefined,
  eventId: string
): Promise<FirebaseFirestore.WriteResult | null> {
  return performGuardedRollback(
    `share_${docId}`,
    ref,
    beforeData,
    afterData,
    eventId,
    Boolean(beforeData && isValidSignedShareData(docId, beforeData))
  );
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
        const revoked = Array.isArray(beforeData.revokedPublicKeys) ?
          beforeData.revokedPublicKeys : [];
        const isRevoked = revoked.includes(afterData.writerPublicKey);
        const isAllowed = !isRevoked && (
          allowed.includes(afterData.writerPublicKey) ||
          owner === afterData.writerPublicKey
        );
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
      // Clean up any superseded chunk generation (zero reads/writes for inline docs)
      await cleanupSupersededChunks(change.after.ref, beforeData, afterData);
      return null;
    });

exports.onWorkshopSyncCreate = functions.region("europe-west2").
    firestore.document("workshop_sync/{syncCode}").
    onCreate(async (snap, context) => {
      const syncCode = context.params.syncCode;
      const afterData = snap.data();
      if (!afterData) return null;

      if (
        !isValidSignedWorkshopSyncData(syncCode, afterData) ||
        (afterData.ownerPublicKey && afterData.ownerPublicKey !== afterData.writerPublicKey)
      ) {
        return performGuardedRollback(
          `ws_${syncCode}`,
          snap.ref,
          null,
          afterData,
          context.eventId,
          false
        );
      }
      return null;
    });

exports.onWorkshopSyncWrite = functions.region("europe-west2").
    firestore.document("workshop_sync/{syncCode}").
    onUpdate(async (change, context) => {
      const syncCode = context.params.syncCode;
      const beforeData = change.before.data();
      const afterData = change.after.data();
      if (!afterData) return null;

      if (beforeData && hasSameWorkshopSyncSecurityFields(beforeData, afterData)) {
        return null;
      }

      const validBefore = Boolean(beforeData && isValidSignedWorkshopSyncData(syncCode, beforeData));
      if (!isValidSignedWorkshopSyncData(syncCode, afterData)) {
        return performGuardedRollback(
          `ws_${syncCode}`,
          change.after.ref,
          beforeData,
          afterData,
          context.eventId,
          validBefore
        );
      }

      if (beforeData && beforeData.ownerPublicKey) {
        const owner = beforeData.ownerPublicKey;
        const ownerChanged = afterData.ownerPublicKey !== owner;
        const allowed = Array.isArray(beforeData.allowedPublicKeys) ?
          beforeData.allowedPublicKeys : [];
        const revoked = Array.isArray(beforeData.revokedPublicKeys) ?
          beforeData.revokedPublicKeys : [];
        const isRevoked = revoked.includes(afterData.writerPublicKey);
        const isAllowed = !isRevoked && (
          allowed.includes(afterData.writerPublicKey) ||
          owner === afterData.writerPublicKey
        );
        if (ownerChanged || !isAllowed) {
          return performGuardedRollback(
            `ws_${syncCode}`,
            change.after.ref,
            beforeData,
            afterData,
            context.eventId,
            validBefore
          );
        }
      }

      await cleanupSupersededChunks(change.after.ref, beforeData, afterData);
      return null;
    });

exports.onRiderSyncCreate = functions.region("europe-west2").
    firestore.document("rider_sync/{syncCode}").
    onCreate(async (snap, context) => {
      const syncCode = context.params.syncCode;
      const afterData = snap.data();
      if (!afterData) return null;

      if (
        !isValidSignedRiderSyncData(syncCode, afterData) ||
        (afterData.ownerPublicKey && afterData.ownerPublicKey !== afterData.writerPublicKey)
      ) {
        return performGuardedRollback(
          `rs_${syncCode}`,
          snap.ref,
          null,
          afterData,
          context.eventId,
          false
        );
      }
      return null;
    });

exports.onRiderSyncWrite = functions.region("europe-west2").
    firestore.document("rider_sync/{syncCode}").
    onUpdate(async (change, context) => {
      const syncCode = context.params.syncCode;
      const beforeData = change.before.data();
      const afterData = change.after.data();
      if (!afterData) return null;

      if (beforeData && hasSameWorkshopSyncSecurityFields(beforeData, afterData)) {
        return null;
      }

      const validBefore = Boolean(beforeData && isValidSignedRiderSyncData(syncCode, beforeData));
      if (!isValidSignedRiderSyncData(syncCode, afterData)) {
        return performGuardedRollback(
          `rs_${syncCode}`,
          change.after.ref,
          beforeData,
          afterData,
          context.eventId,
          validBefore
        );
      }

      if (beforeData && beforeData.ownerPublicKey) {
        const owner = beforeData.ownerPublicKey;
        const ownerChanged = afterData.ownerPublicKey !== owner;
        const allowed = Array.isArray(beforeData.allowedPublicKeys) ?
          beforeData.allowedPublicKeys : [];
        const revoked = Array.isArray(beforeData.revokedPublicKeys) ?
          beforeData.revokedPublicKeys : [];
        const isRevoked = revoked.includes(afterData.writerPublicKey);
        const isAllowed = !isRevoked && (
          allowed.includes(afterData.writerPublicKey) ||
          owner === afterData.writerPublicKey
        );
        if (ownerChanged || !isAllowed) {
          return performGuardedRollback(
            `rs_${syncCode}`,
            change.after.ref,
            beforeData,
            afterData,
            context.eventId,
            validBefore
          );
        }
      }

      await cleanupSupersededChunks(change.after.ref, beforeData, afterData);
      return null;
    });

exports.onPublicShopWrite = functions.region("europe-west2").
    firestore.document("shop_public/{shopId}").
    onUpdate(async (change) => {
      const beforeData = change.before.data();
      const afterData = change.after.data();
      if (!beforeData || !afterData) return null;
      await cleanupSupersededChunks(change.after.ref, beforeData, afterData);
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
  send(_event: JobMessageNotificationEvent): Promise<void>;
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
      const chatKeys = Array.isArray(shareData.chatPublicKeys) ?
        shareData.chatPublicKeys : [];
      const revoked = Array.isArray(shareData.revokedPublicKeys) ?
        shareData.revokedPublicKeys : [];
      const owner = shareData.ownerPublicKey || shareData.writerPublicKey;
      if (
        revoked.includes(writerPublicKey) ||
        (
          !allowed.includes(writerPublicKey) &&
          !chatKeys.includes(writerPublicKey) &&
          owner !== writerPublicKey
        )
      ) {
        return snap.ref.delete();
      }

      // Record back-and-forth verified chat participation for shop verification (3+ distinct customers)
      try {
        await recordBackAndForthChatForShopVerification(docId, writerPublicKey);
      } catch (err) {
        console.warn(`[onHabitChatMessageWrite] Shop verification tracking note for ${docId}:`, err);
      }

      // Notify participants in the shared job whose public key differs from writerPublicKey
      const allParticipants = Array.from(
        new Set([...allowed, ...chatKeys, ...(owner ? [owner] : [])])
      );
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
        const revoked: string[] = Array.isArray(existing.revokedPublicKeys) ?
          existing.revokedPublicKeys : [];
        const existingOwner = existing.ownerPublicKey || existing.writerPublicKey;

        if (revoked.includes(writerPublicKey)) {
          throw new functions.https.HttpsError(
            "permission-denied",
            "This device key has been revoked from this shared job."
          );
        }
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
      const revoked: string[] = Array.isArray(shareData.revokedPublicKeys) ?
        shareData.revokedPublicKeys : [];
      if (revoked.includes(recipientPublicKey)) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "This device key has been revoked from this shared job."
        );
      }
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
      const revoked: string[] = Array.isArray(shareData.revokedPublicKeys) ?
        shareData.revokedPublicKeys : [];
      if (revoked.includes(writerPublicKey)) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "This device key has been revoked from this shared job chat."
        );
      }
      const allowed: string[] = Array.isArray(shareData.allowedPublicKeys) ?
        shareData.allowedPublicKeys : [];
      const chatKeys: string[] = Array.isArray(shareData.chatPublicKeys) ?
        shareData.chatPublicKeys : [];
      const owner = shareData.ownerPublicKey || shareData.writerPublicKey;
      if (
        !allowed.includes(writerPublicKey) &&
        !chatKeys.includes(writerPublicKey) &&
        owner !== writerPublicKey
      ) {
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
        const chunksSnap = await shopRef.collection("chunks").get();
        if (!chunksSnap.empty) {
          await deleteDocsInBatches(chunksSnap.docs);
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
        deletedPagesCount = await deleteDocsInBatches(legacyPagesSnap.docs);
      }

      return {
        success: true,
        deleted: deletedPublicDoc || deletedPagesCount > 0,
        shopId: cleanShopId,
        deletedPagesCount,
      };
    });

/**
 * Cryptographically register a participant on a shared job (`/shared_jobs/{docId}`).
 * - mode === "chat": verifies SHA-256 proof of the share link password against `chatAuthHash`
 *   and adds `participantPublicKey` ONLY to `chatPublicKeys` (can send verified encrypted chat,
 *   CANNOT modify the shared job document).
 * - mode === "editor": verifies SHA-256 proof of the separate `editorSecret` against
 *   `editorAuthHash` and adds `participantPublicKey` to both `allowedPublicKeys` and `chatPublicKeys`.
 */
exports.registerSharedJobParticipant = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {docId, mode, authProof, participantPublicKey, signature} = data || {};
      const cleanDocId = String(docId || "").trim();
      const cleanMode = mode === "editor" ? "editor" : mode === "chat" ? "chat" : "";
      const cleanProof = String(authProof || "").trim().toLowerCase();
      const cleanPk = String(participantPublicKey || "").trim();
      const cleanSig = String(signature || "").trim();

      if (!cleanDocId || !cleanMode || !cleanProof || !cleanPk || !cleanSig) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing required fields (docId, mode, authProof, participantPublicKey, signature)."
        );
      }

      const payloadString = `${cleanDocId}:register_${cleanMode}:${cleanProof}`;
      if (!verifySignature(cleanPk, cleanSig, payloadString)) {
        throw new functions.https.HttpsError(
          "unauthenticated",
          "Invalid ECDSA signature for shared job participant registration."
        );
      }

      const shareRef = db.collection("shared_jobs").doc(cleanDocId);
      const shareSnap = await shareRef.get();
      if (!shareSnap.exists) {
        throw new functions.https.HttpsError("not-found", "Shared job document does not exist.");
      }

      const shareData = shareSnap.data() || {};
      const revoked: string[] = Array.isArray(shareData.revokedPublicKeys) ?
        shareData.revokedPublicKeys : [];
      if (revoked.includes(cleanPk)) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "This device key has been revoked from this shared job."
        );
      }
      if (cleanMode === "editor") {
        if (!timingSafeEqualHex(cleanProof, shareData.editorAuthHash)) {
          throw new functions.https.HttpsError(
            "permission-denied",
            "Invalid editor authorization proof for this shared job."
          );
        }
        await shareRef.update({
          allowedPublicKeys: FieldValue.arrayUnion(cleanPk),
          chatPublicKeys: FieldValue.arrayUnion(cleanPk),
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        if (!timingSafeEqualHex(cleanProof, shareData.chatAuthHash)) {
          throw new functions.https.HttpsError(
            "permission-denied",
            "Invalid chat authorization proof for this shared job."
          );
        }
        await shareRef.update({
          chatPublicKeys: FieldValue.arrayUnion(cleanPk),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      return {success: true, docId: cleanDocId, mode: cleanMode};
    });

/**
 * Cryptographically authorize a paired device's ECDSA public key to write to a
 * `/workshop_sync/{syncCode}` channel by proving possession of the Master Passphrase
 * via a zero-knowledge SHA-256 proof (`channelAuthHash`) and an ECDSA signature.
 */
exports.authorizeWorkshopSyncDevice = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {syncCode, authProof, participantPublicKey, signature} = data || {};
      const cleanCode = String(syncCode || "").trim().toUpperCase();
      const cleanProof = String(authProof || "").trim().toLowerCase();
      const cleanPk = String(participantPublicKey || "").trim();
      const cleanSig = String(signature || "").trim();

      if (!cleanCode || !cleanProof || !cleanPk || !cleanSig) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing required fields (syncCode, authProof, participantPublicKey, signature)."
        );
      }

      const payloadString = `${cleanCode}:authorize_sync:${cleanProof}`;
      if (!verifySignature(cleanPk, cleanSig, payloadString)) {
        throw new functions.https.HttpsError(
          "unauthenticated",
          "Invalid ECDSA signature for workshop sync device authorization."
        );
      }

      const wsRef = db.collection("workshop_sync").doc(cleanCode);
      const wsSnap = await wsRef.get();
      if (!wsSnap.exists) {
        throw new functions.https.HttpsError("not-found", "Workshop sync channel does not exist.");
      }

      const wsData = wsSnap.data() || {};
      const revoked: string[] = Array.isArray(wsData.revokedPublicKeys) ?
        wsData.revokedPublicKeys : [];
      if (revoked.includes(cleanPk)) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "This device key has been revoked from this workshop sync channel."
        );
      }
      if (!timingSafeEqualHex(cleanProof, wsData.channelAuthHash)) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "Invalid Master Passphrase proof for this workshop sync channel."
        );
      }

      await wsRef.update({
        allowedPublicKeys: FieldValue.arrayUnion(cleanPk),
        updatedAt: FieldValue.serverTimestamp(),
      });

      return {success: true, syncCode: cleanCode};
    });

/**
 * Revokes a paired workshop device. The request must be signed by the channel owner
 * and include the SHA-256 hash of the owner's offline Recovery Code.
 */
exports.revokeWorkshopSyncDevice = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {
        syncCode,
        targetPublicKey,
        recoveryKeyHash,
        ownerPublicKey,
        signature,
      } = data || {};
      const cleanCode = String(syncCode || "").trim().toUpperCase();
      const cleanTarget = String(targetPublicKey || "").trim();
      const cleanRecovery = String(recoveryKeyHash || "").trim().toLowerCase();
      const cleanOwner = String(ownerPublicKey || "").trim();
      const cleanSig = String(signature || "").trim();

      if (!cleanCode || !cleanTarget || !cleanRecovery || !cleanOwner || !cleanSig) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing required revocation fields."
        );
      }

      const payloadString =
        `${cleanCode}:revoke_sync:${cleanTarget}:${cleanRecovery}`;
      if (!verifySignature(cleanOwner, cleanSig, payloadString)) {
        throw new functions.https.HttpsError(
          "unauthenticated",
          "Invalid owner signature for workshop sync revocation."
        );
      }

      const wsRef = db.collection("workshop_sync").doc(cleanCode);
      const wsSnap = await wsRef.get();
      if (!wsSnap.exists) {
        throw new functions.https.HttpsError(
          "not-found",
          "Workshop sync channel does not exist."
        );
      }

      const wsData = wsSnap.data() || {};
      const owner = String(
        wsData.ownerPublicKey || wsData.writerPublicKey || ""
      ).trim();
      if (!owner || owner !== cleanOwner) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "Only the workshop channel owner can revoke devices."
        );
      }
      if (cleanTarget === owner) {
        throw new functions.https.HttpsError(
          "failed-precondition",
          "The owner device cannot revoke itself."
        );
      }

      const storedRecoveryHash = String(
        wsData.recoveryKeyHash || ""
      ).trim().toLowerCase();
      if (!storedRecoveryHash || !timingSafeEqualHex(cleanRecovery, storedRecoveryHash)) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "Invalid Recovery Code."
        );
      }

      await wsRef.update({
        allowedPublicKeys: FieldValue.arrayRemove(cleanTarget),
        revokedPublicKeys: FieldValue.arrayUnion(cleanTarget),
        updatedAt: FieldValue.serverTimestamp(),
      });

      // Revoke shared-job chat/editor participation for the same device key on jobs
      // owned by or shared with this channel owner (never revoking another owner's own job).
      const [sharedJobSnap, chatJobSnap] = await Promise.all([
        db.collection("shared_jobs")
          .where("allowedPublicKeys", "array-contains", cleanTarget)
          .get(),
        db.collection("shared_jobs")
          .where("chatPublicKeys", "array-contains", cleanTarget)
          .get(),
      ]);
      const affectedJobs = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      const considerJob = (doc: FirebaseFirestore.QueryDocumentSnapshot) => {
        const d = doc.data() || {};
        const jobOwner = String(d.ownerPublicKey || "").trim();
        const jobAllowed: string[] = Array.isArray(d.allowedPublicKeys) ? d.allowedPublicKeys : [];
        const belongsToShop = jobOwner === owner || jobAllowed.includes(owner);
        if (belongsToShop && jobOwner !== cleanTarget) {
          affectedJobs.set(doc.id, doc);
        }
      };
      sharedJobSnap.docs.forEach(considerJob);
      chatJobSnap.docs.forEach(considerJob);

      const jobSnaps = Array.from(affectedJobs.values());
      for (let i = 0; i < jobSnaps.length; i += CHUNK_DELETE_BATCH_LIMIT) {
        const jobBatch = db.batch();
        jobSnaps.slice(i, i + CHUNK_DELETE_BATCH_LIMIT).forEach((snap) => {
          jobBatch.update(snap.ref, {
            allowedPublicKeys: FieldValue.arrayRemove(cleanTarget),
            chatPublicKeys: FieldValue.arrayRemove(cleanTarget),
            revokedPublicKeys: FieldValue.arrayUnion(cleanTarget),
            updatedAt: FieldValue.serverTimestamp(),
          });
        });
        await jobBatch.commit();
      }

      return {
        success: true,
        syncCode: cleanCode,
        revokedPublicKey: cleanTarget,
        revokedSharedJobsCount: jobSnaps.length,
      };
    });

/**
 * Cryptographically authorize a paired personal device's ECDSA public key to write to a
 * `/rider_sync/{syncCode}` channel by proving possession of the Rider Master Passphrase.
 */
exports.authorizeRiderSyncDevice = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {syncCode, authProof, participantPublicKey, signature} = data || {};
      const cleanCode = String(syncCode || "").trim().toUpperCase();
      const cleanProof = String(authProof || "").trim().toLowerCase();
      const cleanPk = String(participantPublicKey || "").trim();
      const cleanSig = String(signature || "").trim();

      if (!cleanCode || !cleanProof || !cleanPk || !cleanSig) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing required fields (syncCode, authProof, participantPublicKey, signature)."
        );
      }

      const payloadString = `${cleanCode}:authorize_rider_sync:${cleanProof}`;
      if (!verifySignature(cleanPk, cleanSig, payloadString)) {
        throw new functions.https.HttpsError(
          "unauthenticated",
          "Invalid ECDSA signature for rider sync device authorization."
        );
      }

      const rsRef = db.collection("rider_sync").doc(cleanCode);
      const rsSnap = await rsRef.get();
      if (!rsSnap.exists) {
        throw new functions.https.HttpsError("not-found", "Rider sync channel does not exist.");
      }

      const rsData = rsSnap.data() || {};
      const revoked: string[] = Array.isArray(rsData.revokedPublicKeys) ?
        rsData.revokedPublicKeys : [];
      if (revoked.includes(cleanPk)) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "This device key has been revoked from this rider sync channel."
        );
      }
      if (!timingSafeEqualHex(cleanProof, rsData.channelAuthHash)) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "Invalid Master Passphrase proof for this rider sync channel."
        );
      }

      await rsRef.update({
        allowedPublicKeys: FieldValue.arrayUnion(cleanPk),
        updatedAt: FieldValue.serverTimestamp(),
      });

      return {success: true, syncCode: cleanCode};
    });

/**
 * Revokes a paired personal device from `/rider_sync/{syncCode}` and any rider-owned shared jobs.
 */
exports.revokeRiderSyncDevice = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {
        syncCode,
        targetPublicKey,
        recoveryKeyHash,
        ownerPublicKey,
        signature,
      } = data || {};
      const cleanCode = String(syncCode || "").trim().toUpperCase();
      const cleanTarget = String(targetPublicKey || "").trim();
      const cleanRecovery = String(recoveryKeyHash || "").trim().toLowerCase();
      const cleanOwner = String(ownerPublicKey || "").trim();
      const cleanSig = String(signature || "").trim();

      if (!cleanCode || !cleanTarget || !cleanRecovery || !cleanOwner || !cleanSig) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing required revocation fields."
        );
      }

      const payloadString =
        `${cleanCode}:revoke_rider_sync:${cleanTarget}:${cleanRecovery}`;
      if (!verifySignature(cleanOwner, cleanSig, payloadString)) {
        throw new functions.https.HttpsError(
          "unauthenticated",
          "Invalid owner signature for rider sync revocation."
        );
      }

      const rsRef = db.collection("rider_sync").doc(cleanCode);
      const rsSnap = await rsRef.get();
      if (!rsSnap.exists) {
        throw new functions.https.HttpsError(
          "not-found",
          "Rider sync channel does not exist."
        );
      }

      const rsData = rsSnap.data() || {};
      const owner = String(
        rsData.ownerPublicKey || rsData.writerPublicKey || ""
      ).trim();
      if (!owner || owner !== cleanOwner) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "Only the rider channel owner can revoke devices."
        );
      }
      if (cleanTarget === owner) {
        throw new functions.https.HttpsError(
          "failed-precondition",
          "The owner device cannot revoke itself."
        );
      }

      const storedRecoveryHash = String(
        rsData.recoveryKeyHash || ""
      ).trim().toLowerCase();
      if (!storedRecoveryHash || !timingSafeEqualHex(cleanRecovery, storedRecoveryHash)) {
        throw new functions.https.HttpsError(
          "permission-denied",
          "Invalid Recovery Code."
        );
      }

      await rsRef.update({
        allowedPublicKeys: FieldValue.arrayRemove(cleanTarget),
        revokedPublicKeys: FieldValue.arrayUnion(cleanTarget),
        updatedAt: FieldValue.serverTimestamp(),
      });

      const [sharedJobSnap, chatJobSnap] = await Promise.all([
        db.collection("shared_jobs")
          .where("allowedPublicKeys", "array-contains", cleanTarget)
          .get(),
        db.collection("shared_jobs")
          .where("chatPublicKeys", "array-contains", cleanTarget)
          .get(),
      ]);
      const affectedJobs = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      const considerJob = (doc: FirebaseFirestore.QueryDocumentSnapshot) => {
        const d = doc.data() || {};
        const jobOwner = String(d.ownerPublicKey || "").trim();
        if (jobOwner === owner && jobOwner !== cleanTarget) {
          affectedJobs.set(doc.id, doc);
        }
      };
      sharedJobSnap.docs.forEach(considerJob);
      chatJobSnap.docs.forEach(considerJob);

      const jobSnaps = Array.from(affectedJobs.values());
      for (let i = 0; i < jobSnaps.length; i += CHUNK_DELETE_BATCH_LIMIT) {
        const jobBatch = db.batch();
        jobSnaps.slice(i, i + CHUNK_DELETE_BATCH_LIMIT).forEach((snap) => {
          jobBatch.update(snap.ref, {
            allowedPublicKeys: FieldValue.arrayRemove(cleanTarget),
            chatPublicKeys: FieldValue.arrayRemove(cleanTarget),
            revokedPublicKeys: FieldValue.arrayUnion(cleanTarget),
            updatedAt: FieldValue.serverTimestamp(),
          });
        });
        await jobBatch.commit();
      }

      return {
        success: true,
        syncCode: cleanCode,
        revokedPublicKey: cleanTarget,
        revokedSharedJobsCount: jobSnaps.length,
      };
    });

/**
 * Zero-knowledge encrypted customer-to-shop booking inbox verification.
 * Verifies the customer's ECDSA P-256 signature on sealed booking requests and deletes
 * forged or unsigned spam documents immediately.
 */
exports.onShopBookingRequestCreate = functions.region("europe-west2").
    firestore.document("shop_bookings/{shopId}/requests/{requestId}").
    onCreate(async (snap, context) => {
      const data = snap.data();
      const shopId = String(context.params.shopId || "").trim();
      const requestId = String(context.params.requestId || "").trim();
      if (!data) return null;

      const ciphertext = typeof data.ciphertext === "string" ? data.ciphertext : "";
      const writerPk = typeof data.writerPublicKey === "string" ? data.writerPublicKey.trim() : "";
      const signature = typeof data.signature === "string" ? data.signature.trim() : "";
      const payloadString = `shop_booking:${shopId}:${requestId}:${ciphertext}`;

      const isValid =
        data.shopId === shopId &&
        data.requestId === requestId &&
        ciphertext.startsWith("ENC:") &&
        ciphertext.length <= 32768 &&
        writerPk.length > 0 &&
        signature.length > 0 &&
        verifySignature(writerPk, signature, payloadString);

      if (!isValid) {
        console.warn(
          `[Security] Invalid or forged booking request at shop_bookings/${shopId}/requests/${requestId}. Deleting.`
        );
        await snap.ref.delete();
        return null;
      }

      // Server-side Instant Booking policy verification: verify the shop's current
      // ECDSA-signed public policy and stamp the request so stale client caches
      // cannot confirm a booking after the shop turned Instant Booking off.
      try {
        const verifiedShop = await loadVerifiedPublicShopById(db, shopId);
        if (verifiedShop && verifiedShop.instantBookingEnabled) {
          await snap.ref.update({
            instantBookingConfirmed: true,
            instantBookingConfirmedAt: FieldValue.serverTimestamp(),
            instantBookingPolicyUpdatedAt: verifiedShop.instantBookingUpdatedAt || 0,
            instantBookingSince: verifiedShop.instantBookingSince || "",
          });
        } else {
          // If shop document not found or instantBooking not enabled, record
          // instantBookingConfirmed: false with a timestamp so listeners resolve cleanly.
          await snap.ref.update({
            instantBookingConfirmed: false,
            instantBookingCheckedAt: FieldValue.serverTimestamp(),
          });
        }
      } catch (err) {
        console.warn(
          `[InstantBooking] Could not verify public policy for shop ${shopId}:`,
          err
        );
        // Even if policy verification fails, fail closed (instantBookingConfirmed: false)
        // with checkedAt so client watchers finish cleanly without false auto-acceptance.
        try {
          await snap.ref.update({
            instantBookingConfirmed: false,
            instantBookingCheckedAt: FieldValue.serverTimestamp(),
          });
        } catch {
          // ignore secondary update failure
        }
      }
      return null;
    });

exports.onShopBookingRequestUpdate = functions.region("europe-west2").
    firestore.document("shop_bookings/{shopId}/requests/{requestId}").
    onUpdate(async (change, context) => {
      const beforeData = change.before.data();
      const afterData = change.after.data();
      const shopId = String(context.params.shopId || "").trim();
      const requestId = String(context.params.requestId || "").trim();
      if (!beforeData || !afterData) return null;

      // Ignore the server's own Instant Booking policy stamp update (status, sealed
      // payload, signature, and any client ack fields are unchanged).
      const isServerStampOnly =
        afterData.status === beforeData.status &&
        afterData.ciphertext === beforeData.ciphertext &&
        afterData.writerPublicKey === beforeData.writerPublicKey &&
        afterData.signature === beforeData.signature &&
        (afterData.ackPublicKey || "") === (beforeData.ackPublicKey || "") &&
        (afterData.ackSignature || "") === (beforeData.ackSignature || "") &&
        typeof afterData.instantBookingConfirmed === "boolean" &&
        beforeData.instantBookingConfirmed === undefined;
      if (isServerStampOnly) {
        return null;
      }

      const ackStatus = typeof afterData.status === "string" ? afterData.status.trim() : "";
      const ackPk = typeof afterData.ackPublicKey === "string" ? afterData.ackPublicKey.trim() : "";
      const ackSig = typeof afterData.ackSignature === "string" ? afterData.ackSignature.trim() : "";
      const allowedStatuses = ["imported", "accepted", "rejected", "cancelled", "dismissed"];
      const ackPayload = `shop_booking_ack:${shopId}:${requestId}:${ackStatus}`;

      const validAck =
        allowedStatuses.includes(ackStatus) &&
        ackPk.length > 0 &&
        ackSig.length > 0 &&
        afterData.ciphertext === beforeData.ciphertext &&
        afterData.writerPublicKey === beforeData.writerPublicKey &&
        afterData.signature === beforeData.signature &&
        verifySignature(ackPk, ackSig, ackPayload);

      if (!validAck) {
        console.warn(
          `[Security] Invalid booking inbox acknowledgement on shop_bookings/${shopId}/requests/${requestId}. Rolling back.`
        );
        const beforeCipher = typeof beforeData.ciphertext === "string" ? beforeData.ciphertext : "";
        const beforeWriterPk =
          typeof beforeData.writerPublicKey === "string" ? beforeData.writerPublicKey.trim() : "";
        const beforeSig =
          typeof beforeData.signature === "string" ? beforeData.signature.trim() : "";
        const isValidBefore =
          beforeCipher.startsWith("ENC:") &&
          verifySignature(
            beforeWriterPk,
            beforeSig,
            `shop_booking:${shopId}:${requestId}:${beforeCipher}`
          );
        await performGuardedRollback(
          `shop_booking_${shopId}_${requestId}`,
          change.after.ref,
          beforeData,
          afterData,
          context.eventId || "",
          isValidBefore
        );
      }
      return null;
    });

/**
 * Records a participant's ECDSA-signed request to delete a shared conversation.
 * Deletes `/job_chats/{docId}/messages/*` (and `/shared_jobs/{docId}` + chunks/backups
 * if the owner signed `deleteShareDoc: true` for a standalone direct chat) once every
 * non-revoked active participant has submitted a valid ECDSA deletion signature.
 */
exports.deleteSharedConversation = functions.region("europe-west2").
    https.onCall(async (data) => {
      const {
        docId,
        deleteShareDoc = false,
        participantPublicKey,
        timestamp,
        signature,
      } = data || {};
      const cleanDocId = String(docId || "").trim();
      const cleanPk = String(participantPublicKey || "").trim();
      const cleanDeleteShare = Boolean(deleteShareDoc);
      const ts = Number(timestamp);
      const cleanSig = String(signature || "").trim();

      if (!cleanDocId || !cleanPk || !Number.isFinite(ts) || !cleanSig) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Missing required fields (docId, participantPublicKey, timestamp, signature)."
        );
      }

      const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
      if (Math.abs(Date.now() - ts) > MAX_CLOCK_SKEW_MS) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "Delete conversation request timestamp is expired or invalid."
        );
      }

      const payloadString = `delete_shared_chat:${cleanDocId}:${cleanDeleteShare ? "1" : "0"}:${ts}`;
      if (!verifySignature(cleanPk, cleanSig, payloadString)) {
        throw new functions.https.HttpsError(
          "unauthenticated",
          "Invalid ECDSA signature for conversation deletion."
        );
      }

      const shareRef = db.collection("shared_jobs").doc(cleanDocId);
      const chatRootRef = db.collection("job_chats").doc(cleanDocId);
      const chatMsgsCol = chatRootRef.collection("messages");

      const txResult = await db.runTransaction(async (tx) => {
        const shareSnap = await tx.get(shareRef);
        if (!shareSnap.exists) {
          return { missingShareDoc: true };
        }

        const shareData = shareSnap.data() || {};
        const ownerPk = String(shareData.ownerPublicKey || shareData.writerPublicKey || "").trim();
        const allowed: string[] = Array.isArray(shareData.allowedPublicKeys) ?
          shareData.allowedPublicKeys : [];
        const chatKeys: string[] = Array.isArray(shareData.chatPublicKeys) ?
          shareData.chatPublicKeys : [];
        const revoked: string[] = Array.isArray(shareData.revokedPublicKeys) ?
          shareData.revokedPublicKeys : [];

        if (revoked.includes(cleanPk)) {
          throw new functions.https.HttpsError(
            "permission-denied",
            "This device key has been revoked from this shared conversation."
          );
        }

        const msgsSnap = await tx.get(chatMsgsCol);
        const msgWriters = Array.from(
          new Set(
            msgsSnap.docs
              .map((d) => String(d.data()?.writerPublicKey || "").trim())
              .filter(Boolean)
          )
        );

        const knownKeys = new Set<string>(
          [ownerPk, ...allowed, ...chatKeys, ...msgWriters].filter(Boolean)
        );
        if (!knownKeys.has(cleanPk)) {
          throw new functions.https.HttpsError(
            "permission-denied",
            "Only participants of this conversation can sign its deletion."
          );
        }

        const deletionsCol = shareRef.collection("chat_deletions");
        const existingDeletionsSnap = await tx.get(deletionsCol);
        const deletionRef = deletionsCol.doc(hashPublicKeyHex(cleanPk));
        const deletionRecord = {
          participantPublicKey: cleanPk,
          deleteShareDoc: cleanDeleteShare,
          ownerApprovedShareDelete: cleanPk === ownerPk && cleanDeleteShare,
          timestamp: ts,
          signature: cleanSig,
          recordedAt: Date.now(),
        };
        tx.set(deletionRef, deletionRecord);

        // Combine prior stored valid deletions + the new signature just verified
        const validDeletionMap = new Map<string, {
          participantPublicKey: string;
          deleteShareDoc: boolean;
          ownerApprovedShareDelete: boolean;
          timestamp: number;
          signature: string;
        }>();
        existingDeletionsSnap.docs.forEach((d) => {
          const rec = d.data() || {};
          const recPk = String(rec.participantPublicKey || "").trim();
          const recTs = Number(rec.timestamp);
          const recSig = String(rec.signature || "").trim();
          const recDelShare = Boolean(rec.deleteShareDoc);
          const recPayload = `delete_shared_chat:${cleanDocId}:${recDelShare ? "1" : "0"}:${recTs}`;
          if (
            recPk &&
            recSig &&
            Number.isFinite(recTs) &&
            verifySignature(recPk, recSig, recPayload)
          ) {
            validDeletionMap.set(recPk, {
              participantPublicKey: recPk,
              deleteShareDoc: recDelShare,
              ownerApprovedShareDelete: recPk === ownerPk && recDelShare,
              timestamp: recTs,
              signature: recSig,
            });
          }
        });
        validDeletionMap.set(cleanPk, deletionRecord);

        const revokedSet = new Set(revoked);
        const requiredKeys = new Set<string>();
        [ownerPk, ...chatKeys, ...msgWriters].forEach((pk) => {
          if (pk && !revokedSet.has(pk)) requiredKeys.add(pk);
        });
        requiredKeys.add(cleanPk);

        const missingKeys = Array.from(requiredKeys).filter((pk) => !validDeletionMap.has(pk));
        const allSigned = missingKeys.length === 0;
        const ownerApprovedShareDelete = Boolean(
          ownerPk && validDeletionMap.get(ownerPk)?.ownerApprovedShareDelete === true
        );

        return {
          missingShareDoc: false,
          allSigned,
          signedCount: validDeletionMap.size,
          requiredCount: requiredKeys.size,
          remainingCount: missingKeys.length,
          deleteShareDoc: ownerApprovedShareDelete,
        };
      });

      if (txResult.missingShareDoc) {
        return {
          success: true,
          docId: cleanDocId,
          recorded: false,
          serverDeleted: true,
          remainingCount: 0,
        };
      }

      if (!txResult.allSigned) {
        return {
          success: true,
          docId: cleanDocId,
          recorded: true,
          serverDeleted: false,
          signedCount: txResult.signedCount,
          requiredCount: txResult.requiredCount,
          remainingCount: txResult.remainingCount,
        };
      }

      const [msgsSnap, deletionsSnap] = await Promise.all([
        chatMsgsCol.get(),
        shareRef.collection("chat_deletions").get(),
      ]);
      const deletedMessagesCount = await deleteDocsInBatches(msgsSnap.docs);
      await chatRootRef.delete().catch(() => null);
      await deleteDocsInBatches(deletionsSnap.docs);

      let deletedShareDocument = false;
      if (txResult.deleteShareDoc) {
        const [chunksSnap, backupsSnap] = await Promise.all([
          shareRef.collection("chunks").get(),
          shareRef.collection("backups").get(),
        ]);
        await deleteDocsInBatches(chunksSnap.docs);
        await deleteDocsInBatches(backupsSnap.docs);
        await shareRef.delete();
        deletedShareDocument = true;
      }

      return {
        success: true,
        docId: cleanDocId,
        recorded: true,
        serverDeleted: true,
        deletedMessagesCount,
        deletedShareDocument,
        signedCount: txResult.signedCount,
        requiredCount: txResult.requiredCount,
        remainingCount: 0,
      };
    });

/**
 * Level 1 Public Storefront MCP Server (Streamable HTTP JSON-RPC 2.0).
 * Read-only, ECDSA-verified access to public bike shops, opening hours,
 * Customer Menus, and storefront pages (strictly zero private data).
 */
exports.mcpPublic = createMcpPublicHandler(db);
