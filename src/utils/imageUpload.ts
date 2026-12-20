import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { storage } from "../firebase";

export interface CompressedImageResult {
  dataUrl: string;
  blob: Blob;
  sizeBytes: number;
  width: number;
  height: number;
  mimeType: string;
}

export interface UploadedProductImageResult {
  url: string;
  source: "firebase-storage" | "inline-fallback";
  sizeBytes: number;
  warning?: string;
}

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif"
]);

const MAX_RAW_FILE_BYTES = 10 * 1024 * 1024; // 10 MB before compression
const TARGET_MAX_DATA_URL_BYTES = 240 * 1024; // ~240 KB target for fast User App & Firestore sync
const HARD_MAX_DATA_URL_BYTES = 600 * 1024; // Safely under Firestore 1 MiB document limit

export function validateImageFile(file: File): { valid: true } | { valid: false; error: string } {
  if (!file) {
    return { valid: false, error: "Please select an image file." };
  }
  const type = (file.type || "").toLowerCase();
  if (!ALLOWED_IMAGE_MIME_TYPES.has(type) && !/\.(jpe?g|png|webp|gif)$/i.test(file.name || "")) {
    return { valid: false, error: "Only JPG, PNG, WebP, or GIF images are supported." };
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    return { valid: false, error: "Image is too large (max 10 MB). Please choose a smaller photo." };
  }
  if (file.size === 0) {
    return { valid: false, error: "Selected image file is empty." };
  }
  return { valid: true };
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not read this image file. Please try another photo."));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Failed to read image file."));
    };
    reader.onerror = () => reject(new Error("Failed to read image file."));
    reader.readAsDataURL(file);
  });
}

function dataUrlToBlob(dataUrl: string): Blob {
  const parts = dataUrl.split(",");
  const meta = parts[0] || "";
  const base64 = parts[1] || "";
  const mimeMatch = meta.match(/data:([^;]+);base64/i);
  const mime = mimeMatch ? mimeMatch[1] : "image/jpeg";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/**
 * Compresses a selected product image into a universally compatible JPEG
 * (supported by all browsers, Android WebViews, iOS Safari, Push Notifications & User App).
 */
export async function compressProductImage(
  file: File,
  maxDimension = 800
): Promise<CompressedImageResult> {
  const check = validateImageFile(file);
  if (check.valid === false) {
    throw new Error(check.error);
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(rawDataUrl);

  const naturalWidth = img.naturalWidth || img.width || 1;
  const naturalHeight = img.naturalHeight || img.height || 1;

  const scale = Math.min(1, maxDimension / Math.max(naturalWidth, naturalHeight));
  let width = Math.max(1, Math.round(naturalWidth * scale));
  let height = Math.max(1, Math.round(naturalHeight * scale));

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Image processing is not supported in this browser.");
  }

  // Always output universal JPEG so every User App / WebView / Notification renders it reliably
  const outputMime = "image/jpeg";

  const renderDataUrl = (w: number, h: number, quality: number): string => {
    canvas.width = w;
    canvas.height = h;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL(outputMime, quality);
  };

  let quality = 0.84;
  let dataUrl = renderDataUrl(width, height, quality);

  let attempts = 0;
  while (dataUrl.length > TARGET_MAX_DATA_URL_BYTES && attempts < 6) {
    attempts += 1;
    if (quality > 0.56) {
      quality = Math.max(0.5, quality - 0.1);
    } else {
      width = Math.max(280, Math.round(width * 0.82));
      height = Math.max(280, Math.round(height * 0.82));
    }
    dataUrl = renderDataUrl(width, height, quality);
  }

  if (dataUrl.length > HARD_MAX_DATA_URL_BYTES) {
    throw new Error("Compressed image is still too large. Please choose a simpler or smaller photo.");
  }

  const blob = dataUrlToBlob(dataUrl);

  return {
    dataUrl,
    blob,
    sizeBytes: blob.size,
    width,
    height,
    mimeType: outputMime
  };
}

/**
 * Uploads a product image (either a raw compressed Blob or an existing data:image/* preview URL)
 * to Firebase Storage so the Customer/User App gets a real public HTTPS download URL.
 * Falls back cleanly to the compact JPEG data URL if Firebase Storage rules aren't enabled yet.
 */
export async function uploadProductImageForUserApp(params: {
  productId: string;
  imageInput: string | Blob;
}): Promise<UploadedProductImageResult> {
  const safeId = String(params.productId || "item")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 80) || "item";

  let blob: Blob;
  let fallbackDataUrl: string;

  if (typeof params.imageInput === "string") {
    const trimmed = params.imageInput.trim();
    if (!trimmed.startsWith("data:image/")) {
      return {
        url: trimmed,
        source: "firebase-storage",
        sizeBytes: 0
      };
    }
    fallbackDataUrl = trimmed;
    blob = dataUrlToBlob(trimmed);
  } else {
    blob = params.imageInput;
    fallbackDataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
      reader.onerror = () => reject(new Error("Failed to read compressed image."));
      reader.readAsDataURL(blob);
    });
  }

  const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
  const storagePath = `products/${safeId}/img_${Date.now()}.${ext}`;

  try {
    const storageRef = ref(storage, storagePath);
    const snapshot = await uploadBytes(storageRef, blob, {
      contentType: blob.type || "image/jpeg",
      cacheControl: "public,max-age=31536000,immutable"
    });
    const downloadUrl = await getDownloadURL(snapshot.ref);
    return {
      url: downloadUrl,
      source: "firebase-storage",
      sizeBytes: blob.size
    };
  } catch (err: any) {
    const code = String(err?.code || "");
    console.warn("[ProductImageUpload] Firebase Storage upload unavailable, using inline JPEG fallback:", code || err?.message);
    return {
      url: fallbackDataUrl,
      source: "inline-fallback",
      sizeBytes: blob.size,
      warning:
        code === "storage/unauthorized"
          ? "Firebase Storage rules pending — saved compressed photo directly to Firestore."
          : "Saved compressed photo directly to Firestore."
    };
  }
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}
