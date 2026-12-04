import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Request, Response } from "express";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getMessaging, type MulticastMessage } from "firebase-admin/messaging";
import {
  FIRESTORE_REST_BASE,
  FIREBASE_WEB_API_KEY,
  getFirebaseAdmin,
  getSafeDataDir,
  hasAdminServiceAccountCredentials
} from "./firebaseAdmin.js";
import {
  AuthenticatedAdminRequest,
  isAuthorizedAdminEmail,
  verifyFirebaseBearerToken
} from "./adminAuth.js";
import {
  DEFAULT_USER_APP_PRODUCT_ROUTE,
  DEFAULT_USER_APP_URL,
  buildProductDetailUrl,
  isValidFcmTokenFormat,
  normalizeAndValidateClickUrl,
  validatePushMediaUrl
} from "../shared/pushValidation.js";

export { normalizeAndValidateClickUrl, validatePushMediaUrl };

// Backwards-compatible export alias
export function validatePushClickUrl(raw: unknown) {
  return normalizeAndValidateClickUrl(raw);
}

export interface CustomerPushSummary {
  uid: string;
  name: string;
  mobile: string;
  email: string;
  village: string;
  createdAt?: string;
  lastLoginAt?: string;
  tokenCount: number;
  hasToken: boolean;
}

export interface PushProductSummary {
  id: string;
  slug?: string;
  name: string;
  category: string;
  price: number;
  offerPrice?: number;
  offerEnabled?: boolean;
  unit?: string;
  imageUrl?: string;
  isAvailable: boolean;
}

export interface PushCampaignRecord {
  id: string;
  title: string;
  message: string;
  imageUrl?: string;
  clickUrl?: string;
  productId?: string;
  productSlug?: string;
  productName?: string;
  targetType: "all" | "selected";
  targetCustomerIds: string[];
  targetCustomerCount: number;
  totalTokensTargeted: number;
  successCount: number;
  failureCount: number;
  invalidTokensRemoved: number;
  status: "sent" | "partial" | "failed";
  failureReasons: Record<string, number>;
  failureDetails?: string[];
  sentBy: string;
  sentAt: string;
}

interface TokenSourceRef {
  docPath: string;
  collectionName: string;
  docId: string;
  fieldName: string;
  isArray: boolean;
  isMapEntry?: boolean;
  isSubcollection?: boolean;
  uid: string;
  token: string;
}

const SINGLE_TOKEN_FIELDS = [
  "fcmToken",
  "fcm_token",
  "token",
  "pushToken",
  "deviceToken",
  "messagingToken",
  "webFcmToken",
  "androidFcmToken",
  "iosFcmToken",
  "notificationToken",
  "messaging_token",
  "customerFcmToken"
];

const ARRAY_TOKEN_FIELDS = [
  "fcmTokens",
  "fcm_tokens",
  "tokens",
  "pushTokens",
  "deviceTokens",
  "devices",
  "notificationTokens"
];

const MAP_TOKEN_FIELDS = ["deviceTokens", "fcmTokens", "tokens", "fcm", "pushTokens"];

const PRIMARY_USER_COLLECTIONS = ["users", "customers"] as const;

const SECONDARY_TOKEN_COLLECTIONS = [
  "customer_tokens",
  "fcm_tokens",
  "user_tokens",
  "push_tokens",
  "device_tokens",
  "devices",
  "notification_tokens"
] as const;

const SUBCOLLECTION_TOKEN_GROUPS = [
  "tokens",
  "fcmTokens",
  "fcm_tokens",
  "devices",
  "push_tokens"
] as const;

const PROFILE_PROTECTED_COLLECTIONS = new Set(["users", "customers", "orders"]);

const DEFINITE_INVALID_FCM_CODES = new Set([
  "messaging/invalid-registration-token",
  "messaging/registration-token-not-registered",
  "messaging/mismatched-credential"
]);

function isInvalidTokenFcmError(code: string, message?: string): boolean {
  if (DEFINITE_INVALID_FCM_CODES.has(code)) return true;
  if (code === "messaging/invalid-argument") {
    const msg = String(message || "").toLowerCase();
    return msg.includes("registration token") || msg.includes("valid fcm registration token");
  }
  return false;
}

function getPushHistoryFilePath(): string {
  return path.join(getSafeDataDir(), "push_history.json");
}

function readLocalPushHistory(): PushCampaignRecord[] {
  try {
    const filePath = getPushHistoryFilePath();
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalPushHistory(records: PushCampaignRecord[]): void {
  try {
    const trimmed = records.slice(0, 150);
    fs.writeFileSync(getPushHistoryFilePath(), JSON.stringify(trimmed, null, 2), "utf8");
  } catch (err) {
    console.warn("[PushController] Could not write local push history:", err);
  }
}

function parseFirestoreRestFields(fields: Record<string, any> = {}): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, val] of Object.entries(fields)) {
    if (!val || typeof val !== "object") continue;
    if (val.stringValue !== undefined) result[key] = val.stringValue;
    else if (val.integerValue !== undefined) result[key] = Number(val.integerValue);
    else if (val.doubleValue !== undefined) result[key] = Number(val.doubleValue);
    else if (val.booleanValue !== undefined) result[key] = val.booleanValue;
    else if (val.timestampValue !== undefined) result[key] = val.timestampValue;
    else if (val.nullValue !== undefined) result[key] = null;
    else if (val.mapValue !== undefined) result[key] = parseFirestoreRestFields(val.mapValue.fields);
    else if (val.arrayValue !== undefined) {
      result[key] = (val.arrayValue.values || []).map((item: any) => {
        if (item.stringValue !== undefined) return item.stringValue;
        if (item.mapValue !== undefined) return parseFirestoreRestFields(item.mapValue.fields);
        return item;
      });
    }
  }
  return result;
}

interface FetchedDocItem {
  docPath: string;
  id: string;
  parentDocId?: string;
  data: Record<string, any>;
}

async function fetchCollectionDocsAdmin(
  db: FirebaseFirestore.Firestore,
  collectionName: string,
  maxDocs = 5000
): Promise<FetchedDocItem[]> {
  const results: FetchedDocItem[] = [];
  let lastDoc: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  const pageSize = 1000;

  while (results.length < maxDocs) {
    let q = db.collection(collectionName).limit(pageSize);
    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await q.get();
    if (snap.empty) break;

    for (const d of snap.docs) {
      results.push({
        docPath: d.ref.path,
        id: d.id,
        data: d.data() || {}
      });
    }

    if (snap.docs.length < pageSize) break;
    lastDoc = snap.docs[snap.docs.length - 1];
  }

  return results;
}

async function fetchCollectionGroupDocsAdmin(
  db: FirebaseFirestore.Firestore,
  groupName: string,
  maxDocs = 3000
): Promise<FetchedDocItem[]> {
  const snap = await db.collectionGroup(groupName).limit(maxDocs).get();
  return snap.docs.map((d) => ({
    docPath: d.ref.path,
    id: d.id,
    parentDocId: d.ref.parent?.parent?.id || undefined,
    data: d.data() || {}
  }));
}

async function fetchCollectionDocsRest(
  collectionName: string,
  authHeader?: string
): Promise<{ docs: FetchedDocItem[]; status: number; error?: string }> {
  try {
    const docs: FetchedDocItem[] = [];
    let pageToken = "";

    for (let page = 0; page < 5; page++) {
      const qs = new URLSearchParams({
        pageSize: "500",
        key: FIREBASE_WEB_API_KEY
      });
      if (pageToken) qs.set("pageToken", pageToken);

      const url = `${FIRESTORE_REST_BASE}/${encodeURIComponent(collectionName)}?${qs.toString()}`;
      const headers: Record<string, string> = {};
      if (authHeader) headers["Authorization"] = authHeader;

      const res = await fetch(url, { headers });
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        return {
          docs,
          status: res.status,
          error: `Firestore REST ${collectionName} returned HTTP ${res.status}${txt ? `: ${txt.slice(0, 160)}` : ""}`
        };
      }

      const json = await res.json();
      const rawDocs = Array.isArray(json.documents) ? json.documents : [];
      for (const d of rawDocs) {
        const fullName = String(d.name || "");
        const idx = fullName.indexOf("/documents/");
        const docPath = idx >= 0 ? fullName.slice(idx + "/documents/".length) : `${collectionName}/${fullName.split("/").pop() || ""}`;
        const parts = docPath.split("/");
        const id = parts[parts.length - 1] || "";
        docs.push({
          docPath,
          id,
          data: parseFirestoreRestFields(d.fields || {})
        });
      }

      if (!json.nextPageToken) break;
      pageToken = String(json.nextPageToken);
    }

    return { docs, status: 200 };
  } catch (err: any) {
    return {
      docs: [],
      status: 500,
      error: err?.message || `Failed to query ${collectionName}`
    };
  }
}

export function extractTokensFromDoc(
  docPath: string,
  collectionName: string,
  docId: string,
  data: Record<string, any>,
  fallbackUid: string,
  isSubcollection = false
): TokenSourceRef[] {
  const refs: TokenSourceRef[] = [];
  const seenTokensInDoc = new Set<string>();
  const uid = String(data.uid || data.userId || fallbackUid || docId).trim();

  const pushRef = (
    tokenRaw: unknown,
    fieldName: string,
    isArray: boolean,
    isMapEntry = false
  ) => {
    if (!isValidFcmTokenFormat(tokenRaw)) return;
    const tok = tokenRaw.trim();
    if (seenTokensInDoc.has(tok)) return;
    seenTokensInDoc.add(tok);
    refs.push({
      docPath,
      collectionName,
      docId,
      fieldName,
      isArray,
      isMapEntry,
      isSubcollection,
      uid,
      token: tok
    });
  };

  for (const field of SINGLE_TOKEN_FIELDS) {
    pushRef(data[field], field, false, false);
  }

  for (const field of ARRAY_TOKEN_FIELDS) {
    const arr = data[field];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === "string") {
          pushRef(item, field, true, false);
        } else if (item && typeof item === "object") {
          if (item.enabled === false || item.loggedIn === false) continue;
          const candidate =
            item.token || item.fcmToken || item.fcm_token || item.pushToken || item.value;
          pushRef(candidate, field, true, false);
        }
      }
    }
  }

  for (const field of MAP_TOKEN_FIELDS) {
    const mapVal = data[field];
    if (mapVal && typeof mapVal === "object" && !Array.isArray(mapVal)) {
      for (const [subKey, subVal] of Object.entries(mapVal)) {
        if (typeof subVal === "string") {
          pushRef(subVal, `${field}.${subKey}`, false, true);
        } else if (subVal && typeof subVal === "object") {
          const obj = subVal as Record<string, any>;
          if (obj.enabled === false || obj.loggedIn === false) continue;
          const candidate = obj.token || obj.fcmToken || obj.fcm_token || obj.value;
          if (isValidFcmTokenFormat(candidate)) {
            pushRef(candidate, `${field}.${subKey}`, false, true);
          }
        }
      }
    }
  }

  return refs;
}

function isAdminRecord(email: string, data?: Record<string, any>): boolean {
  if (data?.role === "admin" || data?.isAdmin === true) return true;
  if (email && isAuthorizedAdminEmail(email)) return true;
  return false;
}

function isPlaceholderName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return !n || n === "registered customer" || n === "customer" || n === "guest customer";
}

function formatCustomerAddressValue(addr: any): string {
  if (!addr) return "";
  if (typeof addr === "string") return addr.trim();
  if (typeof addr === "object") {
    return [addr.village, addr.area, addr.street, addr.addressLine1, addr.city]
      .filter((v) => typeof v === "string" && v.trim())
      .join(", ");
  }
  return "";
}

export interface CustomerDirectoryResult {
  customers: CustomerPushSummary[];
  tokensByUid: Map<string, Set<string>>;
  allTokenRefs: TokenSourceRef[];
  warnings: string[];
}

export async function loadCustomerDirectory(authHeader?: string): Promise<CustomerDirectoryResult> {
  const customerMap = new Map<string, Omit<CustomerPushSummary, "tokenCount" | "hasToken">>();
  const tokensByUid = new Map<string, Set<string>>();
  const allTokenRefs: TokenSourceRef[] = [];
  const adminUids = new Set<string>();
  const warnings: string[] = [];

  const upsertCustomer = (
    uid: string,
    incoming: Partial<Omit<CustomerPushSummary, "uid" | "tokenCount" | "hasToken">>
  ) => {
    if (!uid || adminUids.has(uid)) return;
    const existing = customerMap.get(uid);
    const incomingName = (incoming.name || "").trim();
    const incomingMobile = (incoming.mobile || "").trim();
    const incomingEmail = (incoming.email || "").trim();
    const incomingVillage = (incoming.village || "").trim();

    if (!existing) {
      customerMap.set(uid, {
        uid,
        name: incomingName || "Registered Customer",
        mobile: incomingMobile,
        email: incomingEmail,
        village: incomingVillage,
        createdAt: incoming.createdAt,
        lastLoginAt: incoming.lastLoginAt
      });
      return;
    }

    customerMap.set(uid, {
      uid,
      name:
        !isPlaceholderName(incomingName) && isPlaceholderName(existing.name)
          ? incomingName
          : existing.name || incomingName || "Registered Customer",
      mobile: existing.mobile || incomingMobile,
      email: existing.email || incomingEmail,
      village: existing.village || incomingVillage,
      createdAt: existing.createdAt || incoming.createdAt,
      lastLoginAt: incoming.lastLoginAt || existing.lastLoginAt
    });
  };

  const attachTokenRefs = (uid: string, refs: TokenSourceRef[]) => {
    if (!uid || adminUids.has(uid) || refs.length === 0) return;
    if (!tokensByUid.has(uid)) tokensByUid.set(uid, new Set());
    const set = tokensByUid.get(uid)!;
    for (const ref of refs) {
      set.add(ref.token);
      allTokenRefs.push(ref);
    }
  };

  if (hasAdminServiceAccountCredentials()) {
    const app = getFirebaseAdmin();
    if (!app) {
      throw new Error("Firebase Admin SDK failed to initialize with configured credentials.");
    }

    const db = getFirestore(app);
    const auth = getAuth(app);

    // 1. Discover all Firebase Authentication users mapped by UID
    try {
      let nextPageToken: string | undefined;
      for (let page = 0; page < 15; page++) {
        const listResult = await auth.listUsers(1000, nextPageToken);
        for (const u of listResult.users) {
          if (u.disabled) continue;
          const email = String(u.email || "").trim().toLowerCase();
          if (u.customClaims?.admin === true || (email && isAuthorizedAdminEmail(email))) {
            adminUids.add(u.uid);
            customerMap.delete(u.uid);
            tokensByUid.delete(u.uid);
            continue;
          }
          // Skip anonymous accounts without any identity info
          if (u.providerData.length === 0 && !u.email && !u.phoneNumber) continue;

          const fallbackName =
            u.displayName ||
            (email ? email.split("@")[0] : "") ||
            u.phoneNumber ||
            "Registered Customer";

          upsertCustomer(u.uid, {
            name: fallbackName,
            mobile: u.phoneNumber || "",
            email,
            createdAt: u.metadata.creationTime,
            lastLoginAt: u.metadata.lastSignInTime
          });
        }
        if (!listResult.pageToken) break;
        nextPageToken = listResult.pageToken;
      }
    } catch (authErr: any) {
      const msg = authErr?.message || String(authErr);
      console.warn("[PushController] Firebase Auth listUsers notice:", msg);
      warnings.push(`Auth user list unavailable: ${msg}`);
    }

    // 2. Read primary user/customer collections from Firestore
    for (const colName of PRIMARY_USER_COLLECTIONS) {
      try {
        const docs = await fetchCollectionDocsAdmin(db, colName);
        for (const docItem of docs) {
          const data = docItem.data;
          const uid = String(data.uid || data.userId || docItem.id).trim();
          const email = String(data.email || "").trim().toLowerCase();

          if (isAdminRecord(email, data)) {
            adminUids.add(uid);
            customerMap.delete(uid);
            tokensByUid.delete(uid);
            continue;
          }

          upsertCustomer(uid, {
            name: String(data.name || data.displayName || data.customerName || "").trim(),
            mobile: String(data.mobile || data.phone || data.phoneNumber || "").trim(),
            email,
            village: String(
              data.village || data.area || formatCustomerAddressValue(data.address) || ""
            ).trim(),
            createdAt: data.createdAt ? String(data.createdAt) : undefined,
            lastLoginAt: data.lastLoginAt ? String(data.lastLoginAt) : undefined
          });

          const refs = extractTokensFromDoc(docItem.docPath, colName, docItem.id, data, uid, false);
          attachTokenRefs(uid, refs);
        }
      } catch (colErr: any) {
        const msg = colErr?.message || String(colErr);
        console.warn(`[PushController] Firestore ${colName} query warning:`, msg);
        warnings.push(`Could not read '${colName}': ${msg}`);
      }
    }

    // 3. Read top-level secondary FCM token collections
    for (const colName of SECONDARY_TOKEN_COLLECTIONS) {
      try {
        const docs = await fetchCollectionDocsAdmin(db, colName);
        for (const docItem of docs) {
          const data = docItem.data;
          if (data.enabled === false || data.loggedIn === false) continue;
          const uid = String(data.uid || data.userId || docItem.id).trim();
          const email = String(data.email || "").trim().toLowerCase();

          if (adminUids.has(uid) || isAdminRecord(email, data)) continue;

          upsertCustomer(uid, {
            name: String(data.name || data.customerName || data.displayName || "").trim(),
            mobile: String(data.mobile || data.phone || data.phoneNumber || "").trim(),
            email,
            village: String(data.village || data.area || "").trim()
          });

          const refs = extractTokensFromDoc(docItem.docPath, colName, docItem.id, data, uid, false);
          attachTokenRefs(uid, refs);
        }
      } catch (colErr: any) {
        console.warn(`[PushController] Secondary token collection ${colName} notice:`, colErr?.message || colErr);
      }
    }

    // 4. Read multi-device subcollections (e.g. users/{uid}/tokens/{tokenId}, users/{uid}/devices/{deviceId})
    for (const groupName of SUBCOLLECTION_TOKEN_GROUPS) {
      try {
        const groupDocs = await fetchCollectionGroupDocsAdmin(db, groupName);
        for (const docItem of groupDocs) {
          const data = docItem.data;
          if (data.enabled === false || data.loggedIn === false) continue;
          const uid = String(data.uid || data.userId || docItem.parentDocId || "").trim();
          if (!uid || adminUids.has(uid)) continue;
          const email = String(data.email || "").trim().toLowerCase();
          if (isAdminRecord(email, data)) continue;

          upsertCustomer(uid, {
            name: String(data.name || data.customerName || "").trim(),
            mobile: String(data.mobile || data.phone || "").trim(),
            email,
            village: String(data.village || "").trim()
          });

          const refs = extractTokensFromDoc(
            docItem.docPath,
            groupName,
            docItem.id,
            data,
            uid,
            true
          );
          attachTokenRefs(uid, refs);
        }
      } catch {
        // Optional subcollection group may not exist or require index; skip safely
      }
    }

    // 5. Enrich customer profiles (and any order-embedded tokens) from orders mapped by userId/uid
    try {
      const orderDocs = await fetchCollectionDocsAdmin(db, "orders", 1500);
      for (const docItem of orderDocs) {
        const data = docItem.data;
        const uid = String(data.userId || data.uid || "").trim();
        if (!uid || adminUids.has(uid)) continue;
        const email = String(data.customerEmail || data.email || "").trim().toLowerCase();
        if (isAdminRecord(email)) continue;

        upsertCustomer(uid, {
          name: String(data.customerName || data.name || data.userName || "").trim(),
          mobile: String(data.customerPhone || data.phone || data.mobile || "").trim(),
          email,
          village: String(
            data.village || formatCustomerAddressValue(data.customerAddress || data.address) || ""
          ).trim()
        });

        const refs = extractTokensFromDoc(docItem.docPath, "orders", docItem.id, data, uid, false);
        attachTokenRefs(uid, refs);
      }
    } catch {
      // Optional enrichment
    }
  } else {
    // REST fallback when service account env var is not configured yet
    let usersRestError: { status: number; error: string } | null = null;

    for (const colName of PRIMARY_USER_COLLECTIONS) {
      const res = await fetchCollectionDocsRest(colName, authHeader);
      if (colName === "users" && res.status !== 200 && res.status !== 404) {
        usersRestError = { status: res.status, error: res.error || "Failed to read Firestore users" };
      }
      for (const docItem of res.docs) {
        const data = docItem.data;
        const uid = String(data.uid || data.userId || docItem.id).trim();
        const email = String(data.email || "").trim().toLowerCase();

        if (isAdminRecord(email, data)) {
          adminUids.add(uid);
          customerMap.delete(uid);
          tokensByUid.delete(uid);
          continue;
        }

        upsertCustomer(uid, {
          name: String(data.name || data.displayName || data.customerName || "").trim(),
          mobile: String(data.mobile || data.phone || data.phoneNumber || "").trim(),
          email,
          village: String(data.village || data.area || "").trim(),
          createdAt: data.createdAt ? String(data.createdAt) : undefined,
          lastLoginAt: data.lastLoginAt ? String(data.lastLoginAt) : undefined
        });

        const refs = extractTokensFromDoc(docItem.docPath, colName, docItem.id, data, uid, false);
        attachTokenRefs(uid, refs);
      }
    }

    for (const colName of SECONDARY_TOKEN_COLLECTIONS) {
      const res = await fetchCollectionDocsRest(colName, authHeader);
      for (const docItem of res.docs) {
        const data = docItem.data;
        if (data.enabled === false || data.loggedIn === false) continue;
        const uid = String(data.uid || data.userId || docItem.id).trim();
        const email = String(data.email || "").trim().toLowerCase();
        if (adminUids.has(uid) || isAdminRecord(email, data)) continue;

        upsertCustomer(uid, {
          name: String(data.name || data.customerName || "").trim(),
          mobile: String(data.mobile || data.phone || "").trim(),
          email,
          village: String(data.village || "").trim()
        });

        const refs = extractTokensFromDoc(docItem.docPath, colName, docItem.id, data, uid, false);
        attachTokenRefs(uid, refs);
      }
    }

    if (usersRestError && customerMap.size === 0) {
      throw new Error(
        `${usersRestError.error}. Configure FIREBASE_SERVICE_ACCOUNT_JSON on the server to read all Firebase Auth & Firestore customers reliably.`
      );
    }
  }

  const customers: CustomerPushSummary[] = Array.from(customerMap.values())
    .map((c) => {
      const count = tokensByUid.get(c.uid)?.size || 0;
      return {
        ...c,
        tokenCount: count,
        hasToken: count > 0
      };
    })
    .sort((a, b) => {
      if (a.hasToken !== b.hasToken) return a.hasToken ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

  return { customers, tokensByUid, allTokenRefs, warnings };
}

function getUserAppRoutingConfig(): { userAppUrl: string; routeTemplate: string } {
  const rawUrl = String(
    process.env.USER_APP_URL || process.env.VITE_USER_APP_URL || DEFAULT_USER_APP_URL
  ).trim();
  const routeTemplate =
    String(
      process.env.USER_APP_PRODUCT_ROUTE ||
        process.env.VITE_USER_APP_PRODUCT_ROUTE ||
        DEFAULT_USER_APP_PRODUCT_ROUTE
    ).trim() || DEFAULT_USER_APP_PRODUCT_ROUTE;

  const checked = normalizeAndValidateClickUrl(rawUrl);
  let userAppUrl =
    checked.valid && checked.value && !checked.isRelative
      ? checked.value.replace(/\/+$/, "")
      : DEFAULT_USER_APP_URL;

  if (userAppUrl.startsWith("http://") && !userAppUrl.includes("localhost")) {
    userAppUrl = "https://" + userAppUrl.slice("http://".length);
  }

  return { userAppUrl, routeTemplate };
}

function mapFirestoreDocToPushProduct(
  id: string,
  data: Record<string, any>
): PushProductSummary | null {
  const cleanId = String(id || "").trim();
  const name = String(data.name || "").trim();
  if (!cleanId || !name) return null;

  const rawSlug =
    typeof data.slug === "string" && data.slug.trim()
      ? data.slug.trim()
      : typeof data.productSlug === "string" && data.productSlug.trim()
      ? data.productSlug.trim()
      : undefined;

  const rawImage = String(data.imageUrl || data.image || "").trim();
  const validMedia = validatePushMediaUrl(rawImage);

  const priceNum = Number(data.price);
  const offerPriceNum = Number(data.offerPrice);
  const hasValidOffer =
    Boolean(data.isOffer) &&
    data.offerEnabled !== false &&
    Number.isFinite(offerPriceNum) &&
    offerPriceNum > 0;

  return {
    id: cleanId,
    ...(rawSlug ? { slug: rawSlug } : {}),
    name,
    category: String(data.category || "").trim(),
    price: Number.isFinite(priceNum) ? priceNum : 0,
    ...(hasValidOffer ? { offerPrice: offerPriceNum, offerEnabled: true } : {}),
    ...(typeof data.unit === "string" && data.unit.trim() ? { unit: data.unit.trim() } : {}),
    ...(validMedia.valid && validMedia.value ? { imageUrl: validMedia.value } : {}),
    isAvailable: data.isAvailable !== false
  };
}

export async function fetchProductByIdFromFirestore(
  productId: string,
  authHeader?: string
): Promise<PushProductSummary | null> {
  const cleanId = String(productId || "").trim();
  if (!cleanId || cleanId.includes("/")) return null;

  if (hasAdminServiceAccountCredentials()) {
    const app = getFirebaseAdmin();
    if (app) {
      try {
        const snap = await getFirestore(app).collection("products").doc(cleanId).get();
        if (snap.exists) {
          return mapFirestoreDocToPushProduct(snap.id, snap.data() || {});
        }
        return null;
      } catch (err) {
        console.warn(`[PushController] Admin product lookup notice for ${cleanId}:`, err);
      }
    }
  }

  try {
    const url = `${FIRESTORE_REST_BASE}/products/${encodeURIComponent(cleanId)}?key=${FIREBASE_WEB_API_KEY}`;
    const headers: Record<string, string> = {};
    if (authHeader) headers["Authorization"] = authHeader;
    const res = await fetch(url, { headers });
    if (!res.ok) return null;
    const json = await res.json();
    const data = parseFirestoreRestFields(json.fields || {});
    return mapFirestoreDocToPushProduct(cleanId, data);
  } catch {
    return null;
  }
}

export function buildCustomerMulticastMessage(params: {
  tokens: string[];
  title: string;
  message: string;
  imageUrl?: string;
  clickUrl?: string;
  productId?: string;
  productSlug?: string;
  campaignId: string;
  sentAt: string;
}): MulticastMessage {
  const {
    tokens,
    title,
    message,
    imageUrl,
    clickUrl,
    productId,
    productSlug,
    campaignId,
    sentAt
  } = params;
  const cleanProductId = typeof productId === "string" ? productId.trim() : "";
  const cleanProductSlug = typeof productSlug === "string" ? productSlug.trim() : "";
  const targetLink = clickUrl || "/";
  // FCM Webpush fcmOptions.link strictly requires an HTTPS URL; relative paths are handled via data.url
  const httpsWebpushLink = clickUrl && clickUrl.startsWith("https://") ? clickUrl : undefined;

  const multicast: MulticastMessage = {
    tokens,
    notification: {
      title,
      body: message,
      ...(imageUrl ? { imageUrl } : {})
    },
    data: {
      type: "customer_broadcast",
      ...(cleanProductId
        ? {
            action: "open_product",
            productId: cleanProductId,
            productSlug: cleanProductSlug
          }
        : {}),
      campaignId,
      title,
      body: message,
      url: targetLink,
      ...(clickUrl ? { clickUrl } : {}),
      ...(httpsWebpushLink ? { link: httpsWebpushLink } : {}),
      ...(imageUrl ? { imageUrl } : {}),
      sentAt
    },
    android: {
      priority: "high",
      notification: {
        title,
        body: message,
        ...(imageUrl ? { imageUrl } : {}),
        sound: "default"
      }
    },
    webpush: {
      headers: {
        Urgency: "high"
      },
      notification: {
        title,
        body: message,
        ...(imageUrl ? { image: imageUrl } : {}),
        icon: "/pwa-192x192.png",
        badge: "/favicon.png",
        data: {
          url: targetLink,
          ...(clickUrl ? { clickUrl } : {}),
          ...(cleanProductId
            ? {
                action: "open_product",
                productId: cleanProductId,
                productSlug: cleanProductSlug
              }
            : {}),
          campaignId
        }
      },
      ...(httpsWebpushLink ? { fcmOptions: { link: httpsWebpushLink } } : {})
    },
    apns: {
      payload: {
        aps: {
          sound: "default"
        }
      },
      ...(imageUrl ? { fcmOptions: { imageUrl } } : {})
    }
  };

  return multicast;
}

export async function pruneInvalidTokensFromFirestore(
  invalidTokens: Set<string>,
  allTokenRefs: TokenSourceRef[]
): Promise<number> {
  if (invalidTokens.size === 0 || !hasAdminServiceAccountCredentials()) return 0;
  const app = getFirebaseAdmin();
  if (!app) return 0;

  const db = getFirestore(app);
  let removedCount = 0;

  const matchingRefs = allTokenRefs.filter((ref) => invalidTokens.has(ref.token));
  for (const ref of matchingRefs) {
    try {
      const docRef = db.doc(ref.docPath);
      if (ref.isArray) {
        await docRef.update({
          [ref.fieldName]: FieldValue.arrayRemove(ref.token)
        });
      } else if (ref.isMapEntry) {
        await docRef.update({
          [ref.fieldName]: FieldValue.delete()
        });
      } else if (
        !PROFILE_PROTECTED_COLLECTIONS.has(ref.collectionName) &&
        (ref.isSubcollection || ref.fieldName === "token" || ref.fieldName === "fcmToken")
      ) {
        // Dedicated token-only doc in token collection or subcollection
        await docRef.delete();
      } else {
        // Profile or order document: only remove the stale token field, never delete the profile/order
        await docRef.update({
          [ref.fieldName]: FieldValue.delete()
        });
      }
      removedCount += 1;
    } catch (err) {
      console.warn(`[PushController] Failed to clean invalid token on ${ref.docPath}:`, err);
    }
  }

  return removedCount;
}

/**
 * POST /api/customer/fcm-token
 * Verified customer device token registration endpoint (maps strictly to Firebase Auth UID).
 * Supports multi-device registration on Spark Free + Vercel without exposing admin data.
 */
export async function registerCustomerFcmTokenController(req: Request, res: Response): Promise<void> {
  try {
    const verifiedUser = await verifyFirebaseBearerToken(req.headers.authorization);
    if (!verifiedUser) {
      res.status(401).json({
        success: false,
        error: "Valid customer authentication is required to register notification tokens."
      });
      return;
    }

    const rawToken = req.body?.token || req.body?.fcmToken;
    if (!isValidFcmTokenFormat(rawToken)) {
      res.status(400).json({
        success: false,
        error: "Missing or invalid FCM device token."
      });
      return;
    }

    if (!hasAdminServiceAccountCredentials()) {
      res.status(503).json({
        success: false,
        error: "Server Firebase Admin credentials are not configured."
      });
      return;
    }

    const app = getFirebaseAdmin();
    if (!app) {
      res.status(503).json({ success: false, error: "Firebase Admin SDK unavailable." });
      return;
    }

    const token = rawToken.trim();
    const uid = verifiedUser.uid;
    const db = getFirestore(app);
    const tokenDocId = crypto.createHash("sha256").update(token).digest("hex").slice(0, 32);

    const userPatch: Record<string, any> = {
      uid,
      fcmToken: token,
      fcmTokens: FieldValue.arrayUnion(token),
      lastTokenUpdatedAt: FieldValue.serverTimestamp()
    };
    if (verifiedUser.email) userPatch.email = verifiedUser.email;
    if (typeof req.body?.name === "string" && req.body.name.trim()) {
      userPatch.name = req.body.name.trim().slice(0, 120);
    }
    if (typeof req.body?.mobile === "string" && req.body.mobile.trim()) {
      userPatch.mobile = req.body.mobile.trim().slice(0, 30);
    }
    if (typeof req.body?.village === "string" && req.body.village.trim()) {
      userPatch.village = req.body.village.trim().slice(0, 160);
    }

    await db.collection("users").doc(uid).set(userPatch, { merge: true });
    await db
      .collection("users")
      .doc(uid)
      .collection("tokens")
      .doc(tokenDocId)
      .set(
        {
          uid,
          token,
          platform: String(req.body?.platform || "web").slice(0, 40),
          deviceType: String(req.body?.deviceType || "unknown").slice(0, 40),
          enabled: true,
          loggedIn: true,
          updatedAt: FieldValue.serverTimestamp()
        },
        { merge: true }
      );

    res.status(200).json({
      success: true,
      uid,
      message: "Customer FCM device token registered."
    });
  } catch (err: any) {
    console.error("[PushController] Customer token registration error:", err);
    res.status(500).json({
      success: false,
      error: err?.message || "Failed to register customer FCM token."
    });
  }
}

/**
 * DELETE /api/customer/fcm-token
 * Unregisters the authenticated customer's specific device token on logout.
 */
export async function unregisterCustomerFcmTokenController(req: Request, res: Response): Promise<void> {
  try {
    const verifiedUser = await verifyFirebaseBearerToken(req.headers.authorization);
    if (!verifiedUser) {
      res.status(401).json({ success: false, error: "Authentication required." });
      return;
    }

    const rawToken = req.body?.token || req.body?.fcmToken;
    if (!isValidFcmTokenFormat(rawToken)) {
      res.status(400).json({ success: false, error: "Valid FCM token is required." });
      return;
    }

    if (!hasAdminServiceAccountCredentials()) {
      res.status(503).json({ success: false, error: "Firebase Admin credentials unavailable." });
      return;
    }

    const app = getFirebaseAdmin();
    if (!app) {
      res.status(503).json({ success: false, error: "Firebase Admin SDK unavailable." });
      return;
    }

    const token = rawToken.trim();
    const uid = verifiedUser.uid;
    const db = getFirestore(app);
    const tokenDocId = crypto.createHash("sha256").update(token).digest("hex").slice(0, 32);

    const userRef = db.collection("users").doc(uid);
    const userSnap = await userRef.get();
    const patch: Record<string, any> = {
      fcmTokens: FieldValue.arrayRemove(token)
    };
    if (userSnap.exists && userSnap.data()?.fcmToken === token) {
      patch.fcmToken = FieldValue.delete();
    }
    await userRef.set(patch, { merge: true });
    await userRef.collection("tokens").doc(tokenDocId).delete().catch(() => {});

    res.status(200).json({ success: true, message: "Customer FCM token removed." });
  } catch (err: any) {
    console.error("[PushController] Customer token unregister error:", err);
    res.status(500).json({
      success: false,
      error: err?.message || "Failed to unregister customer FCM token."
    });
  }
}

/**
 * GET /api/admin/push/customers
 * Returns registered customer profiles (without exposing raw FCM tokens) and device push readiness counts.
 */
export async function listPushCustomersController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  try {
    const { customers, tokensByUid, warnings } = await loadCustomerDirectory(req.headers.authorization);
    const reachableCustomers = customers.filter((c) => c.hasToken).length;
    let totalTokens = 0;
    for (const set of tokensByUid.values()) {
      totalTokens += set.size;
    }

    res.status(200).json({
      success: true,
      fcmConfigured: hasAdminServiceAccountCredentials(),
      customers,
      warnings,
      summary: {
        totalCustomers: customers.length,
        reachableCustomers,
        totalTokens
      }
    });
  } catch (err: any) {
    console.error("[PushController] Error loading customers:", err);
    res.status(500).json({
      success: false,
      fcmConfigured: hasAdminServiceAccountCredentials(),
      error: err?.message || "Failed to load registered customers."
    });
  }
}

/**
 * GET /api/admin/push/products
 * Fetches real products from Firestore `products` collection (actual doc ID + optional slug)
 * for linking customer push notifications to product detail pages.
 */
export async function listPushProductsController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  try {
    const { userAppUrl, routeTemplate } = getUserAppRoutingConfig();
    let rawDocs: FetchedDocItem[] = [];
    let loadedViaAdmin = false;

    if (hasAdminServiceAccountCredentials()) {
      const app = getFirebaseAdmin();
      if (app) {
        try {
          rawDocs = await fetchCollectionDocsAdmin(getFirestore(app), "products", 2000);
          loadedViaAdmin = true;
        } catch (err) {
          console.warn("[PushController] Admin SDK products read notice:", err);
        }
      }
    }

    if (!loadedViaAdmin) {
      const restRes = await fetchCollectionDocsRest("products", req.headers.authorization);
      if (restRes.error) {
        res.status(502).json({
          success: false,
          error: restRes.error
        });
        return;
      }
      rawDocs = restRes.docs;
    }

    const products: PushProductSummary[] = [];
    for (const doc of rawDocs) {
      const mapped = mapFirestoreDocToPushProduct(doc.id, doc.data);
      if (mapped) products.push(mapped);
    }

    products.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

    res.status(200).json({
      success: true,
      userAppUrl,
      productRouteTemplate: routeTemplate,
      products
    });
  } catch (err: any) {
    console.error("[PushController] Error loading Firestore products:", err);
    res.status(500).json({
      success: false,
      error: err?.message || "Failed to load Firestore products."
    });
  }
}

/**
 * POST /api/admin/push/send
 * Sends FCM HTTP v1 push notifications via Firebase Admin SDK using FIREBASE_SERVICE_ACCOUNT_JSON.
 */
export async function sendPushNotificationController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  try {
    const body = req.body || {};
    const title = String(body.title || "").trim();
    const message = String(body.message || "").trim();
    const targetType: "all" | "selected" = body.targetType === "selected" ? "selected" : "all";
    const customerIds: string[] = Array.isArray(body.customerIds)
      ? Array.from(
          new Set(
            body.customerIds
              .map((id: unknown) => String(id || "").trim())
              .filter(Boolean)
          )
        )
      : [];

    if (!title || title.length > 120) {
      res.status(400).json({
        success: false,
        error: "Notification title is required (1 to 120 characters)."
      });
      return;
    }

    if (!message || message.length > 1000) {
      res.status(400).json({
        success: false,
        error: "Notification message is required (1 to 1000 characters)."
      });
      return;
    }

    const imageCheck = validatePushMediaUrl(body.imageUrl);
    if (!imageCheck.valid) {
      res.status(400).json({ success: false, error: imageCheck.error });
      return;
    }

    const clickCheck = normalizeAndValidateClickUrl(body.clickUrl);
    if (!clickCheck.valid) {
      res.status(400).json({ success: false, error: clickCheck.error });
      return;
    }

    const requestedProductId =
      typeof body.productId === "string" ? body.productId.trim() : "";

    if (targetType === "selected" && customerIds.length === 0) {
      res.status(400).json({
        success: false,
        error: "Select at least one customer when sending a targeted notification."
      });
      return;
    }

    if (!hasAdminServiceAccountCredentials()) {
      res.status(503).json({
        success: false,
        error:
          "Firebase Admin SDK credentials (FIREBASE_SERVICE_ACCOUNT_JSON) are not configured on the backend server."
      });
      return;
    }

    const app = getFirebaseAdmin();
    if (!app) {
      res.status(503).json({
        success: false,
        error: "Firebase Admin SDK could not be initialized. Check FIREBASE_SERVICE_ACCOUNT_JSON."
      });
      return;
    }

    let linkedProduct: PushProductSummary | null = null;
    let finalClickUrl = clickCheck.value || "";

    if (requestedProductId) {
      linkedProduct = await fetchProductByIdFromFirestore(
        requestedProductId,
        req.headers.authorization
      );
      if (!linkedProduct) {
        res.status(400).json({
          success: false,
          error:
            "Linked product was not found in Firestore products collection. Select an existing product."
        });
        return;
      }

      if (!finalClickUrl) {
        const { userAppUrl, routeTemplate } = getUserAppRoutingConfig();
        const generatedUrl = buildProductDetailUrl({
          productId: linkedProduct.id,
          productSlug: linkedProduct.slug,
          baseUrl: userAppUrl,
          routeTemplate
        });
        if (!generatedUrl) {
          res.status(400).json({
            success: false,
            error: "Could not generate a valid HTTPS product detail URL."
          });
          return;
        }
        finalClickUrl = generatedUrl;
      }
    }

    const { customers, tokensByUid, allTokenRefs } = await loadCustomerDirectory(req.headers.authorization);

    const uniqueTargetTokens = new Set<string>();
    let targetCustomerCount = 0;

    if (targetType === "all") {
      targetCustomerCount = customers.length;
      for (const tokenSet of tokensByUid.values()) {
        for (const t of tokenSet) uniqueTargetTokens.add(t);
      }
    } else {
      const selectedSet = new Set(customerIds);
      targetCustomerCount = selectedSet.size;
      for (const uid of selectedSet) {
        const tokenSet = tokensByUid.get(uid);
        if (tokenSet) {
          for (const t of tokenSet) uniqueTargetTokens.add(t);
        }
      }
    }

    const tokensList = Array.from(uniqueTargetTokens);
    if (tokensList.length === 0) {
      res.status(400).json({
        success: false,
        error:
          targetType === "selected"
            ? "None of the selected customers have an active registered FCM device token."
            : "No customers currently have a registered FCM push token."
      });
      return;
    }

    const campaignId = `push_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const sentAt = new Date().toISOString();
    const sentBy = req.adminUser?.email || "admin@zypsomart.com";
    const messaging = getMessaging(app);

    let successCount = 0;
    let failureCount = 0;
    const invalidTokens = new Set<string>();
    const failureReasons: Record<string, number> = {};
    const failureDetailSet = new Set<string>();

    // Send via FCM HTTP v1 in compliant batches of 500 unique tokens
    const BATCH_SIZE = 500;
    for (let i = 0; i < tokensList.length; i += BATCH_SIZE) {
      const batchTokens = tokensList.slice(i, i + BATCH_SIZE);
      const multicastPayload = buildCustomerMulticastMessage({
        tokens: batchTokens,
        title,
        message,
        imageUrl: imageCheck.value || undefined,
        clickUrl: finalClickUrl || undefined,
        productId: linkedProduct?.id,
        productSlug: linkedProduct?.slug,
        campaignId,
        sentAt
      });

      const batchResponse = await messaging.sendEachForMulticast(multicastPayload);
      successCount += Number(batchResponse.successCount || 0);
      failureCount += Number(batchResponse.failureCount || 0);

      if (Array.isArray(batchResponse.responses)) {
        batchResponse.responses.forEach((resp, idx) => {
          if (!resp.success) {
            const code = resp.error?.code || "messaging/unknown-error";
            const errMessage = resp.error?.message || "Unknown FCM error";
            failureReasons[code] = (failureReasons[code] || 0) + 1;
            if (failureDetailSet.size < 5) {
              failureDetailSet.add(`${code}: ${errMessage}`);
            }
            if (isInvalidTokenFcmError(code, errMessage)) {
              const badToken = batchTokens[idx];
              if (badToken) invalidTokens.add(badToken);
            }
          }
        });
      }
    }

    // Automatically prune invalid/expired/unregistered tokens from Firestore
    const invalidTokensRemoved = await pruneInvalidTokensFromFirestore(invalidTokens, allTokenRefs);

    const status: PushCampaignRecord["status"] =
      successCount > 0 && failureCount === 0
        ? "sent"
        : successCount > 0
        ? "partial"
        : "failed";

    const failureDetails = Array.from(failureDetailSet);

    const campaign: PushCampaignRecord = {
      id: campaignId,
      title,
      message,
      ...(imageCheck.value ? { imageUrl: imageCheck.value } : {}),
      ...(finalClickUrl ? { clickUrl: finalClickUrl } : {}),
      ...(linkedProduct
        ? {
            productId: linkedProduct.id,
            productName: linkedProduct.name,
            ...(linkedProduct.slug ? { productSlug: linkedProduct.slug } : {})
          }
        : {}),
      targetType,
      targetCustomerIds: targetType === "selected" ? customerIds : [],
      targetCustomerCount,
      totalTokensTargeted: tokensList.length,
      successCount,
      failureCount,
      invalidTokensRemoved,
      status,
      failureReasons,
      ...(failureDetails.length > 0 ? { failureDetails } : {}),
      sentBy,
      sentAt
    };

    // Save history locally & in Firestore notification_history (even on failed sends for full auditability)
    const existingLocal = readLocalPushHistory();
    writeLocalPushHistory([campaign, ...existingLocal]);

    try {
      await getFirestore(app).collection("notification_history").doc(campaignId).set(campaign);
    } catch (histErr) {
      console.warn("[PushController] Could not persist history to Firestore:", histErr);
    }

    console.log(
      `[PushController] Campaign ${campaignId} dispatched by ${sentBy}: status=${status}, delivered=${successCount}, unreached=${failureCount}, pruned=${invalidTokensRemoved}.`
    );

    // NEVER report success when FCM failed to deliver to every targeted device
    if (successCount === 0) {
      const topReasonCode = Object.keys(failureReasons)[0] || "messaging/delivery-failed";
      const allFailuresWereInvalidTokens =
        failureCount > 0 && invalidTokens.size === tokensList.length;

      res.status(allFailuresWereInvalidTokens ? 400 : 502).json({
        success: false,
        campaign,
        error:
          `FCM push delivery failed for all ${tokensList.length} device token(s) (${topReasonCode}). ` +
          (invalidTokensRemoved > 0
            ? `${invalidTokensRemoved} expired/invalid token(s) were automatically removed.`
            : failureDetails[0] || "Verify Firebase Admin credentials and device tokens.")
      });
      return;
    }

    res.status(200).json({
      success: true,
      partial: failureCount > 0,
      campaign,
      message:
        failureCount === 0
          ? `Notification sent successfully to ${successCount} device(s).`
          : `Delivered to ${successCount} device(s); ${failureCount} failed (${invalidTokensRemoved} expired tokens removed).`
    });
  } catch (err: any) {
    console.error("[PushController] Error sending push notification:", err);
    res.status(500).json({
      success: false,
      error: err?.message || "Failed to send push notification."
    });
  }
}

/**
 * GET /api/admin/push/history
 * Returns recent push notification campaign logs and aggregate delivery metrics.
 */
export async function getPushHistoryController(
  _req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  try {
    const mergedMap = new Map<string, PushCampaignRecord>();

    for (const item of readLocalPushHistory()) {
      if (item?.id) mergedMap.set(item.id, item);
    }

    if (hasAdminServiceAccountCredentials()) {
      const app = getFirebaseAdmin();
      if (app) {
        try {
          const snap = await getFirestore(app)
            .collection("notification_history")
            .orderBy("sentAt", "desc")
            .limit(100)
            .get();
          for (const d of snap.docs) {
            const data = d.data() as PushCampaignRecord;
            mergedMap.set(d.id, { ...data, id: d.id });
          }
        } catch (err) {
          console.warn("[PushController] Firestore history query notice:", err);
        }
      }
    }

    const history = Array.from(mergedMap.values()).sort(
      (a, b) => Date.parse(b.sentAt || "") - Date.parse(a.sentAt || "")
    );

    const totals = history.reduce(
      (acc, item) => {
        acc.campaigns += 1;
        acc.delivered += Number(item.successCount || 0);
        acc.failed += Number(item.failureCount || 0);
        acc.cleanedTokens += Number(item.invalidTokensRemoved || 0);
        return acc;
      },
      { campaigns: 0, delivered: 0, failed: 0, cleanedTokens: 0 }
    );

    res.status(200).json({
      success: true,
      fcmConfigured: hasAdminServiceAccountCredentials(),
      history,
      totals
    });
  } catch (err: any) {
    console.error("[PushController] Error loading push history:", err);
    res.status(500).json({
      success: false,
      error: err?.message || "Failed to load notification history."
    });
  }
}
