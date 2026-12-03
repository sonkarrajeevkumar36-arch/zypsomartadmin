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

// Load persistent shop status from disk
function loadStatusFromDisk() {
  for (const candidate of [path.join(getSafeDataDir(), "shop_status.json"), ROOT_STATUS_FILE]) {
    try {
      if (fs.existsSync(candidate)) {
        const content = fs.readFileSync(candidate, "utf8");
        const parsed = JSON.parse(content);
        if (typeof parsed.isOpen === "boolean") {
          return {
            isOpen: parsed.isOpen,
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
    updatedAt: new Date().toISOString(),
    updatedBy: "system"
  };
}

// Cache shop status in memory & disk for lightning-fast, zero-permission-error responses
let shopStatusCache = loadStatusFromDisk();

function saveStatusToDisk() {
  try {
    fs.writeFileSync(getStatusFilePath(), JSON.stringify(shopStatusCache, null, 2), "utf8");
  } catch (err) {
    console.warn("[ShopController] Failed to write shop status to disk:", err);
  }
}

/**
 * Controller: Get Shop Status (Open / Closed)
 * Document: shopSettings/store
 */
export async function getShopStatusController(req: Request, res: Response): Promise<void> {
  res.status(200).json({
    success: true,
    shopName: "Zypsomart",
    isOpen: shopStatusCache.isOpen,
    statusText: shopStatusCache.isOpen ? "OPEN" : "CLOSED",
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

    // Update in-memory cache and save to disk immediately
    shopStatusCache = {
      isOpen,
      updatedAt: now,
      updatedBy: adminUser
    };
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
      message: `Shop status changed to ${isOpen ? "OPEN" : "CLOSED"}.`,
      updatedAt: now,
      updatedBy: adminUser
    });
  } catch (error: any) {
    console.error("[ShopController] Error updating shop status:", error);
    res.status(500).json({ success: false, error: error.message });
  }
}
