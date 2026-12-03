import { Request, Response } from "express";
import { getFirestore } from "firebase-admin/firestore";
import {
  FIRESTORE_REST_BASE,
  FIREBASE_WEB_API_KEY,
  getFirebaseAdmin,
  hasAdminServiceAccountCredentials
} from "./firebaseAdmin.js";

// Valid order statuses
export const VALID_STATUSES = [
  "pending",
  "accepted",
  "packaging",
  "on_the_way",
  "delivered",
  "cancelled",
  "return_requested",
  "return_approved",
  "return_rejected"
] as const;

export type OrderStatus = (typeof VALID_STATUSES)[number];

// Normalize status string to canonical form
export function normalizeStatus(rawStatus: any): OrderStatus | null {
  if (!rawStatus || typeof rawStatus !== "string") return null;
  const s = rawStatus.trim().toLowerCase().replace(/[\s-]+/g, "_");

  if (s === "pending") return "pending";
  if (s === "accepted" || s === "accept") return "accepted";
  if (
    s === "packaging" ||
    s === "packing" ||
    s === "packed" ||
    s === "preparing" ||
    s === "in_packaging"
  ) {
    return "packaging";
  }
  if (
    s === "on_the_way" ||
    s === "ontheway" ||
    s === "out_for_delivery" ||
    s === "outfordelivery" ||
    s === "dispatched" ||
    s === "in_transit"
  ) {
    return "on_the_way";
  }
  if (s === "delivered" || s === "deliver" || s === "completed") return "delivered";
  if (s === "cancelled" || s === "cancel" || s === "canceled") return "cancelled";
  if (
    s === "return_requested" ||
    s === "return_request" ||
    s === "returnrequested" ||
    s === "return" ||
    s === "returned" ||
    s === "return_pending" ||
    s === "return_initiated"
  ) {
    return "return_requested";
  }
  if (
    s === "return_approved" ||
    s === "returnapproved" ||
    s === "approved_return" ||
    s === "approved"
  ) {
    return "return_approved";
  }
  if (
    s === "return_rejected" ||
    s === "returnrejected" ||
    s === "rejected_return" ||
    s === "rejected"
  ) {
    return "return_rejected";
  }

  return null;
}

// Allowed state transitions map
export const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ["accepted", "cancelled"],
  accepted: ["packaging", "on_the_way", "delivered", "cancelled"],
  packaging: ["on_the_way", "delivered", "cancelled"],
  on_the_way: ["delivered", "cancelled"],
  delivered: ["return_requested", "cancelled"],
  return_requested: ["return_approved", "return_rejected", "cancelled"],
  return_approved: ["return_approved", "return_rejected"],
  return_rejected: ["return_rejected", "return_approved"],
  cancelled: ["cancelled", "pending"]
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Convert Firestore fields format to simple JS object
function parseFirestoreFields(fields: Record<string, any> = {}): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, val] of Object.entries(fields)) {
    if (val.stringValue !== undefined) result[key] = val.stringValue;
    else if (val.integerValue !== undefined) result[key] = Number(val.integerValue);
    else if (val.doubleValue !== undefined) result[key] = Number(val.doubleValue);
    else if (val.booleanValue !== undefined) result[key] = val.booleanValue;
    else if (val.timestampValue !== undefined) result[key] = val.timestampValue;
    else if (val.nullValue !== undefined) result[key] = null;
    else if (val.mapValue !== undefined) result[key] = parseFirestoreFields(val.mapValue.fields);
    else if (val.arrayValue !== undefined) {
      result[key] = (val.arrayValue.values || []).map((item: any) => {
        if (item.stringValue !== undefined) return item.stringValue;
        if (item.integerValue !== undefined) return Number(item.integerValue);
        if (item.doubleValue !== undefined) return Number(item.doubleValue);
        if (item.booleanValue !== undefined) return item.booleanValue;
        if (item.mapValue !== undefined) return parseFirestoreFields(item.mapValue.fields);
        return item;
      });
    } else {
      result[key] = val;
    }
  }
  return result;
}

// Fetch order via Firebase Admin SDK (preferred) or authenticated REST API
async function getFirestoreOrder(orderId: string, authToken?: string): Promise<Record<string, any> | null> {
  if (hasAdminServiceAccountCredentials()) {
    const app = getFirebaseAdmin();
    if (app) {
      const snap = await getFirestore(app).collection("orders").doc(orderId).get();
      if (!snap.exists) return null;
      return { id: snap.id, ...(snap.data() || {}) };
    }
  }

  const url = `${FIRESTORE_REST_BASE}/orders/${encodeURIComponent(orderId)}?key=${FIREBASE_WEB_API_KEY}`;
  const headers: Record<string, string> = {};
  if (authToken) {
    headers["Authorization"] = authToken;
  }

  const res = await fetch(url, { headers });
  if (res.status === 404) return null;
  if (res.status === 403) {
    throw new HttpError(403, "Firestore denied access to this order for the provided credentials.");
  }
  if (!res.ok) {
    const text = await res.text();
    throw new HttpError(res.status, `Firestore fetch failed (${res.status}): ${text}`);
  }
  const json = await res.json();
  return { id: orderId, ...parseFirestoreFields(json.fields) };
}

// Update order via Firebase Admin SDK (preferred) or authenticated REST API
async function updateFirestoreOrder(
  orderId: string,
  updateFields: Record<string, any>,
  fieldPaths: string[],
  authToken?: string
): Promise<void> {
  if (hasAdminServiceAccountCredentials()) {
    const app = getFirebaseAdmin();
    if (app) {
      await getFirestore(app).collection("orders").doc(orderId).set(updateFields, { merge: true });
      return;
    }
  }

  const maskQuery = fieldPaths.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join("&");
  const url = `${FIRESTORE_REST_BASE}/orders/${encodeURIComponent(orderId)}?${maskQuery}&key=${FIREBASE_WEB_API_KEY}`;

  const firestoreFields: Record<string, any> = {};
  for (const [key, value] of Object.entries(updateFields)) {
    if (typeof value === "string") {
      firestoreFields[key] = { stringValue: value };
    } else if (typeof value === "boolean") {
      firestoreFields[key] = { booleanValue: value };
    } else if (typeof value === "number") {
      firestoreFields[key] = Number.isInteger(value)
        ? { integerValue: value.toString() }
        : { doubleValue: value };
    } else if (value instanceof Date) {
      firestoreFields[key] = { timestampValue: value.toISOString() };
    } else if (value === null) {
      firestoreFields[key] = { nullValue: null };
    } else {
      firestoreFields[key] = { stringValue: String(value) };
    }
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (authToken) {
    headers["Authorization"] = authToken;
  }

  const res = await fetch(url, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ fields: firestoreFields })
  });

  if (!res.ok) {
    const errText = await res.text();
    if (res.status === 403) {
      throw new HttpError(403, "Firestore denied order update for the provided credentials.");
    }
    throw new HttpError(res.status, `Firestore update failed (${res.status}): ${errText}`);
  }
}

/**
 * Controller: Update order status with validation and transition checks
 */
export async function updateOrderStatusController(req: Request, res: Response): Promise<void> {
  try {
    const orderId = String(req.params.id || req.body?.orderId || req.body?.id || "").trim();
    const rawTargetStatus = req.body?.status;
    const notes = typeof req.body?.notes === "string"
      ? req.body.notes.trim().slice(0, 500)
      : typeof req.body?.reason === "string"
      ? req.body.reason.trim().slice(0, 500)
      : "";
    const force = Boolean(req.body?.force);

    if (!orderId) {
      res.status(400).json({
        success: false,
        error: "Validation failed: 'orderId' is required."
      });
      return;
    }

    if (!rawTargetStatus) {
      res.status(400).json({
        success: false,
        error: "Validation failed: 'status' is required."
      });
      return;
    }

    const targetStatus = normalizeStatus(rawTargetStatus);
    if (!targetStatus) {
      res.status(400).json({
        success: false,
        error: `Validation failed: '${rawTargetStatus}' is not a valid status. Valid statuses are: ${VALID_STATUSES.join(", ")}.`
      });
      return;
    }

    const authToken = req.headers.authorization;
    const currentData = await getFirestoreOrder(orderId, authToken);

    if (!currentData) {
      res.status(404).json({
        success: false,
        error: `Order with ID '${orderId}' not found in database.`
      });
      return;
    }

    const rawCurrentStatus =
      currentData.status || currentData.orderStatus || req.body?.currentStatus || "pending";
    const currentStatus = normalizeStatus(rawCurrentStatus) || "pending";

    if (!force) {
      if (currentStatus === targetStatus) {
        res.status(200).json({
          success: true,
          message: `Order is already in '${targetStatus}' status.`,
          orderId,
          status: targetStatus,
          previousStatus: currentStatus,
          updatedAt: currentData.updatedAt || new Date().toISOString()
        });
        return;
      }

      const allowedTransitions = ALLOWED_TRANSITIONS[currentStatus] || [];
      const isAllowed = allowedTransitions.includes(targetStatus);

      const isReturnRequest =
        currentData.type === "return" ||
        currentData.returnStatus === "requested" ||
        currentStatus === "return_requested";

      const canApproveReturn =
        (targetStatus === "return_approved" || targetStatus === "return_rejected") &&
        (isReturnRequest || currentStatus === "delivered");

      if (!isAllowed && !canApproveReturn) {
        res.status(400).json({
          success: false,
          error: `Invalid status transition: Cannot change order status from '${currentStatus}' to '${targetStatus}'. Allowed transitions from '${currentStatus}' are: ${allowedTransitions.join(", ") || "none"}.`,
          currentStatus,
          targetStatus,
          allowedTransitions
        });
        return;
      }
    }

    const now = new Date();
    const updatePayload: Record<string, any> = {
      status: targetStatus,
      orderStatus: targetStatus,
      updatedAt: now
    };
    const fieldPathsToUpdate = ["status", "orderStatus", "updatedAt"];

    if (targetStatus === "return_approved") {
      updatePayload.returnStatus = "approved";
      updatePayload.type = "return";
      updatePayload.isReturned = true;
      updatePayload.returnApprovedAt = now;
      if (notes) updatePayload.returnNotes = notes;
      fieldPathsToUpdate.push("returnStatus", "type", "isReturned", "returnApprovedAt");
      if (notes) fieldPathsToUpdate.push("returnNotes");
    } else if (targetStatus === "return_rejected") {
      updatePayload.returnStatus = "rejected";
      updatePayload.type = "return";
      updatePayload.returnRejectedAt = now;
      if (notes) updatePayload.returnRejectionReason = notes;
      fieldPathsToUpdate.push("returnStatus", "type", "returnRejectedAt");
      if (notes) fieldPathsToUpdate.push("returnRejectionReason");
    } else if (targetStatus === "return_requested") {
      updatePayload.returnStatus = "requested";
      updatePayload.type = "return";
      updatePayload.returnRequestedAt = now;
      fieldPathsToUpdate.push("returnStatus", "type", "returnRequestedAt");
    } else if (targetStatus === "accepted") {
      updatePayload.acceptedAt = now;
      updatePayload.acceptTime = now.toISOString();
      fieldPathsToUpdate.push("acceptedAt", "acceptTime");
    } else if (targetStatus === "packaging") {
      updatePayload.packagingAt = now;
      updatePayload.packedAt = now;
      updatePayload.packagingTime = now.toISOString();
      fieldPathsToUpdate.push("packagingAt", "packedAt", "packagingTime");
    } else if (targetStatus === "on_the_way") {
      updatePayload.onTheWayAt = now;
      updatePayload.dispatchedAt = now;
      updatePayload.outForDeliveryAt = now;
      updatePayload.onTheWayTime = now.toISOString();
      updatePayload.deliveryStatus = "out_for_delivery";
      fieldPathsToUpdate.push("onTheWayAt", "dispatchedAt", "outForDeliveryAt", "onTheWayTime", "deliveryStatus");
    } else if (targetStatus === "delivered") {
      updatePayload.deliveredAt = now;
      updatePayload.deliveredTime = now.toISOString();
      updatePayload.isCompleted = true;
      updatePayload.deliveryStatus = "delivered";
      fieldPathsToUpdate.push("deliveredAt", "deliveredTime", "isCompleted", "deliveryStatus");
    } else if (targetStatus === "cancelled") {
      updatePayload.cancelledAt = now;
      if (notes) updatePayload.cancelReason = notes;
      fieldPathsToUpdate.push("cancelledAt");
      if (notes) fieldPathsToUpdate.push("cancelReason");
    }

    await updateFirestoreOrder(orderId, updatePayload, fieldPathsToUpdate, authToken);

    console.log(
      `[OrderController] Successfully transitioned order ${orderId} from '${currentStatus}' to '${targetStatus}'`
    );

    res.status(200).json({
      success: true,
      message:
        targetStatus === "accepted"
          ? "Order Accepted Successfully"
          : targetStatus === "packaging"
          ? "Order Marked as Packaging"
          : targetStatus === "on_the_way"
          ? "Order Marked as On the Way (Out for Delivery)"
          : targetStatus === "delivered"
          ? "Order Marked as Delivered (Completed)"
          : targetStatus === "return_approved"
          ? "Return Request Approved Successfully"
          : targetStatus === "return_rejected"
          ? "Return Request Rejected Successfully"
          : `Order status updated to ${targetStatus.toUpperCase()}`,
      orderId,
      status: targetStatus,
      previousStatus: currentStatus,
      updatedAt: now.toISOString(),
      fieldsUpdated: fieldPathsToUpdate
    });
  } catch (error: any) {
    const status = error instanceof HttpError ? error.status : 500;
    console.error("[OrderController] Error in updateOrderStatusController:", error);
    res.status(status).json({
      success: false,
      error: error.message || "Failed to update order status"
    });
  }
}

/**
 * Controller: Get details of a single order
 */
export async function getOrderController(req: Request, res: Response): Promise<void> {
  try {
    const orderId = String(req.params.id || "").trim();
    if (!orderId) {
      res.status(400).json({ success: false, error: "Order ID is required" });
      return;
    }

    const orderData = await getFirestoreOrder(orderId, req.headers.authorization);
    if (!orderData) {
      res.status(404).json({ success: false, error: "Order not found" });
      return;
    }

    res.status(200).json({
      success: true,
      order: orderData
    });
  } catch (error: any) {
    const status = error instanceof HttpError ? error.status : 500;
    console.error(`[OrderController] Error getting order ${req.params.id}:`, error);
    res.status(status).json({ success: false, error: error.message });
  }
}

/**
 * Controller: Get list of orders
 */
export async function listOrdersController(req: Request, res: Response): Promise<void> {
  try {
    const statusFilter = req.query.status as string | undefined;
    let orders: any[] = [];

    if (hasAdminServiceAccountCredentials()) {
      const app = getFirebaseAdmin();
      if (app) {
        const snap = await getFirestore(app).collection("orders").limit(250).get();
        orders = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      }
    } else {
      const url = `${FIRESTORE_REST_BASE}/orders?pageSize=250&key=${FIREBASE_WEB_API_KEY}`;
      const headers: Record<string, string> = {};
      if (req.headers.authorization) {
        headers["Authorization"] = req.headers.authorization;
      }

      const response = await fetch(url, { headers });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        const errStatus = response.status === 403 ? 403 : response.status;
        res.status(errStatus).json({
          success: false,
          error:
            response.status === 403
              ? "Firestore denied orders listing for this account."
              : `Failed to list orders (${response.status}): ${text}`
        });
        return;
      }
      const data = await response.json();
      const documents = data.documents || [];

      orders = documents.map((doc: any) => {
        const parts = (doc.name || "").split("/");
        const id = parts[parts.length - 1];
        const parsed = parseFirestoreFields(doc.fields);
        return { id, ...parsed };
      });
    }

    if (statusFilter) {
      const normalizedFilter = normalizeStatus(statusFilter);
      if (normalizedFilter) {
        orders = orders.filter((o: any) => normalizeStatus(o.status) === normalizedFilter);
      }
    }

    res.status(200).json({
      success: true,
      count: orders.length,
      orders
    });
  } catch (error: any) {
    const status = error instanceof HttpError ? error.status : 500;
    console.error("[OrderController] Error listing orders:", error);
    res.status(status).json({ success: false, error: error.message });
  }
}

/**
 * Controller: Delete an order permanently (Admin only)
 */
export async function deleteOrderController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || "").trim();
  if (!id) {
    res.status(400).json({ success: false, error: "Missing order ID" });
    return;
  }

  try {
    if (hasAdminServiceAccountCredentials()) {
      const app = getFirebaseAdmin();
      if (app) {
        await getFirestore(app).collection("orders").doc(id).delete();
      }
    } else {
      const url = `${FIRESTORE_REST_BASE}/orders/${encodeURIComponent(id)}?key=${FIREBASE_WEB_API_KEY}`;
      const headers: Record<string, string> = {};
      if (req.headers.authorization) {
        headers["Authorization"] = req.headers.authorization;
      }

      const delRes = await fetch(url, {
        method: "DELETE",
        headers
      });
      if (!delRes.ok && delRes.status !== 404) {
        throw new HttpError(
          delRes.status === 403 ? 403 : delRes.status,
          `Failed to delete order (${delRes.status})`
        );
      }
    }

    console.log(`[OrderController] Order #${id} deleted by admin.`);

    res.status(200).json({
      success: true,
      message: `Order #${id} deleted successfully.`,
      orderId: id
    });
  } catch (error: any) {
    const status = error instanceof HttpError ? error.status : 500;
    console.error(`[OrderController] Error deleting order ${id}:`, error);
    res.status(status).json({ success: false, error: error.message });
  }
}

/**
 * Controller: Update internal admin notes for an order without altering status
 */
export async function updateOrderNotesController(req: Request, res: Response): Promise<void> {
  try {
    const orderId = String(req.params.id || req.body?.orderId || req.body?.id || "").trim();
    const internalNotes =
      typeof req.body?.internalNotes === "string"
        ? req.body.internalNotes.trim().slice(0, 1000)
        : "";

    if (!orderId) {
      res.status(400).json({ success: false, error: "Missing order ID" });
      return;
    }

    const now = new Date();
    await updateFirestoreOrder(
      orderId,
      {
        internalNotes,
        adminNotes: internalNotes,
        updatedAt: now
      },
      ["internalNotes", "adminNotes", "updatedAt"],
      req.headers.authorization
    );

    res.status(200).json({
      success: true,
      message: "Internal notes saved successfully",
      orderId,
      internalNotes
    });
  } catch (error: any) {
    const status = error instanceof HttpError ? error.status : 500;
    console.error("[OrderController] Error updating internal notes:", error);
    res.status(status).json({ success: false, error: error.message });
  }
}
