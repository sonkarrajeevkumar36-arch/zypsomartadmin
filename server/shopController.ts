import { Request, Response } from "express";
import fs from "fs";
import path from "path";
import { getFirestore } from "firebase-admin/firestore";
import {
  FIRESTORE_REST_BASE,
  FIREBASE_WEB_API_KEY,
  getFirebaseAdmin,
  getSafeDataDir,
  hasAdminServiceAccountCredentials
} from "./firebaseAdmin.js";
import type { AuthenticatedAdminRequest } from "./adminAuth.js";

const ROOT_STATUS_FILE = path.join(process.cwd(), "shop_status.json");

function getStatusFilePath(): string {
  if (fs.existsSync(ROOT_STATUS_FILE)) {
    try {
      fs.accessSync(ROOT_STATUS_FILE, fs.constants.W_OK);
      return ROOT_STATUS_FILE;
    } catch {}
  }
  return path.join(getSafeDataDir(), "shop_status.json");
}

interface ShopSettingsCache {
  isOpen: boolean;
  deliveryCharge: number;
  freeDeliveryAbove: number;
  updatedAt: string;
  updatedBy: string;
}

const DEFAULT_DELIVERY_CHARGE = 25;
const DEFAULT_FREE_DELIVERY_ABOVE = 199;

function normalizeNonNegativeAmount(value: unknown, fallback: number, max: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max) {
    return Math.round(value * 100) / 100;
  }
  return fallback;
}

// Load persistent shop status & delivery charge from disk
function loadStatusFromDisk(): ShopSettingsCache {
  for (const candidate of [path.join(getSafeDataDir(), "shop_status.json"), ROOT_STATUS_FILE]) {
    try {
      if (fs.existsSync(candidate)) {
        const content = fs.readFileSync(candidate, "utf8");
        const parsed = JSON.parse(content);
        if (typeof parsed === "object" && parsed !== null) {
          return {
            isOpen: typeof parsed.isOpen === "boolean" ? parsed.isOpen : true,
            deliveryCharge: normalizeNonNegativeAmount(parsed.deliveryCharge, DEFAULT_DELIVERY_CHARGE, 5000),
            freeDeliveryAbove: normalizeNonNegativeAmount(parsed.freeDeliveryAbove, DEFAULT_FREE_DELIVERY_ABOVE, 100000),
            updatedAt: parsed.updatedAt || new Date().toISOString(),
            updatedBy: parsed.updatedBy || "system"
          };
        }
      }
    } catch (e) {
      console.warn("[ShopController] Error reading shop status file:", e);
    }
  }
  return {
    isOpen: true,
    deliveryCharge: DEFAULT_DELIVERY_CHARGE,
    freeDeliveryAbove: DEFAULT_FREE_DELIVERY_ABOVE,
    updatedAt: new Date().toISOString(),
    updatedBy: "system"
  };
}

// Cache shop settings in memory & disk for lightning-fast, zero-permission-error responses
let shopStatusCache: ShopSettingsCache = loadStatusFromDisk();
let lastFirestoreHydrateAt = 0;

function saveStatusToDisk() {
  try {
    fs.writeFileSync(getStatusFilePath(), JSON.stringify(shopStatusCache, null, 2), "utf8");
  } catch (err) {
    console.warn("[ShopController] Failed to write shop status to disk:", err);
  }
}

function parseFirestoreNumberField(field: any): number | undefined {
  if (!field || typeof field !== "object") return undefined;
  if (typeof field.doubleValue === "number" && Number.isFinite(field.doubleValue)) {
    return field.doubleValue;
  }
  if (field.integerValue !== undefined) {
    const parsed = Number(field.integerValue);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

async function hydrateShopSettingsFromFirestore(): Promise<void> {
  const now = Date.now();
  if (now - lastFirestoreHydrateAt < 15000) return;
  lastFirestoreHydrateAt = now;

  // 1. Try Firebase Admin SDK if credentials are available
  if (hasAdminServiceAccountCredentials()) {
    const app = getFirebaseAdmin();
    if (app) {
      try {
        const snap = await getFirestore(app).collection("shopSettings").doc("store").get();
        if (snap.exists) {
          const data = snap.data() || {};
          shopStatusCache = {
            isOpen: typeof data.isOpen === "boolean" ? data.isOpen : shopStatusCache.isOpen,
            deliveryCharge: normalizeNonNegativeAmount(data.deliveryCharge, shopStatusCache.deliveryCharge, 5000),
            freeDeliveryAbove: normalizeNonNegativeAmount(data.freeDeliveryAbove, shopStatusCache.freeDeliveryAbove, 100000),
            updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : shopStatusCache.updatedAt,
            updatedBy: typeof data.updatedBy === "string" ? data.updatedBy : shopStatusCache.updatedBy
          };
          saveStatusToDisk();
          return;
        }
      } catch {
        // Fallback to public REST read below
      }
    }
  }

  // 2. Fallback to public Firestore REST read (shopSettings has allow read: if true)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(`${FIRESTORE_REST_BASE}/shopSettings/store?key=${FIREBASE_WEB_API_KEY}`, {
      signal: controller.signal
    });
    clearTimeout(timer);

    if (res.ok) {
      const docJson = (await res.json()) as any;
      const fields = docJson?.fields || {};
      const nextIsOpen =
        typeof fields?.isOpen?.booleanValue === "boolean"
          ? fields.isOpen.booleanValue
          : shopStatusCache.isOpen;
      const parsedCharge = parseFirestoreNumberField(fields?.deliveryCharge);
      const parsedFreeAbove = parseFirestoreNumberField(fields?.freeDeliveryAbove);

      shopStatusCache = {
        isOpen: nextIsOpen,
        deliveryCharge: normalizeNonNegativeAmount(parsedCharge, shopStatusCache.deliveryCharge, 5000),
        freeDeliveryAbove: normalizeNonNegativeAmount(parsedFreeAbove, shopStatusCache.freeDeliveryAbove, 100000),
        updatedAt: fields?.updatedAt?.timestampValue || fields?.updatedAt?.stringValue || shopStatusCache.updatedAt,
        updatedBy: fields?.updatedBy?.stringValue || shopStatusCache.updatedBy
      };
      saveStatusToDisk();
    }
  } catch {
    // Keep fast in-memory/disk cache on network timeout
  }
}

/**
 * Controller: Get Shop Status (Open / Closed) & Delivery Charge Settings
 * Document: shopSettings/store
 */
export async function getShopStatusController(_req: Request, res: Response): Promise<void> {
  await hydrateShopSettingsFromFirestore();
  res.status(200).json({
    success: true,
    shopName: "Zypsomart",
    isOpen: shopStatusCache.isOpen,
    statusText: shopStatusCache.isOpen ? "OPEN" : "CLOSED",
    deliveryCharge: shopStatusCache.deliveryCharge,
    freeDeliveryAbove: shopStatusCache.freeDeliveryAbove,
    updatedAt: shopStatusCache.updatedAt,
    updatedBy: shopStatusCache.updatedBy
  });
}

/**
 * Controller: Get Delivery Charge Settings (Public Storefront & Admin)
 * Document: shopSettings/store
 */
export async function getDeliveryChargeController(_req: Request, res: Response): Promise<void> {
  await hydrateShopSettingsFromFirestore();
  res.status(200).json({
    success: true,
    deliveryCharge: shopStatusCache.deliveryCharge,
    freeDeliveryAbove: shopStatusCache.freeDeliveryAbove,
    updatedAt: shopStatusCache.updatedAt,
    updatedBy: shopStatusCache.updatedBy
  });
}

/**
 * Controller: Update Shop Status (Admin Open / Close)
 * Document: shopSettings/store
 */
export async function updateShopStatusController(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  try {
    const { isOpen } = req.body;
    if (typeof isOpen !== "boolean") {
      res.status(400).json({ success: false, error: "Missing or invalid 'isOpen' boolean parameter" });
      return;
    }

    const now = new Date().toISOString();
    const adminUser = req.adminUser?.email || "admin@zypsomart.com";

    // Update in-memory cache and save to disk immediately (preserving delivery settings)
    shopStatusCache = {
      ...shopStatusCache,
      isOpen,
      updatedAt: now,
      updatedBy: adminUser
    };
    lastFirestoreHydrateAt = Date.now();
    saveStatusToDisk();

    // Attempt Firebase Admin SDK write if credentials are available
    if (hasAdminServiceAccountCredentials()) {
      const app = getFirebaseAdmin();
      if (app) {
        try {
          await getFirestore(app).collection("shopSettings").doc("store").set(
            {
              isOpen,
              updatedAt: now,
              updatedBy: adminUser
            },
            { merge: true }
          );
        } catch {}
      }
    }

    // Attempt Firestore REST endpoint gracefully using admin bearer token
    const url = `${FIRESTORE_REST_BASE}/shopSettings/store?updateMask.fieldPaths=isOpen&updateMask.fieldPaths=updatedAt&updateMask.fieldPaths=updatedBy&key=${FIREBASE_WEB_API_KEY}`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (req.headers.authorization) {
      headers["Authorization"] = req.headers.authorization;
    }

    const body = {
      fields: {
        isOpen: { booleanValue: isOpen },
        updatedAt: { timestampValue: now },
        updatedBy: { stringValue: adminUser }
      }
    };

    fetch(url, {
      method: "PATCH",
      headers,
      body: JSON.stringify(body)
    }).catch((err) => {
      console.warn("[ShopController] Firestore REST patch notice:", err?.message || err);
    });

    console.log(`[ShopController] Shop status updated to: ${isOpen ? "🟢 OPEN" : "🔴 CLOSED"} by ${adminUser}`);

    res.status(200).json({
      success: true,
      isOpen,
      statusText: isOpen ? "OPEN" : "CLOSED",
      deliveryCharge: shopStatusCache.deliveryCharge,
      freeDeliveryAbove: shopStatusCache.freeDeliveryAbove,
      message: `Shop status changed to ${isOpen ? "OPEN" : "CLOSED"}.`,
      updatedAt: now,
      updatedBy: adminUser
    });
  } catch (error: any) {
    console.error("[ShopController] Error updating shop status:", error);
    res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * Controller: Update Delivery Charge & Free Delivery Threshold (Admin Only)
 * Document: shopSettings/store
 */
export async function updateDeliveryChargeController(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  try {
    const rawCharge = req.body?.deliveryCharge;
    if (rawCharge === undefined || rawCharge === null || rawCharge === "") {
      res.status(400).json({ success: false, error: "Please enter a valid delivery charge amount (0 or higher)." });
      return;
    }

    const parsedCharge = typeof rawCharge === "string" ? Number(rawCharge.trim()) : rawCharge;
    if (typeof parsedCharge !== "number" || !Number.isFinite(parsedCharge) || parsedCharge < 0 || parsedCharge > 5000) {
      res.status(400).json({
        success: false,
        error: "Delivery charge must be a valid number between ₹0 and ₹5,000."
      });
      return;
    }

    let nextFreeAbove = shopStatusCache.freeDeliveryAbove;
    const rawFreeAbove = req.body?.freeDeliveryAbove;
    if (rawFreeAbove !== undefined) {
      if (rawFreeAbove === null || rawFreeAbove === "") {
        res.status(400).json({ success: false, error: "Free delivery threshold must be a valid number (use 0 to disable)." });
        return;
      }
      const parsedFreeAbove = typeof rawFreeAbove === "string" ? Number(rawFreeAbove.trim()) : rawFreeAbove;
      if (typeof parsedFreeAbove !== "number" || !Number.isFinite(parsedFreeAbove) || parsedFreeAbove < 0 || parsedFreeAbove > 100000) {
        res.status(400).json({
          success: false,
          error: "Free delivery threshold must be a valid number between ₹0 and ₹1,00,000."
        });
        return;
      }
      nextFreeAbove = Math.round(parsedFreeAbove * 100) / 100;
    }

    const nextCharge = Math.round(parsedCharge * 100) / 100;
    const now = new Date().toISOString();
    const adminUser = req.adminUser?.email || "admin@zypsomart.com";

    shopStatusCache = {
      ...shopStatusCache,
      deliveryCharge: nextCharge,
      freeDeliveryAbove: nextFreeAbove,
      updatedAt: now,
      updatedBy: adminUser
    };
    lastFirestoreHydrateAt = Date.now();
    saveStatusToDisk();

    // Persist via Firebase Admin SDK when credentials exist
    if (hasAdminServiceAccountCredentials()) {
      const app = getFirebaseAdmin();
      if (app) {
        try {
          await getFirestore(app).collection("shopSettings").doc("store").set(
            {
              deliveryCharge: nextCharge,
              freeDeliveryAbove: nextFreeAbove,
              updatedAt: now,
              updatedBy: adminUser
            },
            { merge: true }
          );
        } catch {}
      }
    }

    // Persist via Firestore REST PATCH using admin's verified Firebase ID token
    const url =
      `${FIRESTORE_REST_BASE}/shopSettings/store` +
      `?updateMask.fieldPaths=deliveryCharge` +
      `&updateMask.fieldPaths=freeDeliveryAbove` +
      `&updateMask.fieldPaths=updatedAt` +
      `&updateMask.fieldPaths=updatedBy` +
      `&key=${FIREBASE_WEB_API_KEY}`;

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (req.headers.authorization) {
      headers["Authorization"] = req.headers.authorization;
    }

    const body = {
      fields: {
        deliveryCharge: { doubleValue: nextCharge },
        freeDeliveryAbove: { doubleValue: nextFreeAbove },
        updatedAt: { timestampValue: now },
        updatedBy: { stringValue: adminUser }
      }
    };

    fetch(url, {
      method: "PATCH",
      headers,
      body: JSON.stringify(body)
    }).catch((err) => {
      console.warn("[ShopController] Firestore REST delivery charge patch notice:", err?.message || err);
    });

    console.log(
      `[ShopController] Delivery charge updated to ₹${nextCharge} (Free above: ₹${nextFreeAbove}) by ${adminUser}`
    );

    res.status(200).json({
      success: true,
      deliveryCharge: nextCharge,
      freeDeliveryAbove: nextFreeAbove,
      message:
        nextCharge === 0
          ? "Delivery charge set to FREE (₹0)."
          : `Delivery charge updated to ₹${nextCharge}.`,
      updatedAt: now,
      updatedBy: adminUser
    });
  } catch (error: any) {
    console.error("[ShopController] Error updating delivery charge:", error);
    res.status(500).json({ success: false, error: "Failed to update delivery charge." });
  }
}
