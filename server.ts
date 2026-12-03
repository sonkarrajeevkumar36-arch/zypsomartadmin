import express, { NextFunction, Request, Response } from "express";
import http from "http";
import path from "path";
import { createServer as createViteServer } from "vite";
import { createApiApp } from "./server/app.js";
import { startServerOrderWatcher } from "./server/orderWatcher.js";

export { createApiApp };

export async function startServer() {
  const app = createApiApp();
  const server = http.createServer(app);
  const PORT = Number(process.env.PORT || 3000);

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
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // Global safe error handler
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[Server] Unhandled request error:", err?.message || err);
    if (res.headersSent) return;
    res.status(err?.status || 500).json({
      success: false,
      error: "An unexpected server error occurred."
    });
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
    // Start 24/7 background order watcher for closed-app alarm notifications
    startServerOrderWatcher().catch((err) => {
      console.warn("[Order Watcher] Startup warning:", err);
    });
  });

  return server;
}

if (process.env.DISABLE_SERVER_AUTOSTART !== "true" && !process.env.VERCEL) {
  startServer();
}
