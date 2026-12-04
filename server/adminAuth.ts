import crypto from "crypto";
import fs from "fs";
import path from "path";
import { NextFunction, Request, Response } from "express";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import {
  FIREBASE_PROJECT_ID,
  FIREBASE_WEB_API_KEY,
  getFirebaseAdmin,
  getSafeDataDir,
  getServiceAccountObject,
  hasAdminServiceAccountCredentials
} from "./firebaseAdmin.js";

// ============================================================================
// 1. Authorized Admin Allowlist
// ============================================================================
// Preserves existing configured backend admin emails while supporting ADMIN_EMAILS / ADMIN_EMAIL env override.
const DEFAULT_AUTHORIZED_ADMIN_EMAILS = [
  "admin@zypsomart.com",
  "admin@zypso.com",
  "sonkarrajeevkumar36@gmail.com"
];

function stripWrappingQuotes(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function getAuthorizedAdminEmails(): string[] {
  const envList = stripWrappingQuotes(process.env.ADMIN_EMAILS || process.env.ADMIN_EMAIL || "");
  if (envList) {
    const parsed = envList
      .split(",")
      .map((s) => stripWrappingQuotes(s).toLowerCase())
      .filter(Boolean);
    if (parsed.length > 0) return parsed;
  }
  return DEFAULT_AUTHORIZED_ADMIN_EMAILS;
}

export function isAuthorizedAdminEmail(email?: string | null): boolean {
  if (!email || typeof email !== "string") return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return getAuthorizedAdminEmails().includes(normalized);
}

// ============================================================================
// 2. Cryptographic PIN Storage & Verification (scrypt + timingSafeEqual)
// ============================================================================
// Pre-computed salted scrypt hash for the default 4-digit PIN (6823) when no env override is supplied.
const DEFAULT_PIN_HASH_RECORD =
  "scrypt$dfc78f97c55fd4dc38b8bb853b006095$41cb1aecf27d1c1cff73786e12aa319bcefea2253027ced37a8f064aeb8c5e4ab073223b3e479f9b3aa398003521c2f88033ddb9fbaf3c9a10152a8044a662c2";

let cachedRuntimeRawPinSource: string | null = null;
let cachedRuntimePinHash: string | null = null;
let warnedPlainEnvPinHash = false;

const SCRYPT_HASH_REGEX = /^scrypt\$[0-9a-f]{32,64}\$[0-9a-f]{128}$/i;
const NUMERIC_PIN_REGEX = /^\d{4,8}$/;

export function isValidScryptHashFormat(record: string): boolean {
  return SCRYPT_HASH_REGEX.test(record.trim());
}

export function hashPin(rawPin: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(rawPin, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyHashedPin(rawPin: string, storedRecord: string): boolean {
  if (!rawPin || !storedRecord) return false;
  if (!isValidScryptHashFormat(storedRecord)) return false;
  const parts = storedRecord.trim().split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derivedBuf = crypto.scryptSync(rawPin, salt, 64);
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (derivedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

function normalizePinEnvValue(raw: string): string {
  return stripWrappingQuotes(raw)
    .replace(/\\\$/g, "$")
    .replace(/\s+/g, "");
}

export function getAdminAuthEnvDiagnostics(): {
  pinHashConfigured: boolean;
  pinHashValidFormat: boolean;
  sessionSecretConfigured: boolean;
  sessionSecretValidLength: boolean;
} {
  const rawPinHash = normalizePinEnvValue(process.env.ADMIN_PIN_HASH || "");
  const rawSessionSecret = stripWrappingQuotes(process.env.ADMIN_SESSION_SECRET || "");
  return {
    pinHashConfigured: rawPinHash.length > 0,
    pinHashValidFormat:
      rawPinHash.length === 0
        ? true
        : isValidScryptHashFormat(rawPinHash) || NUMERIC_PIN_REGEX.test(rawPinHash),
    sessionSecretConfigured: rawSessionSecret.length > 0,
    sessionSecretValidLength: rawSessionSecret.length === 0 ? true : rawSessionSecret.length >= 32
  };
}

function getOrHashRuntimePin(rawPin: string): string {
  if (cachedRuntimePinHash && cachedRuntimeRawPinSource === rawPin) {
    return cachedRuntimePinHash;
  }
  cachedRuntimeRawPinSource = rawPin;
  cachedRuntimePinHash = hashPin(rawPin);
  return cachedRuntimePinHash;
}

function getStoredPinHashRecord(): { ok: true; hash: string } | { ok: false; error: string } {
  const envHash = normalizePinEnvValue(process.env.ADMIN_PIN_HASH || "");
  if (envHash) {
    if (isValidScryptHashFormat(envHash)) {
      return { ok: true, hash: envHash };
    }
    if (NUMERIC_PIN_REGEX.test(envHash)) {
      if (!warnedPlainEnvPinHash) {
        warnedPlainEnvPinHash = true;
        console.warn(
          "[Admin Auth] Notice: ADMIN_PIN_HASH contains a numeric PIN; hashing in memory with salted scrypt. Recommend replacing ADMIN_PIN_HASH with the pre-computed scrypt$... hash in production."
        );
      }
      return { ok: true, hash: getOrHashRuntimePin(envHash) };
    }
    console.error(
      "[Admin Auth] CRITICAL: ADMIN_PIN_HASH is malformed. Expected scrypt$<32-hex-salt>$<128-hex-key>."
    );
    return {
      ok: false,
      error:
        "Server ADMIN_PIN_HASH environment variable is invalid. Set ADMIN_PIN_HASH to a salted scrypt hash (scrypt$<salt>$<hash>)."
    };
  }

  const envPin = stripWrappingQuotes(process.env.ADMIN_PIN || "");
  if (envPin) {
    return { ok: true, hash: getOrHashRuntimePin(envPin) };
  }

  const pinFile = path.join(getSafeDataDir(), "admin_pin.json");
  try {
    if (fs.existsSync(pinFile)) {
      const parsed = JSON.parse(fs.readFileSync(pinFile, "utf8"));
      if (typeof parsed?.hash === "string" && isValidScryptHashFormat(parsed.hash)) {
        return { ok: true, hash: parsed.hash };
      }
    } else {
      fs.writeFileSync(
        pinFile,
        JSON.stringify(
          {
            algorithm: "scrypt",
            hash: DEFAULT_PIN_HASH_RECORD,
            updatedAt: new Date().toISOString()
          },
          null,
          2
        ),
        "utf8"
      );
    }
  } catch {}

  return { ok: true, hash: DEFAULT_PIN_HASH_RECORD };
}

// ============================================================================
// 3. Signed Admin Session Tokens (HMAC-SHA256) + Server-Side Revocation
// ============================================================================
export const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const ADMIN_SESSION_COOKIE_NAME = "zypso_admin_session";
export const ADMIN_SESSION_HEADER_NAME = "x-admin-session";

let cachedSessionSecret: string | null = null;
let cachedEnvSessionSecretSnapshot: string | undefined = undefined;
let warnedShortSessionSecret = false;

function getSessionSecret(): string {
  const envSecret = stripWrappingQuotes(process.env.ADMIN_SESSION_SECRET || "");
  if (envSecret) {
    if (cachedSessionSecret && cachedEnvSessionSecretSnapshot === envSecret) {
      return cachedSessionSecret;
    }
    if (envSecret.length < 32) {
      if (!warnedShortSessionSecret) {
        warnedShortSessionSecret = true;
        console.warn(
          "[Admin Auth] Notice: ADMIN_SESSION_SECRET is shorter than 32 characters; deriving a 256-bit HMAC key. Upgrade to a 64+ hex char random secret."
        );
      }
      cachedSessionSecret = crypto
        .createHmac("sha256", envSecret)
        .update(`zypso-session-key:${FIREBASE_PROJECT_ID}`)
        .digest("hex");
    } else {
      cachedSessionSecret = envSecret;
    }
    cachedEnvSessionSecretSnapshot = envSecret;
    return cachedSessionSecret;
  }

  if (cachedSessionSecret && !cachedEnvSessionSecretSnapshot) {
    return cachedSessionSecret;
  }

  // Deterministic derivation from service account private key if present (works across stateless Vercel invocations)
  const sa = getServiceAccountObject();
  if (sa?.private_key) {
    cachedSessionSecret = crypto
      .createHmac("sha256", sa.private_key)
      .update(`zypso-session-secret:${FIREBASE_PROJECT_ID}`)
      .digest("hex");
    return cachedSessionSecret;
  }

  // Persist a random secret in writable data dir for local/Node restarts
  const secretFile = path.join(getSafeDataDir(), "session_secret.key");
  try {
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, "utf8").trim();
      if (existing.length >= 32) {
        cachedSessionSecret = existing;
        return cachedSessionSecret;
      }
    }
    const generated = crypto.randomBytes(48).toString("hex");
    fs.writeFileSync(secretFile, generated, { encoding: "utf8", mode: 0o600 });
    cachedSessionSecret = generated;
    return cachedSessionSecret;
  } catch {
    cachedSessionSecret = crypto
      .createHash("sha256")
      .update(`zypso-runtime:${process.pid}:${Date.now()}:${crypto.randomBytes(16).toString("hex")}`)
      .digest("hex");
    return cachedSessionSecret;
  }
}

// Revoked Session IDs (persisted to disk + memory + optional Firestore)
const revokedSessions = new Map<string, number>(); // sid -> expiresAtMs

function getRevokedFilePath(): string {
  return path.join(getSafeDataDir(), "revoked_sessions.json");
}

function loadRevokedSessions(): void {
  try {
    const file = getRevokedFilePath();
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const now = Date.now();
    if (raw && typeof raw === "object") {
      for (const [sid, exp] of Object.entries(raw)) {
        if (typeof exp === "number" && exp > now) {
          revokedSessions.set(sid, exp);
        }
      }
    }
  } catch {}
}

function saveRevokedSessions(): void {
  try {
    const now = Date.now();
    const obj: Record<string, number> = {};
    for (const [sid, exp] of revokedSessions.entries()) {
      if (exp > now) obj[sid] = exp;
      else revokedSessions.delete(sid);
    }
    fs.writeFileSync(getRevokedFilePath(), JSON.stringify(obj), "utf8");
  } catch {}
}

loadRevokedSessions();

export interface AdminSessionPayload {
  sid: string;
  uid: string;
  email: string;
  iat: number;
  exp: number;
}

export function issueAdminSessionToken(uid: string, email: string): {
  token: string;
  payload: AdminSessionPayload;
} {
  const now = Date.now();
  const payload: AdminSessionPayload = {
    sid: crypto.randomBytes(16).toString("hex"),
    uid,
    email: email.trim().toLowerCase(),
    iat: now,
    exp: now + ADMIN_SESSION_TTL_MS
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");
  return {
    token: `${encodedPayload}.${signature}`,
    payload
  };
}

export function verifyAdminSessionToken(
  token: string | undefined | null,
  expectedUid?: string
): { valid: true; payload: AdminSessionPayload } | { valid: false; reason: string } {
  if (!token || typeof token !== "string") {
    return { valid: false, reason: "missing_session_token" };
  }
  const parts = token.trim().split(".");
  if (parts.length !== 2) {
    return { valid: false, reason: "malformed_session_token" };
  }
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) {
    return { valid: false, reason: "malformed_session_token" };
  }

  const expectedSig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");

  try {
    const a = Buffer.from(providedSig, "utf8");
    const b = Buffer.from(expectedSig, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: "invalid_session_signature" };
    }
  } catch {
    return { valid: false, reason: "invalid_session_signature" };
  }

  let payload: AdminSessionPayload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    return { valid: false, reason: "corrupt_session_payload" };
  }

  if (!payload?.sid || !payload?.uid || !payload?.email || typeof payload.exp !== "number") {
    return { valid: false, reason: "incomplete_session_payload" };
  }
  if (Date.now() >= payload.exp) {
    return { valid: false, reason: "session_expired" };
  }
  if (revokedSessions.has(payload.sid)) {
    return { valid: false, reason: "session_revoked" };
  }
  if (!isAuthorizedAdminEmail(payload.email)) {
    return { valid: false, reason: "unauthorized_session_email" };
  }
  if (expectedUid && payload.uid !== expectedUid) {
    return { valid: false, reason: "session_uid_mismatch" };
  }

  return { valid: true, payload };
}

export async function revokeAdminSessionToken(token: string | undefined | null): Promise<void> {
  if (!token) return;
  const check = verifyAdminSessionToken(token);
  if (!check.valid) return;
  revokedSessions.set(check.payload.sid, check.payload.exp);
  saveRevokedSessions();

  if (hasAdminServiceAccountCredentials()) {
    try {
      const app = getFirebaseAdmin();
      if (app) {
        await getFirestore(app)
          .collection("revoked_admin_sessions")
          .doc(check.payload.sid)
          .set({
            uid: check.payload.uid,
            email: check.payload.email,
            revokedAt: FieldValue.serverTimestamp(),
            expiresAt: check.payload.exp
          });
      }
    } catch {}
  }
}

async function isSessionRevokedInFirestore(sid: string): Promise<boolean> {
  if (revokedSessions.has(sid)) return true;
  if (!hasAdminServiceAccountCredentials()) return false;
  try {
    const app = getFirebaseAdmin();
    if (!app) return false;
    const snap = await getFirestore(app).collection("revoked_admin_sessions").doc(sid).get();
    if (snap.exists) {
      const exp = Number(snap.data()?.expiresAt || Date.now() + ADMIN_SESSION_TTL_MS);
      revokedSessions.set(sid, exp);
      return true;
    }
  } catch {}
  return false;
}

// ============================================================================
// 4. Brute-Force Rate Limiting, Lockout & Security Audit Logging
// ============================================================================
const MAX_ATTEMPTS = 5;
const MAX_IP_LOGIN_ABUSE_ATTEMPTS = 20;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

interface AttemptRecord {
  count: number;
  firstAttemptAt: number;
  lockedUntil: number;
}

const attemptBuckets = new Map<string, AttemptRecord>();

export function getClientIp(req: Request): string {
  const socketIp = req.socket?.remoteAddress || req.ip || "unknown";
  // Do not blindly trust arbitrary X-Forwarded-For unless running behind a managed proxy (Vercel / Cloud Run)
  if (process.env.VERCEL || process.env.K_SERVICE) {
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      return xff.split(",")[0]!.trim();
    }
  }
  return socketIp;
}

function getLockStatusForKey(
  key: string,
  maxAttempts: number = MAX_ATTEMPTS
): { locked: boolean; retryAfterSeconds: number; remainingAttempts: number } {
  const now = Date.now();
  const rec = attemptBuckets.get(key);
  if (!rec) {
    return { locked: false, retryAfterSeconds: 0, remainingAttempts: maxAttempts };
  }
  if (rec.lockedUntil > now) {
    return {
      locked: true,
      retryAfterSeconds: Math.ceil((rec.lockedUntil - now) / 1000),
      remainingAttempts: 0
    };
  }
  if (now - rec.firstAttemptAt > ATTEMPT_WINDOW_MS) {
    attemptBuckets.delete(key);
    return { locked: false, retryAfterSeconds: 0, remainingAttempts: maxAttempts };
  }
  return {
    locked: false,
    retryAfterSeconds: 0,
    remainingAttempts: Math.max(0, maxAttempts - rec.count)
  };
}

function recordFailureForKey(
  key: string,
  maxAttempts: number = MAX_ATTEMPTS
): { locked: boolean; retryAfterSeconds: number; remainingAttempts: number } {
  const now = Date.now();
  const existing = attemptBuckets.get(key);
  if (!existing || now - existing.firstAttemptAt > ATTEMPT_WINDOW_MS) {
    const next: AttemptRecord = { count: 1, firstAttemptAt: now, lockedUntil: 0 };
    attemptBuckets.set(key, next);
    return { locked: false, retryAfterSeconds: 0, remainingAttempts: maxAttempts - 1 };
  }

  existing.count += 1;
  if (existing.count >= maxAttempts) {
    existing.lockedUntil = now + LOCKOUT_DURATION_MS;
    return {
      locked: true,
      retryAfterSeconds: Math.ceil(LOCKOUT_DURATION_MS / 1000),
      remainingAttempts: 0
    };
  }

  return {
    locked: false,
    retryAfterSeconds: 0,
    remainingAttempts: Math.max(0, maxAttempts - existing.count)
  };
}

function clearFailuresForKey(key: string): void {
  attemptBuckets.delete(key);
}

export function checkAuthRateLimit(scope: "login" | "pin", ip: string, identifier?: string) {
  if (scope === "login" && identifier) {
    const cleanId = identifier.trim().toLowerCase();
    const pairStatus = getLockStatusForKey(`login:pair:${ip}:${cleanId}`, MAX_ATTEMPTS);
    if (pairStatus.locked) return pairStatus;

    const idStatus = getLockStatusForKey(`login:id:${cleanId}`, MAX_ATTEMPTS);
    if (idStatus.locked) return idStatus;

    const ipAbuseStatus = getLockStatusForKey(`login:ip:${ip}`, MAX_IP_LOGIN_ABUSE_ATTEMPTS);
    if (ipAbuseStatus.locked) return ipAbuseStatus;

    return {
      locked: false,
      retryAfterSeconds: 0,
      remainingAttempts: Math.min(
        pairStatus.remainingAttempts,
        idStatus.remainingAttempts,
        ipAbuseStatus.remainingAttempts
      )
    };
  }

  const ipLimit = scope === "login" ? MAX_IP_LOGIN_ABUSE_ATTEMPTS : MAX_ATTEMPTS;
  const ipStatus = getLockStatusForKey(`${scope}:ip:${ip}`, ipLimit);
  if (ipStatus.locked) return ipStatus;

  if (identifier) {
    const idKey = `${scope}:id:${identifier.trim().toLowerCase()}`;
    const idStatus = getLockStatusForKey(idKey, MAX_ATTEMPTS);
    if (idStatus.locked) return idStatus;
    return {
      locked: false,
      retryAfterSeconds: 0,
      remainingAttempts: Math.min(ipStatus.remainingAttempts, idStatus.remainingAttempts)
    };
  }

  return ipStatus;
}

export function recordAuthFailure(scope: "login" | "pin", ip: string, identifier?: string) {
  const ipLimit = scope === "login" ? MAX_IP_LOGIN_ABUSE_ATTEMPTS : MAX_ATTEMPTS;
  const ipRes = recordFailureForKey(`${scope}:ip:${ip}`, ipLimit);
  if (identifier) {
    const cleanId = identifier.trim().toLowerCase();
    const idRes = recordFailureForKey(`${scope}:id:${cleanId}`, MAX_ATTEMPTS);
    const pairRes =
      scope === "login"
        ? recordFailureForKey(`login:pair:${ip}:${cleanId}`, MAX_ATTEMPTS)
        : idRes;
    return {
      locked: ipRes.locked || idRes.locked || pairRes.locked,
      retryAfterSeconds: Math.max(
        ipRes.retryAfterSeconds,
        idRes.retryAfterSeconds,
        pairRes.retryAfterSeconds
      ),
      remainingAttempts: Math.min(
        ipRes.remainingAttempts,
        idRes.remainingAttempts,
        pairRes.remainingAttempts
      )
    };
  }
  return ipRes;
}

export function clearAuthFailures(scope: "login" | "pin", ip: string, identifier?: string) {
  clearFailuresForKey(`${scope}:ip:${ip}`);
  if (identifier) {
    const cleanId = identifier.trim().toLowerCase();
    clearFailuresForKey(`${scope}:id:${cleanId}`);
    if (scope === "login") {
      clearFailuresForKey(`login:pair:${ip}:${cleanId}`);
    }
  }
}

export function logSecurityEvent(
  eventType: string,
  details: {
    ip?: string;
    email?: string;
    uid?: string;
    path?: string;
    method?: string;
    reason?: string;
  }
): void {
  const entry = {
    timestamp: new Date().toISOString(),
    eventType,
    ip: details.ip || "unknown",
    email: details.email || undefined,
    uid: details.uid || undefined,
    path: details.path || undefined,
    method: details.method || undefined,
    reason: details.reason || undefined
  };

  console.log(`[Security Audit] ${entry.eventType}:`, JSON.stringify(entry));

  try {
    const logPath = path.join(getSafeDataDir(), "security_audit.log");
    fs.appendFileSync(logPath, JSON.stringify(entry) + "\n", "utf8");
  } catch {}

  if (hasAdminServiceAccountCredentials()) {
    try {
      const app = getFirebaseAdmin();
      if (app) {
        getFirestore(app)
          .collection("security_audit_logs")
          .add({
            ...entry,
            createdAt: FieldValue.serverTimestamp()
          })
          .catch(() => {});
      }
    } catch {}
  }
}

// ============================================================================
// 5. Firebase ID Token Verification & Express Auth Middleware
// ============================================================================
export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  provider: string;
  isAdminClaim: boolean;
}

export async function verifyFirebaseBearerToken(authHeader?: string): Promise<VerifiedFirebaseUser | null> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 8192) return null;

  const app = getFirebaseAdmin();
  if (app) {
    try {
      const auth = getAuth(app);
      const checkRevoked = hasAdminServiceAccountCredentials();
      const decoded = await auth.verifyIdToken(idToken, checkRevoked);
      const provider = String(decoded.firebase?.sign_in_provider || "");
      if (provider === "anonymous") {
        return null;
      }
      return {
        uid: decoded.uid,
        email: String(decoded.email || "").trim().toLowerCase(),
        emailVerified: Boolean(decoded.email_verified),
        provider,
        isAdminClaim: decoded.admin === true
      };
    } catch (err: any) {
      // If token explicitly failed revocation or signature check, reject without weak fallback
      const code = err?.code || "";
      if (
        code === "auth/id-token-revoked" ||
        code === "auth/user-disabled" ||
        code === "auth/id-token-expired" ||
        code === "auth/argument-error"
      ) {
        return null;
      }
    }
  }

  // Secondary Identity Toolkit lookup fallback (only if Admin SDK public key fetch hit a transient network issue)
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_WEB_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken })
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const u = Array.isArray(data?.users) ? data.users[0] : null;
    if (!u?.localId || u?.disabled) return null;
    return {
      uid: String(u.localId),
      email: String(u.email || "").trim().toLowerCase(),
      emailVerified: Boolean(u.emailVerified),
      provider: String(u.providerUserInfo?.[0]?.providerId || "password"),
      isAdminClaim: false
    };
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function extractAdminSessionToken(req: Request): string | null {
  const headerVal = req.headers[ADMIN_SESSION_HEADER_NAME];
  if (typeof headerVal === "string" && headerVal.trim()) {
    return headerVal.trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[ADMIN_SESSION_COOKIE_NAME] || null;
}

function setAdminSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps =
    req.secure ||
    String(req.headers["x-forwarded-proto"] || "").toLowerCase().includes("https");
  const attributes = [
    `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    `Max-Age=${Math.floor(ADMIN_SESSION_TTL_MS / 1000)}`,
    "HttpOnly"
  ];
  if (isHttps) {
    attributes.push("Secure", "SameSite=None");
  } else {
    attributes.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", attributes.join("; "));
}

function clearAdminSessionCookie(req: Request, res: Response): void {
  const isHttps =
    req.secure ||
    String(req.headers["x-forwarded-proto"] || "").toLowerCase().includes("https");
  const attributes = [
    `${ADMIN_SESSION_COOKIE_NAME}=`,
    "Path=/",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "HttpOnly"
  ];
  if (isHttps) {
    attributes.push("Secure", "SameSite=None");
  } else {
    attributes.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", attributes.join("; "));
}

export interface AuthenticatedAdminRequest extends Request {
  adminUser?: VerifiedFirebaseUser;
  adminSession?: AdminSessionPayload;
}

/**
 * Middleware Stage 1: Verify Firebase ID Token + Authorized Admin Email Allowlist.
 * Does NOT require PIN yet (used by /api/admin/auth/session & /api/admin/auth/verify-pin).
 */
export async function requireFirebaseAdminUser(
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const ip = getClientIp(req);
  const verifiedUser = await verifyFirebaseBearerToken(req.headers.authorization);

  if (!verifiedUser) {
    logSecurityEvent("unauthenticated_admin_request", {
      ip,
      path: req.path,
      method: req.method,
      reason: "invalid_or_missing_bearer_token"
    });
    res.status(401).json({
      success: false,
      error: "Authentication required. Please sign in with your authorized admin account."
    });
    return;
  }

  // Reject unverified Google/social tokens
  if (verifiedUser.provider === "google.com" && !verifiedUser.emailVerified) {
    logSecurityEvent("unverified_google_email_rejected", {
      ip,
      uid: verifiedUser.uid,
      email: verifiedUser.email,
      path: req.path,
      method: req.method
    });
    res.status(403).json({
      success: false,
      error: "Access denied. Your account email is not verified."
    });
    return;
  }

  if (!isAuthorizedAdminEmail(verifiedUser.email)) {
    recordAuthFailure("login", ip, verifiedUser.email || verifiedUser.uid);
    logSecurityEvent("unauthorized_account_blocked", {
      ip,
      uid: verifiedUser.uid,
      email: verifiedUser.email,
      path: req.path,
      method: req.method,
      reason: "email_not_in_admin_allowlist"
    });
    res.status(403).json({
      success: false,
      unauthorized: true,
      error: "Access denied. This account is not authorized to access Zypso Mart Admin."
    });
    return;
  }

  // Ensure Firebase Custom Claim { admin: true } is synchronized when Admin SDK has IAM permissions
  if (!verifiedUser.isAdminClaim && hasAdminServiceAccountCredentials()) {
    try {
      const app = getFirebaseAdmin();
      if (app) {
        getAuth(app).setCustomUserClaims(verifiedUser.uid, { admin: true }).catch(() => {});
      }
    } catch {}
  }

  req.adminUser = verifiedUser;
  next();
}

/**
 * Middleware Stage 2 (Full Protection):
 * Requires BOTH valid Firebase Admin ID Token AND valid, non-expired, non-revoked server-verified PIN Session.
 * Used on EVERY admin API endpoint (orders, products, categories, shop status, push notifications, alarms).
 */
export async function requireAdminAuth(
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  await requireFirebaseAdminUser(req, res, async () => {
    const ip = getClientIp(req);
    const adminUser = req.adminUser!;
    const rawSession = extractAdminSessionToken(req);
    const sessionCheck = verifyAdminSessionToken(rawSession, adminUser.uid);

    if (sessionCheck.valid === false && "reason" in sessionCheck) {
      const failureReason = sessionCheck.reason;
      logSecurityEvent("pin_session_rejected", {
        ip,
        uid: adminUser.uid,
        email: adminUser.email,
        path: req.path,
        method: req.method,
        reason: failureReason
      });
      res.status(401).json({
        success: false,
        pinRequired: true,
        reason: failureReason,
        error:
          failureReason === "session_expired" || failureReason === "session_revoked"
            ? "Your admin security session has expired. Please re-verify your PIN."
            : "Security PIN verification required before performing admin actions."
      });
      return;
    }

    if (!("payload" in sessionCheck)) {
      res.status(401).json({
        success: false,
        pinRequired: true,
        reason: "invalid_session",
        error: "Security PIN verification required before performing admin actions."
      });
      return;
    }

    if (await isSessionRevokedInFirestore(sessionCheck.payload.sid)) {
      logSecurityEvent("revoked_session_blocked", {
        ip,
        uid: adminUser.uid,
        email: adminUser.email,
        path: req.path,
        method: req.method
      });
      res.status(401).json({
        success: false,
        pinRequired: true,
        reason: "session_revoked",
        error: "Session has been signed out. Please verify your PIN again."
      });
      return;
    }

    req.adminSession = sessionCheck.payload;
    next();
  });
}

// ============================================================================
// 6. Auth & PIN Route Controllers
// ============================================================================

/**
 * GET /api/admin/auth/session
 * Verifies admin authorization and checks if an active server PIN session cookie/header is valid.
 */
export async function getAdminSessionController(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  const ip = getClientIp(req);
  const adminUser = req.adminUser!;
  clearAuthFailures("login", ip, adminUser.email || adminUser.uid);

  const rawSession = extractAdminSessionToken(req);
  const sessionCheck = verifyAdminSessionToken(rawSession, adminUser.uid);

  let pinVerified = false;
  let expiresAt: number | null = null;
  let sessionToken: string | undefined = undefined;

  if (sessionCheck.valid) {
    const revoked = await isSessionRevokedInFirestore(sessionCheck.payload.sid);
    if (!revoked) {
      pinVerified = true;
      expiresAt = sessionCheck.payload.exp;
      sessionToken = rawSession || undefined;
    }
  }

  res.status(200).json({
    success: true,
    authorized: true,
    email: adminUser.email,
    uid: adminUser.uid,
    pinVerified,
    expiresAt,
    sessionToken
  });
}

/**
 * POST /api/admin/auth/verify-pin
 * Verifies the submitted security PIN against the server-side scrypt hash with brute-force lockout.
 */
export async function verifyAdminPinController(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  const ip = getClientIp(req);
  const adminUser = req.adminUser!;
  const submittedPin = String(req.body?.pin || "").trim();

  const limitStatus = checkAuthRateLimit("pin", ip, adminUser.email || adminUser.uid);
  if (limitStatus.locked) {
    logSecurityEvent("pin_verification_locked_out", {
      ip,
      uid: adminUser.uid,
      email: adminUser.email,
      path: req.path,
      method: req.method
    });
    res.status(429).json({
      success: false,
      locked: true,
      retryAfterSeconds: limitStatus.retryAfterSeconds,
      error: `Too many incorrect PIN attempts. Please wait ${Math.ceil(limitStatus.retryAfterSeconds / 60)} minute(s) before trying again.`
    });
    return;
  }

  if (!/^\d{4,8}$/.test(submittedPin)) {
    const fail = recordAuthFailure("pin", ip, adminUser.email || adminUser.uid);
    logSecurityEvent("invalid_pin_format_attempt", {
      ip,
      uid: adminUser.uid,
      email: adminUser.email,
      path: req.path,
      method: req.method
    });
    res.status(fail.locked ? 429 : 401).json({
      success: false,
      locked: fail.locked,
      retryAfterSeconds: fail.retryAfterSeconds,
      remainingAttempts: fail.remainingAttempts,
      error: fail.locked
        ? `Too many failed attempts. Account locked for ${Math.ceil(fail.retryAfterSeconds / 60)} minute(s).`
        : `Invalid PIN format. ${fail.remainingAttempts} attempt(s) remaining.`
    });
    return;
  }

  const storedHashResult = getStoredPinHashRecord();
  if (storedHashResult.ok === false) {
    res.status(500).json({
      success: false,
      error: storedHashResult.error
    });
    return;
  }
  const matched = verifyHashedPin(submittedPin, storedHashResult.hash);

  if (!matched) {
    const fail = recordAuthFailure("pin", ip, adminUser.email || adminUser.uid);
    logSecurityEvent("invalid_pin_attempt", {
      ip,
      uid: adminUser.uid,
      email: adminUser.email,
      path: req.path,
      method: req.method,
      reason: `remaining_attempts_${fail.remainingAttempts}`
    });
    res.status(fail.locked ? 429 : 401).json({
      success: false,
      locked: fail.locked,
      retryAfterSeconds: fail.retryAfterSeconds,
      remainingAttempts: fail.remainingAttempts,
      error: fail.locked
        ? `Too many incorrect PIN attempts. Locked for ${Math.ceil(fail.retryAfterSeconds / 60)} minute(s).`
        : `Invalid security PIN. ${fail.remainingAttempts} attempt(s) remaining before temporary lockout.`
    });
    return;
  }

  clearAuthFailures("pin", ip, adminUser.email || adminUser.uid);
  clearAuthFailures("login", ip, adminUser.email || adminUser.uid);

  let issued;
  try {
    issued = issueAdminSessionToken(adminUser.uid, adminUser.email);
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || "Server session configuration error."
    });
    return;
  }

  const { token, payload } = issued;
  setAdminSessionCookie(req, res, token);

  res.status(200).json({
    success: true,
    verified: true,
    sessionToken: token,
    expiresAt: payload.exp,
    email: adminUser.email
  });
}

/**
 * POST /api/admin/auth/logout
 * Revokes the current server-side admin PIN session and clears the session cookie.
 */
export async function logoutAdminSessionController(req: Request, res: Response): Promise<void> {
  const rawSession = extractAdminSessionToken(req);
  await revokeAdminSessionToken(rawSession);
  clearAdminSessionCookie(req, res);
  res.status(200).json({
    success: true,
    message: "Admin session signed out and invalidated."
  });
}

/**
 * POST /api/admin/auth/login-status
 * Pre-check & failure logging endpoint for email/password sign-in brute-force protection.
 */
export async function loginRateLimitController(req: Request, res: Response): Promise<void> {
  const ip = getClientIp(req);
  const action = String(req.body?.action || "check").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();

  if (action === "failure") {
    const fail = recordAuthFailure("login", ip, email || undefined);
    logSecurityEvent("failed_login_attempt", {
      ip,
      email: email || undefined,
      path: req.path,
      method: req.method,
      reason: String(req.body?.reason || "invalid_credentials").slice(0, 80)
    });
    res.status(fail.locked ? 429 : 200).json({
      success: !fail.locked,
      locked: fail.locked,
      retryAfterSeconds: fail.retryAfterSeconds,
      remainingAttempts: fail.remainingAttempts,
      error: fail.locked
        ? `Too many failed login attempts. Try again in ${Math.ceil(fail.retryAfterSeconds / 60)} minute(s).`
        : undefined
    });
    return;
  }

  const status = checkAuthRateLimit("login", ip, email || undefined);
  res.status(status.locked ? 429 : 200).json({
    success: !status.locked,
    locked: status.locked,
    retryAfterSeconds: status.retryAfterSeconds,
    remainingAttempts: status.remainingAttempts,
    error: status.locked
      ? `Login temporarily locked due to repeated failed attempts. Try again in ${Math.ceil(status.retryAfterSeconds / 60)} minute(s).`
      : undefined
  });
}
