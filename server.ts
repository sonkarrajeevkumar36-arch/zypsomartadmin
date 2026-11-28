import express from "express";
import http from "http";
import path from "path";
import { createServer as createViteServer } from "vite";
import {
  updateOrderStatusController,
  updateOrderNotesController,
  getOrderController,
  listOrdersController,
  deleteOrderController
} from "./server/orderController.js";
import {
  getShopStatusController,
  updateShopStatusController
} from "./server/shopController.js";
import {
  registerDeviceTokenController,
  unregisterDeviceTokenController,
  testAlarmController,
  dispatchNewOrderAlarmController,
  getAlarmStatusController,
  testNotificationController,
  configureServiceAccountController
} from "./server/fcmController.js";
import { startServerOrderWatcher } from "./server/orderWatcher.js";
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
} from "./server/productController.js";

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  const PORT = 3000;

  // Body parser middlewares (8MB limit supports compressed client-side image uploads)
  app.use(express.json({ limit: "8mb" }));
  app.use(express.urlencoded({ extended: true, limit: "8mb" }));

  // Request logging middleware
  app.use((req, res, next) => {
    if (req.path.startsWith("/api")) {
      console.log(`[API] ${req.method} ${req.path}`);
    }
    next();
  });

  // Health check endpoint
  app.get("/api/health", (req, res) => {
    res.json({
      status: "ok",
      uptime: process.uptime(),
      timestamp: new Date().toISOString()
    });
  });

  // Product CRUD & Offer Management API
  app.get("/api/products", listProductsController);
  app.post("/api/products", createProductController);
  app.put("/api/products/:id", updateProductController);
  app.patch("/api/products/:id", updateProductController);
  app.delete("/api/products/:id", deleteProductController);
  app.post("/api/products/:id/offer", setProductOfferController);
  app.delete("/api/products/:id/offer", removeProductOfferController);

  // Category API with image support and fallback presets
  app.get("/api/categories", listCategoriesController);
  app.post("/api/categories", addCategoryController);
  app.put("/api/categories/:id", updateCategoryController);
  app.patch("/api/categories/:id", updateCategoryController);
  app.delete("/api/categories/:id", deleteCategoryController);

  // Shop Open / Closed Status API (for Admin & Customer Apps)
  app.get("/api/shop/status", getShopStatusController);
  app.post("/api/shop/status", updateShopStatusController);
  app.put("/api/shop/status", updateShopStatusController);

  // Order status transition API endpoints with validation
  app.post("/api/orders/:id/status", updateOrderStatusController);
  app.patch("/api/orders/:id/status", updateOrderStatusController);
  app.post("/api/orders/status", updateOrderStatusController);
  app.delete("/api/orders/:id", deleteOrderController);

  // Order internal notes API endpoints (status is preserved)
  app.post("/api/orders/:id/notes", updateOrderNotesController);
  app.patch("/api/orders/:id/notes", updateOrderNotesController);

  // Order query endpoints
  app.get("/api/orders/:id", getOrderController);
  app.get("/api/orders", listOrdersController);

  // FCM Admin Alarm Endpoints
  app.post("/api/admin/fcm-token", registerDeviceTokenController);
  app.delete("/api/admin/fcm-token", unregisterDeviceTokenController);
  app.post("/api/admin/test-alarm", testAlarmController);
  app.post("/api/admin/test-notification", testNotificationController);
  app.post("/api/admin/service-account", configureServiceAccountController);
  app.post("/api/admin/dispatch-alarm", dispatchNewOrderAlarmController);
  app.get("/api/admin/alarm-status", getAlarmStatusController);

  // Vite middleware setup
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: {
          server
        }
      },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
    // Start 24/7 background order watcher for closed-app alarm notifications
    startServerOrderWatcher().catch((err) => {
      console.warn("[Order Watcher] Startup warning:", err);
    });
  });
}

startServer();
