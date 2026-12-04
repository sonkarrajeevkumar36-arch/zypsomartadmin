import { getFirestore } from "firebase-admin/firestore";
import {
  dispatchNewOrderAlarm,
  hasOrderBeenAlerted
} from "./fcmController.js";
import {
  FIRESTORE_REST_BASE,
  FIREBASE_WEB_API_KEY,
  getFirebaseAdmin,
  hasAdminServiceAccountCredentials
} from "./firebaseAdmin.js";

// Keep track of observed order IDs so we only alert for new orders
const observedOrderIds = new Set<string>();
let isInitialized = false;
let pollingInterval: NodeJS.Timeout | null = null;
let firestoreUnsubscribe: (() => void) | null = null;

/**
 * Format helpers
 */
function extractTotal(fields: Record<string, any>): number {
  if (!fields) return 0;
  if (fields.total?.doubleValue !== undefined) return fields.total.doubleValue;
  if (fields.total?.integerValue !== undefined) return Number(fields.total.integerValue);
  if (fields.total?.stringValue) return parseFloat(fields.total.stringValue) || 0;
  if (fields.orderTotal?.doubleValue !== undefined) return fields.orderTotal.doubleValue;
  return 0;
}

function extractCustomerName(fields: Record<string, any>): string {
  if (!fields) return "Customer";
  if (fields.customerName?.stringValue) return fields.customerName.stringValue;
  if (fields.name?.stringValue) return fields.name.stringValue;
  if (fields.customer?.mapValue?.fields?.name?.stringValue) {
    return fields.customer.mapValue.fields.name.stringValue;
  }
  return "Customer";
}

function extractStatus(fields: Record<string, any>): string {
  if (!fields) return "pending";
  return (fields.status?.stringValue || fields.orderStatus?.stringValue || "pending").toLowerCase();
}

let restPermissionDenied = false;

/**
 * Seed existing orders into memory on server boot so we NEVER blast alerts for historical orders
 */
async function seedExistingOrders(): Promise<void> {
  try {
    if (hasAdminServiceAccountCredentials()) {
      const app = getFirebaseAdmin();
      if (app) {
        const snap = await getFirestore(app).collection("orders").limit(200).get();
        snap.docs.forEach((d) => observedOrderIds.add(d.id));
        console.log(`[Order Watcher] Seeded ${observedOrderIds.size} existing orders via Admin SDK.`);
        return;
      }
    }

    const url = `${FIRESTORE_REST_BASE}/orders?key=${FIREBASE_WEB_API_KEY}&pageSize=100`;
    const response = await fetch(url);
    if (response.status === 401 || response.status === 403) {
      restPermissionDenied = true;
      return;
    }
    if (!response.ok) return;

    const data = await response.json();
    const documents = data.documents || [];

    for (const doc of documents) {
      const nameParts = (doc.name || "").split("/");
      const orderId = nameParts[nameParts.length - 1];
      if (orderId) {
        observedOrderIds.add(orderId);
      }
    }
    console.log(`[Order Watcher] Seeded ${observedOrderIds.size} existing orders into memory.`);
  } catch (err) {
    console.warn("[Order Watcher] Error seeding existing orders:", err);
  } finally {
    isInitialized = true;
  }
}

/**
 * Process a potentially new order document
 */
async function processOrderCandidate(
  orderId: string,
  customerName: string,
  total: number,
  status: string
) {
  if (!orderId) return;

  // If this order is already known from server boot, skip
  if (observedOrderIds.has(orderId)) {
    return;
  }

  // Mark as observed immediately (bounded to most recent 10,000 to prevent unbounded memory growth)
  if (observedOrderIds.size > 10000) {
    const oldest = observedOrderIds.values().next().value;
    if (oldest) observedOrderIds.delete(oldest);
  }
  observedOrderIds.add(orderId);

  // We only alert for new/pending orders (not delivered or cancelled)
  const isAlertableStatus =
    status === "pending" ||
    status === "new" ||
    status === "order_placed" ||
    status === "placed";

  if (!isAlertableStatus) {
    return;
  }

  // Check duplicate protection in Firestore adminAlerts collection
  const alreadyAlerted = await hasOrderBeenAlerted(orderId);
  if (alreadyAlerted) {
    return;
  }

  console.log(`[Order Watcher] 🚨 NEW ORDER DETECTED: #${orderId} from ${customerName} (₹${total}). Dispatching FCM alarm to all admin devices!`);

  try {
    await dispatchNewOrderAlarm(orderId, {
      customerName,
      total
    });
  } catch (err) {
    console.error(`[Order Watcher] Failed to dispatch alarm for #${orderId}:`, err);
  }
}

/**
 * Fallback REST poll only when Admin SDK real-time listener is unavailable
 */
async function checkRecentOrdersViaREST() {
  if (!isInitialized || firestoreUnsubscribe || restPermissionDenied) return;

  try {
    const url = `${FIRESTORE_REST_BASE}/orders?key=${FIREBASE_WEB_API_KEY}&pageSize=20`;
    const response = await fetch(url);
    if (response.status === 401 || response.status === 403) {
      restPermissionDenied = true;
      if (pollingInterval) {
        clearInterval(pollingInterval);
        pollingInterval = null;
      }
      return;
    }
    if (!response.ok) return;

    const data = await response.json();
    const documents = data.documents || [];

    for (const doc of documents) {
      const nameParts = (doc.name || "").split("/");
      const orderId = nameParts[nameParts.length - 1];
      if (!orderId) continue;

      const fields = doc.fields || {};
      const status = extractStatus(fields);
      const customerName = extractCustomerName(fields);
      const total = extractTotal(fields);

      await processOrderCandidate(orderId, customerName, total, status);
    }
  } catch {
    // Non-blocking background log
  }
}

/**
 * Start real-time Firestore Admin listener if Admin Service Account credentials are active.
 * If running in standard API-key mode, cleanly bypasses gRPC to avoid permission errors.
 */
function attachAdminFirestoreListener(): boolean {
  if (!hasAdminServiceAccountCredentials()) {
    return false;
  }

  try {
    const app = getFirebaseAdmin();
    if (!app) return false;

    const db = getFirestore(app);
    console.log("[Order Watcher] Attaching real-time Firestore Admin SDK onSnapshot listener...");

    firestoreUnsubscribe = db.collection("orders").onSnapshot(
      (snapshot) => {
        if (!isInitialized) return;

        snapshot.docChanges().forEach(async (change) => {
          if (change.type === "added" || change.type === "modified") {
            const doc = change.doc;
            const orderId = doc.id;
            const data = doc.data();
            const status = (data.status || data.orderStatus || "pending").toLowerCase();
            const customerName =
              data.customerName || data.name || data.customer?.name || "Customer";
            const total = Number(data.total || data.orderTotal || 0);

            await processOrderCandidate(orderId, customerName, total, status);
          }
        });
      },
      () => {
        if (firestoreUnsubscribe) {
          firestoreUnsubscribe();
          firestoreUnsubscribe = null;
        }
        console.log("[Order Watcher] Admin onSnapshot unsubscribed.");
      }
    );

    return true;
  } catch {
    return false;
  }
}

/**
 * Start the background Order Watcher service
 */
export async function startServerOrderWatcher() {
  console.log("[Order Watcher] Initializing Server-side New Order Alarm Service...");

  await seedExistingOrders();
  const hasRealtime = attachAdminFirestoreListener();

  if (!hasRealtime && !restPermissionDenied && !pollingInterval) {
    pollingInterval = setInterval(checkRecentOrdersViaREST, 15000);
  }

  console.log("[Order Watcher] Active! Monitoring for new orders 24/7.");
}

export function stopServerOrderWatcher() {
  if (pollingInterval) {
    clearInterval(pollingInterval);
    pollingInterval = null;
  }
  if (firestoreUnsubscribe) {
    firestoreUnsubscribe();
    firestoreUnsubscribe = null;
  }
}
