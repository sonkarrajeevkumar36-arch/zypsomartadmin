import { auth } from "../firebase";

type AuthEventType = "pin_required" | "unauthorized";
type AuthEventListener = (event: { type: AuthEventType; message?: string }) => void;

// Strictly in-memory admin session token (never persisted in localStorage/sessionStorage)
let inMemoryAdminSessionToken: string | null = null;
const listeners = new Set<AuthEventListener>();

export function setAdminSessionToken(token: string | null): void {
  inMemoryAdminSessionToken = token && typeof token === "string" ? token.trim() : null;
}

export function getAdminSessionToken(): string | null {
  return inMemoryAdminSessionToken;
}

export function clearAdminSessionToken(): void {
  inMemoryAdminSessionToken = null;
}

export function subscribeAdminAuthEvents(listener: AuthEventListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitAuthEvent(type: AuthEventType, message?: string): void {
  for (const listener of listeners) {
    try {
      listener({ type, message });
    } catch {}
  }
}

export async function adminFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers || {});

  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) {
        headers.set("Authorization", `Bearer ${idToken}`);
      }
    } catch {}
  }

  if (inMemoryAdminSessionToken) {
    headers.set("X-Admin-Session", inMemoryAdminSessionToken);
  }

  const response = await fetch(input, {
    ...init,
    headers,
    credentials: "include"
  });

  if (response.status === 401 || response.status === 403) {
    try {
      const payload = await response.clone().json();
      if (payload?.unauthorized) {
        clearAdminSessionToken();
        emitAuthEvent("unauthorized", payload.error);
      } else if (payload?.pinRequired) {
        clearAdminSessionToken();
        emitAuthEvent("pin_required", payload.error);
      }
    } catch {}
  }

  return response;
}
