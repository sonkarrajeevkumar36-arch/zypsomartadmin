export interface ClickUrlValidationResult {
  valid: boolean;
  value: string;
  normalized: boolean;
  isRelative: boolean;
  isHttps: boolean;
  error?: string;
}

export interface MediaUrlValidationResult {
  valid: boolean;
  value: string;
  error?: string;
}

const CONTROL_OR_WHITESPACE_REGEX = /[\u0000-\u001F\u007F\s]/;
const EXPLICIT_SCHEME_REGEX = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function isValidIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function isValidHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase();
  if (!clean || clean.length > 253) return false;
  if (clean === "localhost") return true;
  if (isValidIpv4(clean)) return true;

  if (clean.startsWith(".") || clean.endsWith(".") || clean.includes("..")) {
    return false;
  }

  const labels = clean.split(".");
  if (labels.length < 2) return false;

  const tld = labels[labels.length - 1]!;
  if (!/^[a-z]{2,63}$/.test(tld) && !/^xn--[a-z0-9-]{2,59}$/.test(tld)) {
    return false;
  }

  return labels.every(
    (label) =>
      label.length >= 1 &&
      label.length <= 63 &&
      /^[a-z0-9-]+$/.test(label) &&
      !label.startsWith("-") &&
      !label.endsWith("-")
  );
}

function stripPort(hostPort: string): string {
  const idx = hostPort.lastIndexOf(":");
  if (idx === -1) return hostPort;
  const port = hostPort.slice(idx + 1);
  if (/^\d{1,5}$/.test(port)) {
    return hostPort.slice(0, idx);
  }
  return hostPort;
}

/**
 * Validates and normalizes Click URL for customer push notifications.
 * - Optional: empty string is valid.
 * - Relative internal paths: e.g. "/orders", "/offers?cat=fruits" (blocks "//..." protocol-relative URLs).
 * - Explicit HTTPS/HTTP URLs: e.g. "https://zypsomart.in", "https://zypsomart.in/orders".
 * - Bare domains without protocol: e.g. "zypsomart.in", "zypsomart.in/offers" -> normalized to "https://zypsomart.in...".
 * - Rejects unsafe schemes (javascript:, data:, vbscript:, file:, ftp:, mailto:, tel:) and malformed domains.
 */
export function normalizeAndValidateClickUrl(raw: unknown): ClickUrlValidationResult {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return {
      valid: true,
      value: "",
      normalized: false,
      isRelative: false,
      isHttps: false
    };
  }

  if (trimmed.length > 2000) {
    return {
      valid: false,
      value: "",
      normalized: false,
      isRelative: false,
      isHttps: false,
      error: "Click URL must be under 2000 characters."
    };
  }

  if (CONTROL_OR_WHITESPACE_REGEX.test(trimmed)) {
    return {
      valid: false,
      value: "",
      normalized: false,
      isRelative: false,
      isHttps: false,
      error: "Click URL cannot contain spaces or line breaks."
    };
  }

  if (trimmed.startsWith("//")) {
    return {
      valid: false,
      value: "",
      normalized: false,
      isRelative: false,
      isHttps: false,
      error: "URLs cannot start with '//'. Use https:// or a single leading / path like /orders."
    };
  }

  if (trimmed.startsWith("/")) {
    if (trimmed.includes("\\")) {
      return {
        valid: false,
        value: "",
        normalized: false,
        isRelative: false,
        isHttps: false,
        error: "Relative Click URL path contains invalid backslashes."
      };
    }
    try {
      const parsedRelative = new URL(trimmed, "https://zypsomart.invalid");
      if (parsedRelative.origin !== "https://zypsomart.invalid") {
        return {
          valid: false,
          value: "",
          normalized: false,
          isRelative: false,
          isHttps: false,
          error: "Invalid relative path. Use a path like /orders or /offers."
        };
      }
      return {
        valid: true,
        value: trimmed,
        normalized: false,
        isRelative: true,
        isHttps: false
      };
    } catch {
      return {
        valid: false,
        value: "",
        normalized: false,
        isRelative: false,
        isHttps: false,
        error: "Invalid relative Click URL path."
      };
    }
  }

  let candidate = trimmed;
  let normalized = false;

  if (EXPLICIT_SCHEME_REGEX.test(trimmed)) {
    const scheme = trimmed.split(":")[0]!.toLowerCase();
    if (scheme !== "https" && scheme !== "http") {
      return {
        valid: false,
        value: "",
        normalized: false,
        isRelative: false,
        isHttps: false,
        error: `Unsupported URL scheme '${scheme}:'. Only https:// URLs or relative /paths are allowed.`
      };
    }
  } else {
    // Check if the input looks like a domain name (e.g., zypsomart.in or zypsomart.in/orders)
    const hostPortPart = trimmed.split(/[/?#]/)[0] || "";
    const hostOnly = stripPort(hostPortPart);
    if (!isValidHostname(hostOnly)) {
      return {
        valid: false,
        value: "",
        normalized: false,
        isRelative: false,
        isHttps: false,
        error:
          "Enter a valid URL (e.g. https://zypsomart.in or zypsomart.in) or a relative path starting with / (e.g. /orders)."
      };
    }
    const protocol = hostOnly.toLowerCase() === "localhost" ? "http://" : "https://";
    candidate = `${protocol}${trimmed}`;
    normalized = true;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return {
        valid: false,
        value: "",
        normalized: false,
        isRelative: false,
        isHttps: false,
        error: "Click URL must use https:// (or http://) or start with /."
      };
    }
    if (parsed.username || parsed.password) {
      return {
        valid: false,
        value: "",
        normalized: false,
        isRelative: false,
        isHttps: false,
        error: "Click URL cannot contain embedded username or password credentials."
      };
    }
    if (!isValidHostname(parsed.hostname)) {
      return {
        valid: false,
        value: "",
        normalized: false,
        isRelative: false,
        isHttps: false,
        error: "Click URL does not contain a valid domain name."
      };
    }

    return {
      valid: true,
      value: candidate,
      normalized,
      isRelative: false,
      isHttps: parsed.protocol === "https:"
    };
  } catch {
    return {
      valid: false,
      value: "",
      normalized: false,
      isRelative: false,
      isHttps: false,
      error: "Enter a valid URL (e.g. https://zypsomart.in) or relative path (e.g. /orders)."
    };
  }
}

/**
 * Validates optional notification image URL.
 * - Optional: empty string is valid.
 * - Must be a valid absolute https:// or http:// URL with a real hostname.
 */
export function validatePushMediaUrl(raw: unknown): MediaUrlValidationResult {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return { valid: true, value: "" };
  }

  if (trimmed.length > 2000) {
    return { valid: false, value: "", error: "Image URL must be under 2000 characters." };
  }

  if (CONTROL_OR_WHITESPACE_REGEX.test(trimmed)) {
    return { valid: false, value: "", error: "Image URL cannot contain spaces or line breaks." };
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return {
        valid: false,
        value: "",
        error: "Image URL must start with https:// or http:// (or leave blank)."
      };
    }
    if (parsed.username || parsed.password) {
      return {
        valid: false,
        value: "",
        error: "Image URL cannot contain embedded credentials."
      };
    }
    if (!isValidHostname(parsed.hostname)) {
      return {
        valid: false,
        value: "",
        error: "Image URL must have a valid domain name (e.g. https://zypsomart.in/banner.jpg)."
      };
    }
    return { valid: true, value: trimmed };
  } catch {
    return {
      valid: false,
      value: "",
      error: "Enter a valid image URL starting with https:// or http://, or leave this field empty."
    };
  }
}

export function isValidFcmTokenFormat(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const tok = raw.trim();
  if (tok.length < 20 || tok.length > 4096) return false;
  if (/\s/.test(tok)) return false;
  const lower = tok.toLowerCase();
  if (lower === "null" || lower === "undefined" || lower === "false" || lower === "true") {
    return false;
  }
  return true;
}

export const DEFAULT_USER_APP_URL = "https://zypsomart.in";
export const DEFAULT_USER_APP_PRODUCT_ROUTE = "/product/{slugOrId}";

/**
 * Builds an HTTPS product detail URL from an actual Firestore product document ID and optional slug.
 * Never fabricates IDs; returns empty string if productId is missing or base URL is invalid.
 */
export function buildProductDetailUrl(params: {
  productId: string;
  productSlug?: string;
  baseUrl?: string;
  routeTemplate?: string;
}): string {
  const cleanId = String(params.productId || "").trim();
  if (!cleanId) return "";

  const cleanSlug = String(params.productSlug || "").trim();
  const slugOrId = cleanSlug || cleanId;

  const rawBase = String(params.baseUrl || DEFAULT_USER_APP_URL).trim().replace(/\/+$/, "");
  const normalizedBase = normalizeAndValidateClickUrl(rawBase);
  if (!normalizedBase.valid || !normalizedBase.value || normalizedBase.isRelative) {
    return "";
  }

  let baseOriginUrl = normalizedBase.value;
  if (baseOriginUrl.startsWith("http://") && !baseOriginUrl.includes("localhost")) {
    baseOriginUrl = "https://" + baseOriginUrl.slice("http://".length);
  }

  const template = String(params.routeTemplate || DEFAULT_USER_APP_PRODUCT_ROUTE).trim() || DEFAULT_USER_APP_PRODUCT_ROUTE;
  let routePath = template
    .replace(/\{slugOrId\}/g, encodeURIComponent(slugOrId))
    .replace(/\{id\}/g, encodeURIComponent(cleanId))
    .replace(/\{slug\}/g, encodeURIComponent(slugOrId));

  if (!routePath.startsWith("/")) {
    routePath = "/" + routePath;
  }

  const fullUrl = `${baseOriginUrl}${routePath}`;
  const checked = normalizeAndValidateClickUrl(fullUrl);
  return checked.valid ? checked.value : "";
}

