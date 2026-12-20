export type VehicleType = "Bike" | "Toto";

export type RideBookingStatus =
  | "pending"
  | "accepted"
  | "driver_on_the_way"
  | "ride_started"
  | "completed"
  | "rejected"
  | "cancelled";

export const DEFAULT_RIDE_PER_KM_CHARGE = 10;
export const MAX_RIDE_PER_KM_CHARGE = 500;
export const MAX_MINIMUM_RIDE_FARE = 5000;
export const MAX_BOOKING_DISTANCE_KM = 1000;

export const VEHICLE_TYPES: readonly VehicleType[] = ["Bike", "Toto"] as const;

export const RIDE_BOOKING_STATUSES: readonly RideBookingStatus[] = [
  "pending",
  "accepted",
  "driver_on_the_way",
  "ride_started",
  "completed",
  "rejected",
  "cancelled"
] as const;

export const RIDE_STATUS_LABELS: Record<RideBookingStatus, string> = {
  pending: "Pending",
  accepted: "Accepted",
  driver_on_the_way: "Driver on the Way",
  ride_started: "Ride Started",
  completed: "Completed",
  rejected: "Rejected",
  cancelled: "Cancelled"
};

export const RIDE_NEXT_STATUS: Partial<Record<RideBookingStatus, RideBookingStatus>> = {
  pending: "accepted",
  accepted: "driver_on_the_way",
  driver_on_the_way: "ride_started",
  ride_started: "completed"
};

export const RIDE_NEXT_ACTION_LABEL: Partial<Record<RideBookingStatus, string>> = {
  pending: "Accept Ride",
  accepted: "Driver on the Way",
  driver_on_the_way: "Start Ride",
  ride_started: "Complete Ride"
};

export const ALLOWED_RIDE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
export const MOBILE_NUMBER_REGEX = /^[0-9]{10,15}$/;
export const VEHICLE_NUMBER_REGEX = /^[A-Z0-9\s-]{4,20}$/;

export function isValidRideDocId(id: unknown): id is string {
  return typeof id === "string" && ALLOWED_RIDE_ID_REGEX.test(id);
}

export function normalizeMobileNumber(raw: unknown): string {
  const digits = String(raw || "").replace(/\D/g, "");
  // Strip Indian +91 / leading 91 prefix when 12 digits are supplied
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  return digits;
}

export function normalizeVehicleNumber(raw: unknown): string {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

export function normalizeVehicleType(raw: unknown): VehicleType | null {
  const cleaned = String(raw || "").trim().toLowerCase();
  if (cleaned === "bike") return "Bike";
  if (cleaned === "toto" || cleaned === "e-rickshaw" || cleaned === "auto") return "Toto";
  return null;
}

export function normalizeRideStatus(raw: unknown): RideBookingStatus {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  switch (cleaned) {
    case "accepted":
    case "confirmed":
    case "approved":
      return "accepted";
    case "driver_on_the_way":
    case "on_the_way":
    case "en_route":
    case "arriving":
      return "driver_on_the_way";
    case "ride_started":
    case "started":
    case "in_progress":
    case "ongoing":
      return "ride_started";
    case "completed":
    case "finished":
    case "done":
      return "completed";
    case "rejected":
    case "declined":
      return "rejected";
    case "cancelled":
    case "canceled":
      return "cancelled";
    default:
      return "pending";
  }
}

export function parseBoundedAmount(
  raw: unknown,
  min: number,
  max: number
): { ok: true; value: number } | { ok: false } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: false };
  }
  const num = typeof raw === "string" ? Number(raw.trim()) : raw;
  if (typeof num !== "number" || !Number.isFinite(num) || num < min || num > max) {
    return { ok: false };
  }
  return { ok: true, value: Math.round(num * 100) / 100 };
}

export function calculateRideFare(
  distanceKm: number,
  perKmCharge: number,
  minimumFare = 0
): number {
  const safeDistance = Number.isFinite(distanceKm) && distanceKm > 0 ? distanceKm : 0;
  const safeRate = Number.isFinite(perKmCharge) && perKmCharge >= 0 ? perKmCharge : DEFAULT_RIDE_PER_KM_CHARGE;
  const safeMin = Number.isFinite(minimumFare) && minimumFare >= 0 ? minimumFare : 0;
  const computed = Math.round(safeDistance * safeRate * 100) / 100;
  return Math.max(safeMin, computed);
}

export interface ValidatedDriverPayload {
  name: string;
  mobile: string;
  vehicleType: VehicleType;
  vehicleNumber: string;
  perKmCharge: number;
  isAvailable: boolean;
}

export function validateDriverPayload(
  input: any,
  defaultPerKmCharge: number = DEFAULT_RIDE_PER_KM_CHARGE
): { valid: true; data: ValidatedDriverPayload } | { valid: false; error: string } {
  const name = String(input?.name || "").trim();
  if (name.length < 2 || name.length > 100) {
    return { valid: false, error: "Driver name must be between 2 and 100 characters." };
  }

  const mobile = normalizeMobileNumber(input?.mobile);
  if (!MOBILE_NUMBER_REGEX.test(mobile)) {
    return { valid: false, error: "Enter a valid 10-digit mobile number." };
  }

  const vehicleType = normalizeVehicleType(input?.vehicleType);
  if (!vehicleType) {
    return { valid: false, error: "Vehicle type must be Bike or Toto." };
  }

  const vehicleNumber = normalizeVehicleNumber(input?.vehicleNumber);
  if (vehicleNumber.length < 4 || vehicleNumber.length > 20 || !VEHICLE_NUMBER_REGEX.test(vehicleNumber)) {
    return { valid: false, error: "Enter a valid vehicle number (e.g., UP 65 AB 1234)." };
  }

  const rawRate =
    input?.perKmCharge === undefined || input?.perKmCharge === null || input?.perKmCharge === ""
      ? defaultPerKmCharge
      : input.perKmCharge;
  const rateCheck = parseBoundedAmount(rawRate, 0, MAX_RIDE_PER_KM_CHARGE);
  if (!rateCheck.ok) {
    return {
      valid: false,
      error: `Per KM charge must be a valid amount between ₹0 and ₹${MAX_RIDE_PER_KM_CHARGE}.`
    };
  }

  const isAvailable = typeof input?.isAvailable === "boolean" ? input.isAvailable : true;

  return {
    valid: true,
    data: {
      name,
      mobile,
      vehicleType,
      vehicleNumber,
      perKmCharge: rateCheck.value,
      isAvailable
    }
  };
}

export interface ValidatedRideFareSettings {
  defaultPerKmCharge: number;
  bikePerKmCharge: number;
  totoPerKmCharge: number;
  minimumFare: number;
}

export function validateRideFareSettings(
  input: any
): { valid: true; data: ValidatedRideFareSettings } | { valid: false; error: string } {
  const defaultCheck = parseBoundedAmount(input?.defaultPerKmCharge, 0, MAX_RIDE_PER_KM_CHARGE);
  if (!defaultCheck.ok) {
    return {
      valid: false,
      error: `Default per KM fare must be a number between ₹0 and ₹${MAX_RIDE_PER_KM_CHARGE}.`
    };
  }

  const bikeRaw =
    input?.bikePerKmCharge === undefined || input?.bikePerKmCharge === null || input?.bikePerKmCharge === ""
      ? defaultCheck.value
      : input.bikePerKmCharge;
  const bikeCheck = parseBoundedAmount(bikeRaw, 0, MAX_RIDE_PER_KM_CHARGE);
  if (!bikeCheck.ok) {
    return {
      valid: false,
      error: `Bike per KM fare must be between ₹0 and ₹${MAX_RIDE_PER_KM_CHARGE}.`
    };
  }

  const totoRaw =
    input?.totoPerKmCharge === undefined || input?.totoPerKmCharge === null || input?.totoPerKmCharge === ""
      ? defaultCheck.value
      : input.totoPerKmCharge;
  const totoCheck = parseBoundedAmount(totoRaw, 0, MAX_RIDE_PER_KM_CHARGE);
  if (!totoCheck.ok) {
    return {
      valid: false,
      error: `Toto per KM fare must be between ₹0 and ₹${MAX_RIDE_PER_KM_CHARGE}.`
    };
  }

  const minRaw =
    input?.minimumFare === undefined || input?.minimumFare === null || input?.minimumFare === ""
      ? 0
      : input.minimumFare;
  const minCheck = parseBoundedAmount(minRaw, 0, MAX_MINIMUM_RIDE_FARE);
  if (!minCheck.ok) {
    return {
      valid: false,
      error: `Minimum fare must be between ₹0 and ₹${MAX_MINIMUM_RIDE_FARE}.`
    };
  }

  return {
    valid: true,
    data: {
      defaultPerKmCharge: defaultCheck.value,
      bikePerKmCharge: bikeCheck.value,
      totoPerKmCharge: totoCheck.value,
      minimumFare: minCheck.value
    }
  };
}
