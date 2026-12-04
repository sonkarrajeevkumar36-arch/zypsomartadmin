import express, { Express, NextFunction, Request, Response } from "express";
import {
  updateOrderStatusController,
  updateOrderNotesController,
  getOrderController,
  listOrdersController,
  deleteOrderController
} from "./orderController.js";
import {
  getShopStatusController,
  updateShopStatusController
} from "./shopController.js";
import {
  registerDeviceTokenController,
  unregisterDeviceTokenController,
  testAlarmController,
  dispatchNewOrderAlarmController,
  getAlarmStatusController,
  testNotificationController,
  configureServiceAccountController
} from "./fcmController.js";
import {
  listProductsController,
  createProductController,
  updateProductController,
  deleteProductController,
  setProductOfferController,
  removeProductOfferController,
  listCategoriesController,
  addCategoryController,
  updateCategoryController,
  deleteCategoryController
} from "./productController.js";
import {
  requireFirebaseAdminUser,
  requireAdminAuth,
  getAdminSessionController,
  verifyAdminPinController,
  logoutAdminSessionController,
  loginRateLimitController
} from "./adminAuth.js";
import {
  listPushCustomersController,
  listPushProductsController,
  sendPushNotificationController,
  getPushHistoryController,
  registerCustomerFcmTokenController,
  unregisterCustomerFcmTokenController
} from "./pushNotificationController.js";

export function createApiApp(): Express {
  const app = express();

  app.disable("x-powered-by");

  // Baseline security headers compatible with preview iframes
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  // Body parser middlewares (8MB limit supports compressed client-side image uploads)
  app.use(express.json({ limit: "8mb" }));
  app.use(express.urlencoded({ extended: true, limit: "8mb" }));

  // Request logging middleware
  app.use((req, _res, next) => {
    if (req.path.startsWith("/api")) {
      console.log(`[API] ${req.method} ${req.path}`);
    }
    next();
  });

  // Health check endpoint (public)
  app.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      uptime: process.uptime(),
      timestamp: new Date().toISOString()
    });
  });

  // Strict Admin Authentication & Security PIN Endpoints
  app.post("/api/admin/auth/login-status", loginRateLimitController);
  app.get("/api/admin/auth/session", requireFirebaseAdminUser, getAdminSessionController);
  app.post("/api/admin/auth/verify-pin", requireFirebaseAdminUser, verifyAdminPinController);
  app.post("/api/admin/auth/logout", logoutAdminSessionController);

  // Public Storefront Catalog & Shop Status Read Endpoints
  app.get("/api/products", listProductsController);
  app.get("/api/categories", listCategoriesController);
  app.get("/api/shop/status", getShopStatusController);

  // Authenticated Customer FCM Token Registration (strictly verifies Firebase ID token UID)
  app.post("/api/customer/fcm-token", registerCustomerFcmTokenController);
  app.delete("/api/customer/fcm-token", unregisterCustomerFcmTokenController);

  // Protected Admin Product CRUD & Offer Management API
  app.post("/api/products", requireAdminAuth, createProductController);
  app.put("/api/products/:id", requireAdminAuth, updateProductController);
  app.patch("/api/products/:id", requireAdminAuth, updateProductController);
  app.delete("/api/products/:id", requireAdminAuth, deleteProductController);
  app.post("/api/products/:id/offer", requireAdminAuth, setProductOfferController);
  app.delete("/api/products/:id/offer", requireAdminAuth, removeProductOfferController);

  // Protected Admin Category Management API
  app.post("/api/categories", requireAdminAuth, addCategoryController);
  app.put("/api/categories/:id", requireAdminAuth, updateCategoryController);
  app.patch("/api/categories/:id", requireAdminAuth, updateCategoryController);
  app.delete("/api/categories/:id", requireAdminAuth, deleteCategoryController);

  // Protected Admin Shop Status Mutations
  app.post("/api/shop/status", requireAdminAuth, updateShopStatusController);
  app.put("/api/shop/status", requireAdminAuth, updateShopStatusController);

  // Protected Admin Order Status & Notes Management API
  app.post("/api/orders/:id/status", requireAdminAuth, updateOrderStatusController);
  app.patch("/api/orders/:id/status", requireAdminAuth, updateOrderStatusController);
  app.post("/api/orders/status", requireAdminAuth, updateOrderStatusController);
  app.delete("/api/orders/:id", requireAdminAuth, deleteOrderController);
  app.post("/api/orders/:id/notes", requireAdminAuth, updateOrderNotesController);
  app.patch("/api/orders/:id/notes", requireAdminAuth, updateOrderNotesController);
  app.get("/api/orders/:id", requireAdminAuth, getOrderController);
  app.get("/api/orders", requireAdminAuth, listOrdersController);

  // Protected FCM Admin Alarm Endpoints
  app.post("/api/admin/fcm-token", requireAdminAuth, registerDeviceTokenController);
  app.delete("/api/admin/fcm-token", requireAdminAuth, unregisterDeviceTokenController);
  app.post("/api/admin/test-alarm", requireAdminAuth, testAlarmController);
  app.post("/api/admin/test-notification", requireAdminAuth, testNotificationController);
  app.post("/api/admin/service-account", requireAdminAuth, configureServiceAccountController);
  app.post("/api/admin/dispatch-alarm", requireAdminAuth, dispatchNewOrderAlarmController);
  app.get("/api/admin/alarm-status", requireAdminAuth, getAlarmStatusController);

  // Protected Customer Push Notification Management Endpoints (FCM HTTP v1 via Firebase Admin SDK)
  app.get("/api/admin/push/customers", requireAdminAuth, listPushCustomersController);
  app.get("/api/admin/push/products", requireAdminAuth, listPushProductsController);
  app.post("/api/admin/push/send", requireAdminAuth, sendPushNotificationController);
  app.get("/api/admin/push/history", requireAdminAuth, getPushHistoryController);

  // Ensure unknown /api/* routes return JSON 404 rather than SPA HTML
  app.all("/api/*", (_req, res) => {
    res.status(404).json({
      success: false,
      error: "API endpoint not found."
    });
  });

  // Safe error handler for serverless & standalone Express usage
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[API] Unhandled request error:", err?.message || err);
    if (res.headersSent) return;
    res.status(err?.status || 500).json({
      success: false,
      error: "An unexpected server error occurred."
    });
  });

  return app;
}
