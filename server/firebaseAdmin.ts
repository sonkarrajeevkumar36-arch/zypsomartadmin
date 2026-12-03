import fs from "fs";
import os from "os";
import path from "path";
import { initializeApp, getApps, deleteApp, cert, type App } from "firebase-admin/app";

export const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "zypso-mart-cd989";
export const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;
export const FIREBASE_WEB_API_KEY =
  process.env.FIREBASE_WEB_API_KEY ||
  process.env.VITE_FIREBASE_API_KEY ||
  "AIzaSyDxztzPoCTCzckaEsvupHJOyCHEhAxr9DU";

let resolvedDataDir: string | null = null;

/**
 * Resolve a writable data directory.
 * Uses ./.data in standard Node hosting and cleanly falls back to /tmp/zypsomart-data on read-only serverless hosts (e.g., Vercel).
 */
export function getSafeDataDir(): string {
  if (resolvedDataDir) return resolvedDataDir;

  const primaryDir = path.join(process.cwd(), ".data");
  try {
    if (!fs.existsSync(primaryDir)) {
      fs.mkdirSync(primaryDir, { recursive: true });
    }
    const probe = path.join(primaryDir, ".write_test");
    fs.writeFileSync(probe, "1", "utf8");
    fs.unlinkSync(probe);
    resolvedDataDir = primaryDir;
    return resolvedDataDir;
  } catch {
    const tmpDir = path.join(os.tmpdir(), "zypsomart-data");
    try {
      if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true });
      }
    } catch {}
    resolvedDataDir = tmpDir;
    return resolvedDataDir;
  }
}

export function getServiceAccountFilePath(): string {
  return path.join(getSafeDataDir(), "service-account.json");
}

function normalizeServiceAccount(rawObj: any): any | null {
  if (!rawObj || typeof rawObj !== "object") return null;
  if (!rawObj.project_id || !rawObj.client_email || !rawObj.private_key) return null;
  const copy = { ...rawObj };
  if (typeof copy.private_key === "string") {
    // Handle escaped newlines commonly introduced in Vercel / .env environment variables
    copy.private_key = copy.private_key.replace(/\\n/g, "\n");
  }
  return copy;
}

function parseRawServiceAccountString(raw: string): any | null {
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!trimmed) return null;

  try {
    if (trimmed.startsWith("{")) {
      return normalizeServiceAccount(JSON.parse(trimmed));
    }
    // Try base64-encoded JSON
    const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
    if (decoded.startsWith("{")) {
      return normalizeServiceAccount(JSON.parse(decoded));
    }
  } catch {
    // Try double-encoded JSON string
    try {
      const first = JSON.parse(raw.trim());
      if (typeof first === "string" && first.trim().startsWith("{")) {
        return normalizeServiceAccount(JSON.parse(first));
      }
    } catch {}
  }
  return null;
}

/**
 * Parse Firebase Service Account credentials.
 * Priority:
 * 1. process.env.FIREBASE_SERVICE_ACCOUNT_JSON (explicit Vercel/Node requirement)
 * 2. Other standard service account env vars
 * 3. process.env.GOOGLE_APPLICATION_CREDENTIALS file path
 * 4. Local .data/service-account.json (if configured by admin)
 */
export function getServiceAccountObject(): any | null {
  const envRaw =
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY ||
    process.env.GOOGLE_SERVICE_ACCOUNT;

  if (envRaw) {
    const parsed = parseRawServiceAccountString(envRaw);
    if (parsed) return parsed;
  }

  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    try {
      if (fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
        const parsed = normalizeServiceAccount(
          JSON.parse(fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, "utf8"))
        );
        if (parsed) return parsed;
      }
    } catch {}
  }

  const localPaths = [
    path.join(process.cwd(), ".data", "service-account.json"),
    getServiceAccountFilePath(),
    path.join(process.cwd(), "service-account.json")
  ];

  for (const p of localPaths) {
    try {
      if (fs.existsSync(p)) {
        const parsed = normalizeServiceAccount(JSON.parse(fs.readFileSync(p, "utf8")));
        if (parsed) return parsed;
      }
    } catch {}
  }

  return null;
}

export function hasAdminServiceAccountCredentials(): boolean {
  return Boolean(getServiceAccountObject());
}

let cachedAdminApp: App | null = null;
let cachedAppHasCredentials = false;

export function getFirebaseAdmin(): App | null {
  const certObj = getServiceAccountObject();
  const existingApps = getApps();

  if (existingApps.length > 0) {
    if (certObj && !cachedAppHasCredentials) {
      // Upgrade credential-less fallback app if credentials are now available
      try {
        existingApps.forEach((app) => {
          deleteApp(app).catch(() => {});
        });
      } catch {}
    } else {
      cachedAdminApp = existingApps[0]!;
      return cachedAdminApp;
    }
  }

  try {
    if (certObj) {
      cachedAdminApp = initializeApp({
        credential: cert(certObj),
        projectId: certObj.project_id || FIREBASE_PROJECT_ID
      });
      cachedAppHasCredentials = true;
      return cachedAdminApp;
    }

    // Fallback initialization with projectId only (allows verifyIdToken public-key verification)
    cachedAdminApp = initializeApp({
      projectId: FIREBASE_PROJECT_ID
    });
    cachedAppHasCredentials = false;
    return cachedAdminApp;
  } catch {
    try {
      const current = getApps();
      if (current.length > 0) {
        cachedAdminApp = current[0]!;
        return cachedAdminApp;
      }
      cachedAdminApp = initializeApp({ projectId: FIREBASE_PROJECT_ID });
      cachedAppHasCredentials = false;
      return cachedAdminApp;
    } catch {
      return null;
    }
  }
}

export async function reinitializeFirebaseAdminWithCert(certObj: any): Promise<App> {
  const normalized = normalizeServiceAccount(certObj);
  if (!normalized) {
    throw new Error("Invalid service account JSON. Must contain project_id, private_key, and client_email.");
  }

  const apps = getApps();
  for (const app of apps) {
    await deleteApp(app).catch(() => {});
  }

  cachedAdminApp = initializeApp({
    credential: cert(normalized),
    projectId: normalized.project_id || FIREBASE_PROJECT_ID
  });
  cachedAppHasCredentials = true;
  return cachedAdminApp;
}
