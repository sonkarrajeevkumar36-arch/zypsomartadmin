import crypto from "crypto";
import { Request, Response } from "express";
import { getFirestore } from "firebase-admin/firestore";
import {
  FIRESTORE_REST_BASE,
  FIREBASE_WEB_API_KEY,
  getFirebaseAdmin,
  hasAdminServiceAccountCredentials
} from "./firebaseAdmin.js";
import type { AuthenticatedAdminRequest } from "./adminAuth.js";
import {
  DEFAULT_RIDE_PER_KM_CHARGE,
  MAX_BOOKING_DISTANCE_KM,
  calculateRideFare,
  isValidRideDocId,
  normalizeRideStatus,
  parseBoundedAmount,
  validateDriverPayload,
  validateRideFareSettings,
  type RideBookingStatus,
  type ValidatedRideFareSettings
} from "../shared/rideValidation.js";

const FARE_DOC_PATH = "rideSettings/fare";

// Lightweight read cache for default fare so requests stay fast
let fareCache: ValidatedRideFareSettings = {
  defaultPerKmCharge: DEFAULT_RIDE_PER_KM_CHARGE,
  bikePerKmCharge: DEFAULT_RIDE_PER_KM_CHARGE,
  totoPerKmCharge: DEFAULT_RIDE_PER_KM_CHARGE,
  minimumFare: 0
};
let fareCacheUpdatedAt = "";
let fareCacheUpdatedBy = "system";
let lastFareFetchAt = 0;

function toFirestoreRestFields(data: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [key, val] of Object.entries(data)) {
    if (val === undefined) continue;
    if (val === null) {
      fields[key] = { nullValue: null };
    } else if (typeof val === "boolean") {
      fields[key] = { booleanValue: val };
    } else if (typeof val === "number") {
      fields[key] = Number.isInteger(val)
        ? { integerValue: String(val) }
        : { doubleValue: val };
    } else if (typeof val === "string") {
      fields[key] = { stringValue: val };
    }
  }
  return fields;
}

function fromFirestoreRestDoc(docJson: any): Record<string, any> | null {
  if (!docJson || typeof docJson !== "object" || !docJson.fields) return null;
  const name = String(docJson.name || "");
  const id = name.split("/").pop() || "";
  const result: Record<string, any> = id ? { id } : {};
  for (const [key, field] of Object.entries<any>(docJson.fields)) {
    if (!field || typeof field !== "object") continue;
    if ("stringValue" in field) result[key] = field.stringValue;
    else if ("booleanValue" in field) result[key] = field.booleanValue;
    else if ("integerValue" in field) result[key] = Number(field.integerValue);
    else if ("doubleValue" in field) result[key] = Number(field.doubleValue);
    else if ("timestampValue" in field) result[key] = field.timestampValue;
    else if ("nullValue" in field) result[key] = null;
  }
  return result;
}

async function writeFirestoreDoc(
  collectionName: string,
  docId: string,
  data: Record<string, any>,
  authHeader?: string,
  merge = true
): Promise<{ ok: boolean; error?: string }> {
  // 1. Prefer Firebase Admin SDK when service account credentials exist
  if (hasAdminServiceAccountCredentials()) {
    const app = getFirebaseAdmin();
    if (app) {
      try {
        await getFirestore(app).collection(collectionName).doc(docId).set(data, { merge });
        return { ok: true };
      } catch (err: any) {
        console.warn(`[RideController] Admin SDK write failed (${collectionName}/${docId}):`, err?.message || err);
      }
    }
  }

  // 2. Fallback to Firestore REST PATCH with the verified admin's Firebase ID token
  if (!authHeader) {
    return { ok: false, error: "missing_auth_header" };
  }

  try {
    const fields = toFirestoreRestFields(data);
    const keys = Object.keys(fields);
    const maskParams = merge
      ? keys.map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join("&")
      : "";
    const url =
      `${FIRESTORE_REST_BASE}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}` +
      `?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}` +
      (maskParams ? `&${maskParams}` : "");

    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: authHeader
      },
      body: JSON.stringify({ fields })
    });

    if (res.ok) {
      return { ok: true };
    }
    const errText = await res.text().catch(() => "");
    return { ok: false, error: `HTTP ${res.status}: ${errText.slice(0, 180)}` };
  } catch (err: any) {
    return { ok: false, error: err?.message || "network_error" };
  }
}

async function deleteFirestoreDoc(
  collectionName: string,
  docId: string,
  authHeader?: string
): Promise<{ ok: boolean; error?: string }> {
  if (hasAdminServiceAccountCredentials()) {
    const app = getFirebaseAdmin();
    if (app) {
      try {
        await getFirestore(app).collection(collectionName).doc(docId).delete();
        return { ok: true };
      } catch (err: any) {
        console.warn(`[RideController] Admin SDK delete failed (${collectionName}/${docId}):`, err?.message || err);
      }
    }
  }

  if (!authHeader) {
    return { ok: false, error: "missing_auth_header" };
  }

  try {
    const url =
      `${FIRESTORE_REST_BASE}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}` +
      `?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`;
    const res = await fetch(url, {
      method: "DELETE",
      headers: { Authorization: authHeader }
    });
    if (res.ok || res.status === 404) {
      return { ok: true };
    }
    const errText = await res.text().catch(() => "");
    return { ok: false, error: `HTTP ${res.status}: ${errText.slice(0, 180)}` };
  } catch (err: any) {
    return { ok: false, error: err?.message || "network_error" };
  }
}

async function getFirestoreDoc(
  collectionName: string,
  docId: string,
  authHeader?: string
): Promise<Record<string, any> | null> {
  if (hasAdminServiceAccountCredentials()) {
    const app = getFirebaseAdmin();
    if (app) {
      try {
        const snap = await getFirestore(app).collection(collectionName).doc(docId).get();
        if (snap.exists) {
          return { id: snap.id, ...(snap.data() || {}) };
        }
        return null;
      } catch {}
    }
  }

  try {
    const headers: Record<string, string> = {};
    if (authHeader) headers.Authorization = authHeader;
    const url =
      `${FIRESTORE_REST_BASE}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}` +
      `?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`;
    const res = await fetch(url, { headers });
    if (!res.ok) return null;
    const json = await res.json();
    return fromFirestoreRestDoc(json);
  } catch {
    return null;
  }
}

async function hydrateFareFromFirestore(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - lastFareFetchAt < 10000) return;
  lastFareFetchAt = now;

  const docData = await getFirestoreDoc("rideSettings", "fare");
  if (!docData) return;

  const validated = validateRideFareSettings({
    defaultPerKmCharge: docData.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE,
    bikePerKmCharge: docData.bikePerKmCharge ?? docData.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE,
    totoPerKmCharge: docData.totoPerKmCharge ?? docData.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE,
    minimumFare: docData.minimumFare ?? 0
  });
  if (validated.valid) {
    fareCache = validated.data;
    fareCacheUpdatedAt = String(docData.updatedAt || fareCacheUpdatedAt || "");
    fareCacheUpdatedBy = String(docData.updatedBy || fareCacheUpdatedBy || "system");
  }
}

// ============================================================================
// Public Ride Fare & Driver Catalog Read Endpoints (for Customer App)
// ============================================================================

export async function getRideFareController(_req: Request, res: Response): Promise<void> {
  await hydrateFareFromFirestore();
  res.status(200).json({
    success: true,
    ...fareCache,
    updatedAt: fareCacheUpdatedAt || null,
    updatedBy: fareCacheUpdatedBy
  });
}

export async function listPublicDriversController(_req: Request, res: Response): Promise<void> {
  try {
    if (hasAdminServiceAccountCredentials()) {
      const app = getFirebaseAdmin();
      if (app) {
        const snap = await getFirestore(app).collection("drivers").limit(200).get();
        const drivers = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        res.status(200).json({ success: true, drivers });
        return;
      }
    }

    const url = `${FIRESTORE_REST_BASE}/drivers?pageSize=200&key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`;
    const restRes = await fetch(url);
    if (!restRes.ok) {
      res.status(200).json({ success: true, drivers: [] });
      return;
    }
    const data: any = await restRes.json();
    const drivers = Array.isArray(data?.documents)
      ? data.documents.map(fromFirestoreRestDoc).filter(Boolean)
      : [];
    res.status(200).json({ success: true, drivers });
  } catch (err: any) {
    console.error("[RideController] Error listing drivers:", err?.message || err);
    res.status(500).json({ success: false, error: "Failed to load drivers." });
  }
}

// ============================================================================
// Admin-Protected Ride Fare Settings Endpoints
// ============================================================================

export async function updateRideFareController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  const validated = validateRideFareSettings(req.body);
  if (validated.valid === false) {
    res.status(400).json({ success: false, error: validated.error });
    return;
  }

  const now = new Date().toISOString();
  const adminEmail = req.adminUser?.email || "admin@zypsomart.com";
  const payload = {
    ...validated.data,
    updatedAt: now,
    updatedBy: adminEmail
  };

  const writeRes = await writeFirestoreDoc("rideSettings", "fare", payload, req.headers.authorization, true);
  fareCache = validated.data;
  fareCacheUpdatedAt = now;
  fareCacheUpdatedBy = adminEmail;
  lastFareFetchAt = Date.now();

  console.log(
    `[RideController] Fare updated (${FARE_DOC_PATH}): default ₹${payload.defaultPerKmCharge}/km by ${adminEmail} (cloudSynced=${writeRes.ok})`
  );

  res.status(200).json({
    success: true,
    cloudSynced: writeRes.ok,
    fare: payload,
    message: `Ride fare updated to ₹${payload.defaultPerKmCharge}/km.`
  });
}

// ============================================================================
// Admin-Protected Driver CRUD Endpoints
// ============================================================================

export async function createDriverController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  await hydrateFareFromFirestore();
  const defaultRate =
    req.body?.vehicleType === "Bike"
      ? fareCache.bikePerKmCharge
      : req.body?.vehicleType === "Toto"
      ? fareCache.totoPerKmCharge
      : fareCache.defaultPerKmCharge;

  const validated = validateDriverPayload(req.body, defaultRate);
  if (validated.valid === false) {
    res.status(400).json({ success: false, error: validated.error });
    return;
  }

  const driverId = `drv_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const now = new Date().toISOString();
  const adminEmail = req.adminUser?.email || "admin@zypsomart.com";

  const driverDoc = {
    id: driverId,
    ...validated.data,
    createdAt: now,
    updatedAt: now,
    updatedBy: adminEmail
  };

  const writeRes = await writeFirestoreDoc("drivers", driverId, driverDoc, req.headers.authorization, false);

  res.status(201).json({
    success: true,
    cloudSynced: writeRes.ok,
    driver: driverDoc,
    message: `Driver ${driverDoc.name} added successfully.`
  });
}

export async function updateDriverController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  const driverId = String(req.params.id || "").trim();
  if (!isValidRideDocId(driverId)) {
    res.status(400).json({ success: false, error: "Invalid driver ID." });
    return;
  }

  await hydrateFareFromFirestore();
  const validated = validateDriverPayload(req.body, fareCache.defaultPerKmCharge);
  if (validated.valid === false) {
    res.status(400).json({ success: false, error: validated.error });
    return;
  }

  const now = new Date().toISOString();
  const adminEmail = req.adminUser?.email || "admin@zypsomart.com";

  const updateData = {
    id: driverId,
    ...validated.data,
    updatedAt: now,
    updatedBy: adminEmail
  };

  const writeRes = await writeFirestoreDoc("drivers", driverId, updateData, req.headers.authorization, true);

  res.status(200).json({
    success: true,
    cloudSynced: writeRes.ok,
    driver: updateData,
    message: `Driver ${updateData.name} updated.`
  });
}

export async function toggleDriverAvailabilityController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  const driverId = String(req.params.id || "").trim();
  if (!isValidRideDocId(driverId)) {
    res.status(400).json({ success: false, error: "Invalid driver ID." });
    return;
  }

  const { isAvailable } = req.body || {};
  if (typeof isAvailable !== "boolean") {
    res.status(400).json({ success: false, error: "isAvailable boolean is required." });
    return;
  }

  const now = new Date().toISOString();
  const adminEmail = req.adminUser?.email || "admin@zypsomart.com";
  const patch = {
    isAvailable,
    updatedAt: now,
    updatedBy: adminEmail
  };

  const writeRes = await writeFirestoreDoc("drivers", driverId, patch, req.headers.authorization, true);
  res.status(200).json({
    success: true,
    cloudSynced: writeRes.ok,
    driverId,
    isAvailable,
    updatedAt: now
  });
}

export async function deleteDriverController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  const driverId = String(req.params.id || "").trim();
  if (!isValidRideDocId(driverId)) {
    res.status(400).json({ success: false, error: "Invalid driver ID." });
    return;
  }

  const delRes = await deleteFirestoreDoc("drivers", driverId, req.headers.authorization);
  res.status(200).json({
    success: true,
    cloudSynced: delRes.ok,
    driverId,
    message: "Driver removed."
  });
}

// ============================================================================
// Admin-Protected Ride Booking Management Endpoints
// ============================================================================

export async function assignDriverToBookingController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  const bookingId = String(req.params.id || "").trim();
  if (!isValidRideDocId(bookingId)) {
    res.status(400).json({ success: false, error: "Invalid booking ID." });
    return;
  }

  const driverId = String(req.body?.driverId || "").trim();
  if (!isValidRideDocId(driverId)) {
    res.status(400).json({ success: false, error: "Please select a valid driver." });
    return;
  }

  const driverDoc = await getFirestoreDoc("drivers", driverId, req.headers.authorization);
  if (!driverDoc) {
    // Allow client fallback sync only if backend lacks Firestore read access (no service account / expired mask)
    res.status(404).json({ success: false, error: "Selected driver was not found in Firestore." });
    return;
  }

  const validatedDriver = validateDriverPayload(driverDoc, fareCache.defaultPerKmCharge);
  if (validatedDriver.valid === false) {
    res.status(400).json({ success: false, error: "Selected driver record is incomplete. Please edit the driver first." });
    return;
  }

  await hydrateFareFromFirestore();
  const bookingDoc = await getFirestoreDoc("rideBookings", bookingId, req.headers.authorization);
  const currentStatus: RideBookingStatus = bookingDoc
    ? normalizeRideStatus(bookingDoc.status)
    : "accepted";

  const now = new Date().toISOString();
  const adminEmail = req.adminUser?.email || "admin@zypsomart.com";
  const patch: Record<string, any> = {
    driverId,
    driverName: validatedDriver.data.name,
    driverMobile: validatedDriver.data.mobile,
    driverVehicleType: validatedDriver.data.vehicleType,
    driverVehicleNumber: validatedDriver.data.vehicleNumber,
    perKmCharge: validatedDriver.data.perKmCharge,
    updatedAt: now,
    updatedBy: adminEmail
  };

  if (bookingDoc && typeof bookingDoc.distanceKm === "number" && bookingDoc.distanceKm > 0) {
    patch.estimatedFare = calculateRideFare(
      bookingDoc.distanceKm,
      validatedDriver.data.perKmCharge,
      fareCache.minimumFare
    );
  }

  if (currentStatus === "pending") {
    patch.status = "accepted";
    patch.acceptedAt = now;
  }

  const writeRes = await writeFirestoreDoc(
    "rideBookings",
    bookingId,
    patch,
    req.headers.authorization,
    true
  );

  res.status(200).json({
    success: true,
    cloudSynced: writeRes.ok,
    bookingId,
    updates: patch,
    message: `Assigned ${validatedDriver.data.name} (${validatedDriver.data.vehicleType}) to ride.`
  });
}

export async function updateRideBookingStatusController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  const bookingId = String(req.params.id || "").trim();
  if (!isValidRideDocId(bookingId)) {
    res.status(400).json({ success: false, error: "Invalid booking ID." });
    return;
  }

  const rawStatus = req.body?.status;
  if (!rawStatus || typeof rawStatus !== "string") {
    res.status(400).json({ success: false, error: "Ride status is required." });
    return;
  }

  const nextStatus = normalizeRideStatus(rawStatus);
  const now = new Date().toISOString();
  const adminEmail = req.adminUser?.email || "admin@zypsomart.com";

  const patch: Record<string, any> = {
    status: nextStatus,
    updatedAt: now,
    updatedBy: adminEmail
  };

  if (nextStatus === "accepted") patch.acceptedAt = now;
  if (nextStatus === "driver_on_the_way") patch.driverOnTheWayAt = now;
  if (nextStatus === "ride_started") patch.rideStartedAt = now;
  if (nextStatus === "completed") patch.completedAt = now;
  if (nextStatus === "rejected") {
    patch.rejectedAt = now;
    const reason = String(req.body?.rejectionReason || "").trim().slice(0, 300);
    if (reason) patch.rejectionReason = reason;
  }

  if (req.body?.finalFare !== undefined && req.body?.finalFare !== "") {
    const fareCheck = parseBoundedAmount(req.body.finalFare, 0, 50000);
    if (!fareCheck.ok) {
      res.status(400).json({ success: false, error: "Final fare must be a valid number between ₹0 and ₹50,000." });
      return;
    }
    patch.finalFare = fareCheck.value;
  }

  if (req.body?.distanceKm !== undefined && req.body?.distanceKm !== "") {
    const distCheck = parseBoundedAmount(req.body.distanceKm, 0, MAX_BOOKING_DISTANCE_KM);
    if (!distCheck.ok) {
      res.status(400).json({ success: false, error: `Distance must be between 0 and ${MAX_BOOKING_DISTANCE_KM} km.` });
      return;
    }
    patch.distanceKm = distCheck.value;
  }

  const writeRes = await writeFirestoreDoc(
    "rideBookings",
    bookingId,
    patch,
    req.headers.authorization,
    true
  );

  res.status(200).json({
    success: true,
    cloudSynced: writeRes.ok,
    bookingId,
    updates: patch,
    message: `Booking status updated to ${nextStatus.replace(/_/g, " ")}.`
  });
}

export async function deleteRideBookingController(
  req: AuthenticatedAdminRequest,
  res: Response
): Promise<void> {
  const bookingId = String(req.params.id || "").trim();
  if (!isValidRideDocId(bookingId)) {
    res.status(400).json({ success: false, error: "Invalid booking ID." });
    return;
  }

  const delRes = await deleteFirestoreDoc("rideBookings", bookingId, req.headers.authorization);
  res.status(200).json({
    success: true,
    cloudSynced: delRes.ok,
    bookingId,
    message: "Ride booking deleted."
  });
}
