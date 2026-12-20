import React, { useMemo, useState } from "react";
import {
  Bike,
  CarFront,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  IndianRupee,
  MapPin,
  Navigation,
  Phone,
  Play,
  Plus,
  RefreshCcw,
  Search,
  Settings2,
  Trash2,
  UserCheck,
  UserPlus,
  X,
  XCircle,
  AlertTriangle,
  Flag,
  ToggleLeft,
  ToggleRight
} from "lucide-react";
import type { Driver, RideBooking, RideBookingStatus, RideFareSettings, VehicleType } from "../types";
import {
  DEFAULT_RIDE_PER_KM_CHARGE,
  RIDE_NEXT_ACTION_LABEL,
  RIDE_NEXT_STATUS,
  RIDE_STATUS_LABELS,
  calculateRideFare,
  normalizeMobileNumber,
  normalizeRideStatus,
  normalizeVehicleNumber,
  validateDriverPayload,
  validateRideFareSettings
} from "../../shared/rideValidation";

interface RideManagementViewProps {
  drivers: Driver[];
  bookings: RideBooking[];
  fareSettings: RideFareSettings;
  isLoading: boolean;
  syncError: string | null;
  searchQuery: string;
  onRefresh: () => void;
  onCreateDriver: (payload: {
    name: string;
    mobile: string;
    vehicleType: VehicleType;
    vehicleNumber: string;
    perKmCharge: number;
    isAvailable: boolean;
  }) => Promise<void>;
  onUpdateDriver: (
    driverId: string,
    payload: {
      name: string;
      mobile: string;
      vehicleType: VehicleType;
      vehicleNumber: string;
      perKmCharge: number;
      isAvailable: boolean;
    }
  ) => Promise<void>;
  onToggleDriverAvailability: (driver: Driver) => Promise<void>;
  onDeleteDriver: (driverId: string) => Promise<void>;
  onSaveFareSettings: (payload: {
    defaultPerKmCharge: number;
    bikePerKmCharge: number;
    totoPerKmCharge: number;
    minimumFare: number;
  }) => Promise<void>;
  onAssignDriver: (booking: RideBooking, driver: Driver) => Promise<void>;
  onUpdateBookingStatus: (
    bookingId: string,
    status: RideBookingStatus,
    options?: { rejectionReason?: string }
  ) => Promise<void>;
  onDeleteBooking: (bookingId: string) => Promise<void>;
}

const BOOKING_FLOW_STEPS: { key: RideBookingStatus; label: string }[] = [
  { key: "accepted", label: "Accepted" },
  { key: "driver_on_the_way", label: "On the Way" },
  { key: "ride_started", label: "Started" },
  { key: "completed", label: "Completed" }
];

function getStatusRank(status: RideBookingStatus): number {
  switch (status) {
    case "accepted":
      return 1;
    case "driver_on_the_way":
      return 2;
    case "ride_started":
      return 3;
    case "completed":
      return 4;
    default:
      return 0;
  }
}

function getStatusBadgeClasses(status: RideBookingStatus): string {
  switch (status) {
    case "pending":
      return "bg-amber-50 text-amber-800 border-amber-200";
    case "accepted":
      return "bg-emerald-50 text-emerald-800 border-emerald-200";
    case "driver_on_the_way":
      return "bg-blue-50 text-blue-800 border-blue-200";
    case "ride_started":
      return "bg-indigo-50 text-indigo-800 border-indigo-200";
    case "completed":
      return "bg-emerald-100 text-emerald-900 border-emerald-300";
    case "rejected":
      return "bg-red-50 text-red-700 border-red-200";
    case "cancelled":
      return "bg-slate-100 text-slate-600 border-slate-300";
    default:
      return "bg-slate-100 text-slate-700 border-slate-200";
  }
}

function formatRideTimestamp(val: any): string {
  if (!val) return "Just now";
  let date: Date | null = null;
  if (typeof val?.toDate === "function") {
    date = val.toDate();
  } else if (typeof val?.seconds === "number") {
    date = new Date(val.seconds * 1000);
  } else if (typeof val === "number") {
    date = new Date(val);
  } else if (typeof val === "string") {
    const parsed = new Date(val);
    if (!Number.isNaN(parsed.getTime())) date = parsed;
  }
  if (!date) return "—";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  });
}

function VehicleBadge({ type }: { type: VehicleType }) {
  const isBike = type === "Bike";
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold border ${
        isBike
          ? "bg-sky-50 text-sky-800 border-sky-200"
          : "bg-emerald-50 text-emerald-800 border-emerald-200"
      }`}
    >
      {isBike ? <Bike size={12} className="shrink-0" /> : <CarFront size={12} className="shrink-0" />}
      <span>{type}</span>
    </span>
  );
}

export const RideManagementView: React.FC<RideManagementViewProps> = ({
  drivers,
  bookings,
  fareSettings,
  isLoading,
  syncError,
  searchQuery,
  onRefresh,
  onCreateDriver,
  onUpdateDriver,
  onToggleDriverAvailability,
  onDeleteDriver,
  onSaveFareSettings,
  onAssignDriver,
  onUpdateBookingStatus,
  onDeleteBooking
}) => {
  const [subTab, setSubTab] = useState<"bookings" | "drivers">("bookings");
  const [bookingStatusFilter, setBookingStatusFilter] = useState<"all" | RideBookingStatus>("all");
  const [vehicleFilter, setVehicleFilter] = useState<"all" | VehicleType>("all");
  const [driverAvailabilityFilter, setDriverAvailabilityFilter] = useState<"all" | "available" | "offline">("all");
  const [localSearch, setLocalSearch] = useState("");

  // Driver Add/Edit Modal state
  const [showDriverModal, setShowDriverModal] = useState(false);
  const [editingDriver, setEditingDriver] = useState<Driver | null>(null);
  const [driverForm, setDriverForm] = useState({
    name: "",
    mobile: "",
    vehicleType: "Bike" as VehicleType,
    vehicleNumber: "",
    perKmCharge: String(fareSettings.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE),
    isAvailable: true
  });
  const [driverFormError, setDriverFormError] = useState("");
  const [isSavingDriver, setIsSavingDriver] = useState(false);
  const [togglingDriverId, setTogglingDriverId] = useState<string | null>(null);

  // Fare Settings Modal state
  const [showFareModal, setShowFareModal] = useState(false);
  const [fareForm, setFareForm] = useState({
    defaultPerKmCharge: String(fareSettings.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE),
    bikePerKmCharge: String(fareSettings.bikePerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE),
    totoPerKmCharge: String(fareSettings.totoPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE),
    minimumFare: String(fareSettings.minimumFare ?? 0)
  });
  const [fareFormError, setFareFormError] = useState("");
  const [isSavingFare, setIsSavingFare] = useState(false);

  // Assign Driver Modal state
  const [bookingToAssign, setBookingToAssign] = useState<RideBooking | null>(null);
  const [assigningDriverId, setAssigningDriverId] = useState<string | null>(null);

  // Reject Ride Modal state
  const [bookingToReject, setBookingToReject] = useState<RideBooking | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [updatingBookingId, setUpdatingBookingId] = useState<string | null>(null);

  // Delete Confirmation Modal state
  const [deleteTarget, setDeleteTarget] = useState<
    { type: "driver"; item: Driver } | { type: "booking"; item: RideBooking } | null
  >(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const combinedSearch = (localSearch.trim() || searchQuery.trim()).toLowerCase();

  // KPI metrics
  const stats = useMemo(() => {
    let pending = 0;
    let active = 0;
    let completed = 0;
    for (const b of bookings) {
      const s = normalizeRideStatus(b.status);
      if (s === "pending") pending += 1;
      else if (s === "accepted" || s === "driver_on_the_way" || s === "ride_started") active += 1;
      else if (s === "completed") completed += 1;
    }
    const availableDrivers = drivers.filter((d) => d.isAvailable).length;
    const bikeCount = drivers.filter((d) => d.vehicleType === "Bike").length;
    const totoCount = drivers.filter((d) => d.vehicleType === "Toto").length;
    return { pending, active, completed, availableDrivers, bikeCount, totoCount };
  }, [bookings, drivers]);

  const filteredBookings = useMemo(() => {
    return bookings.filter((b) => {
      const status = normalizeRideStatus(b.status);
      if (bookingStatusFilter !== "all" && status !== bookingStatusFilter) return false;
      if (vehicleFilter !== "all" && b.vehicleType !== vehicleFilter) return false;
      if (combinedSearch) {
        const hay = [
          b.id,
          b.customerName,
          b.customerPhone,
          b.pickupLocation,
          b.dropLocation,
          b.driverName,
          b.driverMobile,
          b.driverVehicleNumber,
          b.vehicleType
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(combinedSearch)) return false;
      }
      return true;
    });
  }, [bookings, bookingStatusFilter, vehicleFilter, combinedSearch]);

  const filteredDrivers = useMemo(() => {
    return drivers.filter((d) => {
      if (vehicleFilter !== "all" && d.vehicleType !== vehicleFilter) return false;
      if (driverAvailabilityFilter === "available" && !d.isAvailable) return false;
      if (driverAvailabilityFilter === "offline" && d.isAvailable) return false;
      if (combinedSearch) {
        const hay = [d.id, d.name, d.mobile, d.vehicleType, d.vehicleNumber]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(combinedSearch)) return false;
      }
      return true;
    });
  }, [drivers, vehicleFilter, driverAvailabilityFilter, combinedSearch]);

  const rankedDriversForAssign = useMemo(() => {
    if (!bookingToAssign) return drivers;
    return [...drivers].sort((a, b) => {
      const aMatch = a.vehicleType === bookingToAssign.vehicleType ? 1 : 0;
      const bMatch = b.vehicleType === bookingToAssign.vehicleType ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      const aAvail = a.isAvailable ? 1 : 0;
      const bAvail = b.isAvailable ? 1 : 0;
      if (aAvail !== bAvail) return bAvail - aAvail;
      return a.name.localeCompare(b.name);
    });
  }, [drivers, bookingToAssign]);

  const openAddDriverModal = () => {
    setEditingDriver(null);
    setDriverForm({
      name: "",
      mobile: "",
      vehicleType: "Bike",
      vehicleNumber: "",
      perKmCharge: String(fareSettings.bikePerKmCharge ?? fareSettings.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE),
      isAvailable: true
    });
    setDriverFormError("");
    setShowDriverModal(true);
  };

  const openEditDriverModal = (driver: Driver) => {
    setEditingDriver(driver);
    setDriverForm({
      name: driver.name,
      mobile: driver.mobile,
      vehicleType: driver.vehicleType,
      vehicleNumber: driver.vehicleNumber,
      perKmCharge: String(driver.perKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE),
      isAvailable: Boolean(driver.isAvailable)
    });
    setDriverFormError("");
    setShowDriverModal(true);
  };

  const handleVehicleTypeChangeInModal = (nextType: VehicleType) => {
    setDriverForm((prev) => {
      const currentRate = prev.perKmCharge.trim();
      const wasBikeDefault = currentRate === String(fareSettings.bikePerKmCharge ?? fareSettings.defaultPerKmCharge);
      const wasTotoDefault = currentRate === String(fareSettings.totoPerKmCharge ?? fareSettings.defaultPerKmCharge);
      const shouldAutoUpdateRate = !editingDriver && (!currentRate || wasBikeDefault || wasTotoDefault);
      const nextDefaultRate =
        nextType === "Bike"
          ? fareSettings.bikePerKmCharge ?? fareSettings.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE
          : fareSettings.totoPerKmCharge ?? fareSettings.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE;

      return {
        ...prev,
        vehicleType: nextType,
        perKmCharge: shouldAutoUpdateRate ? String(nextDefaultRate) : prev.perKmCharge
      };
    });
  };

  const handleSubmitDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    setDriverFormError("");

    const check = validateDriverPayload(
      {
        ...driverForm,
        mobile: normalizeMobileNumber(driverForm.mobile),
        vehicleNumber: normalizeVehicleNumber(driverForm.vehicleNumber)
      },
      fareSettings.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE
    );
    if (check.valid === false) {
      setDriverFormError(check.error);
      return;
    }

    setIsSavingDriver(true);
    try {
      if (editingDriver) {
        await onUpdateDriver(editingDriver.id, check.data);
      } else {
        await onCreateDriver(check.data);
      }
      setShowDriverModal(false);
      setEditingDriver(null);
    } catch (err: any) {
      setDriverFormError(err?.message || "Failed to save driver details.");
    } finally {
      setIsSavingDriver(false);
    }
  };

  const openFareSettingsModal = () => {
    setFareForm({
      defaultPerKmCharge: String(fareSettings.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE),
      bikePerKmCharge: String(fareSettings.bikePerKmCharge ?? fareSettings.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE),
      totoPerKmCharge: String(fareSettings.totoPerKmCharge ?? fareSettings.defaultPerKmCharge ?? DEFAULT_RIDE_PER_KM_CHARGE),
      minimumFare: String(fareSettings.minimumFare ?? 0)
    });
    setFareFormError("");
    setShowFareModal(true);
  };

  const handleSubmitFare = async (e: React.FormEvent) => {
    e.preventDefault();
    setFareFormError("");
    const check = validateRideFareSettings(fareForm);
    if (check.valid === false) {
      setFareFormError(check.error);
      return;
    }

    setIsSavingFare(true);
    try {
      await onSaveFareSettings(check.data);
      setShowFareModal(false);
    } catch (err: any) {
      setFareFormError(err?.message || "Failed to save ride fare settings.");
    } finally {
      setIsSavingFare(false);
    }
  };

  const handleToggleAvailability = async (driver: Driver) => {
    setTogglingDriverId(driver.id);
    try {
      await onToggleDriverAvailability(driver);
    } finally {
      setTogglingDriverId(null);
    }
  };

  const handleAssignDriverClick = async (driver: Driver) => {
    if (!bookingToAssign) return;
    setAssigningDriverId(driver.id);
    try {
      await onAssignDriver(bookingToAssign, driver);
      setBookingToAssign(null);
    } finally {
      setAssigningDriverId(null);
    }
  };

  const handleStatusChange = async (bookingId: string, nextStatus: RideBookingStatus, reason?: string) => {
    setUpdatingBookingId(bookingId);
    try {
      await onUpdateBookingStatus(bookingId, nextStatus, reason ? { rejectionReason: reason } : undefined);
      if (nextStatus === "rejected") {
        setBookingToReject(null);
        setRejectionReason("");
      }
    } finally {
      setUpdatingBookingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      if (deleteTarget.type === "driver") {
        await onDeleteDriver(deleteTarget.item.id);
      } else {
        await onDeleteBooking(deleteTarget.item.id);
      }
      setDeleteTarget(null);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Sync Permission Error Notice (if Firestore rules haven't been published yet) */}
      {syncError && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 text-amber-900">
          <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
          <div className="text-xs leading-relaxed">
            <p className="font-bold">Firestore Sync Notice</p>
            <p className="text-amber-800 mt-0.5">{syncError}</p>
          </div>
        </div>
      )}

      {/* Compact KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
              Pending Rides
            </span>
            <Clock size={16} className="text-amber-500" />
          </div>
          <p className="text-2xl font-black text-slate-900 mt-1.5 tabular-nums">{stats.pending}</p>
          <p className="text-[11px] text-slate-500 mt-0.5">Awaiting confirmation</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
              Active Rides
            </span>
            <Navigation size={16} className="text-blue-600" />
          </div>
          <p className="text-2xl font-black text-slate-900 mt-1.5 tabular-nums">{stats.active}</p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {stats.completed} completed
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
              Drivers Online
            </span>
            <UserCheck size={16} className="text-emerald-600" />
          </div>
          <p className="text-2xl font-black text-slate-900 mt-1.5 tabular-nums">
            {stats.availableDrivers}
            <span className="text-sm font-semibold text-slate-400"> / {drivers.length}</span>
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {stats.bikeCount} Bike · {stats.totoCount} Toto
          </p>
        </div>

        <button
          type="button"
          onClick={openFareSettingsModal}
          className="text-left bg-emerald-50/70 hover:bg-emerald-50 rounded-2xl border border-emerald-200 p-4 shadow-xs transition-colors cursor-pointer group"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-emerald-800 uppercase tracking-wider">
              Default Fare
            </span>
            <Settings2 size={16} className="text-emerald-600 group-hover:rotate-45 transition-transform" />
          </div>
          <p className="text-2xl font-black text-emerald-800 mt-1.5 tabular-nums">
            ₹{fareSettings.defaultPerKmCharge}
            <span className="text-xs font-bold text-emerald-700">/km</span>
          </p>
          <p className="text-[11px] text-emerald-700 font-semibold mt-0.5">
            Click to update fare
          </p>
        </button>
      </div>

      {/* Section Sub-Nav & Primary Actions */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-3 sm:p-4 shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl w-fit">
            <button
              type="button"
              onClick={() => setSubTab("bookings")}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                subTab === "bookings"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Navigation size={14} />
              <span>Ride Bookings</span>
              {stats.pending > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-white text-[10px] font-black leading-none">
                  {stats.pending}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSubTab("drivers")}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                subTab === "drivers"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Bike size={14} />
              <span>Drivers & Vehicles</span>
              <span className="px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-black leading-none">
                {drivers.length}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={openFareSettingsModal}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold transition-colors cursor-pointer"
            >
              <IndianRupee size={14} />
              <span>Set Fare (₹{fareSettings.defaultPerKmCharge}/km)</span>
            </button>

            <button
              type="button"
              onClick={openAddDriverModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm shadow-emerald-600/20 transition-all cursor-pointer active:scale-95"
            >
              <Plus size={15} />
              <span>Add Driver</span>
            </button>

            <button
              type="button"
              onClick={onRefresh}
              disabled={isLoading}
              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 transition-colors cursor-pointer disabled:opacity-50"
              title="Refresh live ride data"
            >
              <RefreshCcw size={15} className={isLoading ? "animate-spin text-emerald-600" : ""} />
            </button>
          </div>
        </div>

        {/* Filters Row */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 pt-2.5 border-t border-slate-100">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
            {subTab === "bookings" ? (
              <>
                {(
                  [
                    ["all", "All"],
                    ["pending", "Pending"],
                    ["accepted", "Accepted"],
                    ["driver_on_the_way", "On the Way"],
                    ["ride_started", "Started"],
                    ["completed", "Completed"],
                    ["rejected", "Rejected"]
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setBookingStatusFilter(key)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold shrink-0 border transition-colors cursor-pointer ${
                      bookingStatusFilter === key
                        ? "bg-slate-900 text-white border-slate-900"
                        : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </>
            ) : (
              <>
                {(
                  [
                    ["all", "All Drivers"],
                    ["available", "Available"],
                    ["offline", "Offline"]
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDriverAvailabilityFilter(key)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold shrink-0 border transition-colors cursor-pointer ${
                      driverAvailabilityFilter === key
                        ? "bg-slate-900 text-white border-slate-900"
                        : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <select
              value={vehicleFilter}
              onChange={(e) => setVehicleFilter(e.target.value as "all" | VehicleType)}
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-700 outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer"
            >
              <option value="all">All Vehicles</option>
              <option value="Bike">Bike Only</option>
              <option value="Toto">Toto Only</option>
            </select>

            <div className="relative w-44 sm:w-52">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={localSearch}
                onChange={(e) => setLocalSearch(e.target.value)}
                placeholder={subTab === "bookings" ? "Filter bookings..." : "Filter drivers..."}
                className="w-full pl-8 pr-7 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium outline-none focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
              />
              {localSearch && (
                <button
                  type="button"
                  onClick={() => setLocalSearch("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Content Area */}
      {isLoading && bookings.length === 0 && drivers.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-12 flex flex-col items-center justify-center text-center">
          <div className="animate-spin rounded-full h-9 w-9 border-b-2 border-emerald-600" />
          <p className="text-xs font-semibold text-slate-500 mt-3">
            Syncing Bike & Toto data from Firebase...
          </p>
        </div>
      ) : subTab === "bookings" ? (
        filteredBookings.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
              <Navigation size={22} />
            </div>
            <h3 className="text-base font-extrabold text-slate-900 mt-3">
              {bookings.length === 0 ? "No ride bookings yet" : "No matching ride bookings"}
            </h3>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              {bookings.length === 0
                ? "Customer Bike & Toto booking requests from Firestore will appear here in real time. Make sure your drivers and per-km fare are configured."
                : "Try switching the status or vehicle filter, or clearing your search query."}
            </p>
            {bookings.length === 0 && (
              <div className="flex items-center justify-center gap-2 mt-4">
                <button
                  type="button"
                  onClick={() => setSubTab("drivers")}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
                >
                  Manage Drivers ({drivers.length})
                </button>
                <button
                  type="button"
                  onClick={openAddDriverModal}
                  className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                >
                  Add Driver
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {filteredBookings.map((booking) => {
              const status = normalizeRideStatus(booking.status);
              const nextStatus = RIDE_NEXT_STATUS[status];
              const nextLabel = RIDE_NEXT_ACTION_LABEL[status];
              const rank = getStatusRank(status);
              const isBusy = updatingBookingId === booking.id;
              const displayedFare =
                typeof booking.finalFare === "number"
                  ? booking.finalFare
                  : typeof booking.estimatedFare === "number"
                  ? booking.estimatedFare
                  : typeof booking.distanceKm === "number" && booking.distanceKm > 0
                  ? calculateRideFare(booking.distanceKm, booking.perKmCharge, fareSettings.minimumFare)
                  : null;

              return (
                <div
                  key={booking.id}
                  className={`bg-white rounded-2xl border shadow-xs p-5 space-y-4 transition-shadow hover:shadow-md ${
                    status === "pending"
                      ? "border-amber-300 ring-2 ring-amber-100/60"
                      : status === "completed"
                      ? "border-emerald-200"
                      : "border-slate-200"
                  }`}
                >
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-mono font-bold text-slate-800 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md uppercase">
                          #{booking.id.slice(-6).toUpperCase()}
                        </span>
                        <VehicleBadge type={booking.vehicleType} />
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${getStatusBadgeClasses(status)}`}
                        >
                          {RIDE_STATUS_LABELS[status]}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                        {formatRideTimestamp(booking.createdAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget({ type: "booking", item: booking })}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                      title="Delete booking"
                      aria-label="Delete booking"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>

                  {/* Customer & Fare Row */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Customer
                      </p>
                      <h4 className="font-extrabold text-slate-900 text-sm truncate">
                        {booking.customerName}
                      </h4>
                      <a
                        href={`tel:${booking.customerPhone}`}
                        className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 hover:underline mt-0.5 tabular-nums"
                      >
                        <Phone size={12} />
                        <span>{booking.customerPhone}</span>
                      </a>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Fare Rate
                      </p>
                      <p className="text-base font-black text-emerald-700 tabular-nums">
                        {displayedFare !== null ? `₹${displayedFare.toLocaleString("en-IN")}` : `₹${booking.perKmCharge}/km`}
                      </p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        ₹{booking.perKmCharge}/km
                        {typeof booking.distanceKm === "number" && booking.distanceKm > 0
                          ? ` · ${booking.distanceKm} km`
                          : ""}
                      </p>
                    </div>
                  </div>

                  {/* Pickup / Drop Route */}
                  <div className="bg-slate-50/90 border border-slate-200/70 rounded-xl p-3 space-y-2 text-xs">
                    <div className="flex items-start gap-2">
                      <MapPin size={14} className="text-emerald-600 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">
                          Pickup
                        </span>
                        <p className="font-semibold text-slate-800 break-words">
                          {booking.pickupLocation}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-start gap-2 pt-2 border-t border-slate-200/70">
                      <Flag size={14} className="text-red-500 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">
                          Drop
                        </span>
                        <p className="font-semibold text-slate-800 break-words">
                          {booking.dropLocation}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Assigned Driver Block */}
                  <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-xl px-3 py-2.5">
                    {booking.driverName ? (
                      <div className="min-w-0">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">
                          Assigned Driver
                        </span>
                        <div className="flex items-center gap-2 flex-wrap mt-0.5">
                          <span className="text-xs font-extrabold text-slate-900">
                            {booking.driverName}
                          </span>
                          {booking.driverVehicleNumber && (
                            <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                              {booking.driverVehicleNumber}
                            </span>
                          )}
                        </div>
                        {booking.driverMobile && (
                          <a
                            href={`tel:${booking.driverMobile}`}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:underline mt-0.5 tabular-nums"
                          >
                            <Phone size={11} />
                            <span>{booking.driverMobile}</span>
                          </a>
                        )}
                      </div>
                    ) : (
                      <div className="text-xs text-slate-500 font-medium">
                        No driver assigned yet
                      </div>
                    )}
                    {status !== "completed" && status !== "rejected" && status !== "cancelled" && (
                      <button
                        type="button"
                        onClick={() => setBookingToAssign(booking)}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 text-slate-800 hover:text-emerald-800 text-[11px] font-bold transition-colors cursor-pointer"
                      >
                        <UserPlus size={13} />
                        <span>{booking.driverId ? "Change" : "Assign Driver"}</span>
                      </button>
                    )}
                  </div>

                  {/* Notes / Rejection Reason */}
                  {booking.notes && (
                    <p className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200/70 rounded-lg px-2.5 py-1.5">
                      <span className="font-bold text-slate-700">Note:</span> {booking.notes}
                    </p>
                  )}
                  {status === "rejected" && booking.rejectionReason && (
                    <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                      <span className="font-bold">Reason:</span> {booking.rejectionReason}
                    </p>
                  )}

                  {/* Progress Stepper for active/completed rides */}
                  {rank > 0 && (
                    <div className="grid grid-cols-4 gap-1 pt-1">
                      {BOOKING_FLOW_STEPS.map((step, idx) => {
                        const stepNum = idx + 1;
                        const active = rank >= stepNum;
                        return (
                          <div key={step.key} className="space-y-1">
                            <div
                              className={`h-1.5 rounded-full transition-colors ${
                                active ? "bg-emerald-600" : "bg-slate-200"
                              }`}
                            />
                            <p
                              className={`text-[10px] font-bold text-center truncate ${
                                active ? "text-emerald-800" : "text-slate-400"
                              }`}
                            >
                              {step.label}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Action Buttons */}
                  {status !== "completed" && status !== "rejected" && status !== "cancelled" && (
                    <div className="flex items-center gap-2 pt-2 border-t border-slate-100 flex-wrap">
                      {nextStatus && nextLabel && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleStatusChange(booking.id, nextStatus)}
                          className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-white transition-all cursor-pointer disabled:opacity-60 ${
                            nextStatus === "accepted" || nextStatus === "completed"
                              ? "bg-emerald-600 hover:bg-emerald-700"
                              : nextStatus === "driver_on_the_way"
                              ? "bg-blue-600 hover:bg-blue-700"
                              : "bg-indigo-600 hover:bg-indigo-700"
                          }`}
                        >
                          {nextStatus === "ride_started" ? (
                            <Play size={13} />
                          ) : nextStatus === "completed" ? (
                            <CheckCircle2 size={14} />
                          ) : (
                            <Check size={14} />
                          )}
                          <span>{isBusy ? "Updating..." : nextLabel}</span>
                        </button>
                      )}

                      {(status === "pending" || status === "accepted") && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setBookingToReject(booking);
                            setRejectionReason("");
                          }}
                          className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl text-xs font-bold border border-red-200 text-red-700 bg-white hover:bg-red-50 transition-colors cursor-pointer disabled:opacity-60"
                        >
                          <XCircle size={14} />
                          <span>Reject</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : /* Drivers & Vehicles Tab */
      filteredDrivers.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto">
            <Bike size={22} />
          </div>
          <h3 className="text-base font-extrabold text-slate-900 mt-3">
            {drivers.length === 0 ? "No drivers added yet" : "No matching drivers"}
          </h3>
          <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
            {drivers.length === 0
              ? "Add your real Bike & Toto drivers with their mobile number, vehicle number, and per-km charge. Changes sync directly with the Customer App via Firebase Firestore."
              : "Try changing your vehicle or availability filter."}
          </p>
          {drivers.length === 0 && (
            <button
              type="button"
              onClick={openAddDriverModal}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm cursor-pointer"
            >
              <Plus size={15} />
              <span>Add First Driver</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredDrivers.map((driver) => {
            const isToggling = togglingDriverId === driver.id;
            return (
              <div
                key={driver.id}
                className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs hover:shadow-md transition-shadow flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <VehicleBadge type={driver.vehicleType} />
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                            driver.isAvailable
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : "bg-slate-100 text-slate-500 border-slate-200"
                          }`}
                        >
                          {driver.isAvailable ? "Available" : "Offline"}
                        </span>
                      </div>
                      <h4 className="font-extrabold text-slate-900 text-base mt-2 truncate">
                        {driver.name}
                      </h4>
                    </div>

                    <button
                      type="button"
                      disabled={isToggling}
                      onClick={() => handleToggleAvailability(driver)}
                      className="text-slate-500 hover:text-emerald-700 transition-colors cursor-pointer disabled:opacity-50"
                      title={driver.isAvailable ? "Mark Offline" : "Mark Available"}
                      aria-label={driver.isAvailable ? "Mark driver offline" : "Mark driver available"}
                    >
                      {driver.isAvailable ? (
                        <ToggleRight size={28} className="text-emerald-600" />
                      ) : (
                        <ToggleLeft size={28} className="text-slate-400" />
                      )}
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 bg-slate-50/90 border border-slate-200/70 rounded-xl p-3 text-xs">
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">
                        Mobile
                      </span>
                      <a
                        href={`tel:${driver.mobile}`}
                        className="font-bold text-emerald-700 hover:underline tabular-nums mt-0.5 inline-block"
                      >
                        {driver.mobile}
                      </a>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">
                        Per KM Charge
                      </span>
                      <span className="font-black text-slate-900 tabular-nums mt-0.5 inline-block">
                        ₹{driver.perKmCharge}/km
                      </span>
                    </div>
                    <div className="col-span-2 pt-2 border-t border-slate-200/70">
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">
                        Vehicle Number
                      </span>
                      <span className="font-mono font-bold text-slate-800 bg-white border border-slate-200 px-2 py-0.5 rounded-md inline-block mt-1">
                        {driver.vehicleNumber}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => openEditDriverModal(driver)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors cursor-pointer"
                  >
                    <Edit3 size={13} />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget({ type: "driver", item: driver })}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-red-50 text-red-600 border border-slate-200 hover:border-red-200 text-xs font-bold transition-colors cursor-pointer"
                  >
                    <Trash2 size={13} />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit Driver Modal */}
      {showDriverModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-black text-slate-900">
                  {editingDriver ? "Edit Driver Details" : "Add New Driver"}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Syncs live to Customer App via Firebase Firestore
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowDriverModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSubmitDriver} className="p-5 space-y-4">
              {driverFormError && (
                <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-3 py-2 text-xs font-semibold">
                  {driverFormError}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Driver Name *
                </label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={driverForm.name}
                  onChange={(e) => setDriverForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Enter driver full name"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Mobile Number *
                </label>
                <input
                  type="tel"
                  required
                  maxLength={15}
                  value={driverForm.mobile}
                  onChange={(e) => setDriverForm((p) => ({ ...p, mobile: e.target.value }))}
                  placeholder="10-digit mobile number"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm outline-none tabular-nums"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Vehicle Type *
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(["Bike", "Toto"] as const).map((type) => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => handleVehicleTypeChangeInModal(type)}
                      className={`flex items-center justify-center gap-2 py-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                        driverForm.vehicleType === type
                          ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                          : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                      }`}
                    >
                      {type === "Bike" ? <Bike size={15} /> : <CarFront size={15} />}
                      <span>{type}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Vehicle Number *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={20}
                    value={driverForm.vehicleNumber}
                    onChange={(e) =>
                      setDriverForm((p) => ({ ...p, vehicleNumber: e.target.value.toUpperCase() }))
                    }
                    placeholder="UP 65 AB 1234"
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm font-mono uppercase outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Per KM Charge (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    max={500}
                    step="0.5"
                    value={driverForm.perKmCharge}
                    onChange={(e) => setDriverForm((p) => ({ ...p, perKmCharge: e.target.value }))}
                    placeholder="10"
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm font-bold outline-none tabular-nums"
                  />
                </div>
              </div>

              <label className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 cursor-pointer">
                <div>
                  <p className="text-xs font-bold text-slate-800">Available for Rides</p>
                  <p className="text-[11px] text-slate-500">Show as active in Customer App</p>
                </div>
                <input
                  type="checkbox"
                  checked={driverForm.isAvailable}
                  onChange={(e) => setDriverForm((p) => ({ ...p, isAvailable: e.target.checked }))}
                  className="w-4 h-4 accent-emerald-600 cursor-pointer"
                />
              </label>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDriverModal(false)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingDriver}
                  className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm cursor-pointer disabled:opacity-60"
                >
                  {isSavingDriver ? "Saving..." : editingDriver ? "Save Changes" : "Add Driver"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Ride Fare Settings Modal */}
      {showFareModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-black text-slate-900">Ride Fare Settings</h3>
                <p className="text-[11px] text-slate-500">
                  Default is ₹10/km. Updates sync immediately to Customer App.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowFareModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSubmitFare} className="p-5 space-y-4">
              {fareFormError && (
                <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-3 py-2 text-xs font-semibold">
                  {fareFormError}
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-bold text-slate-700">
                    Default Per KM Fare (₹) *
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setFareForm({
                        defaultPerKmCharge: "10",
                        bikePerKmCharge: "10",
                        totoPerKmCharge: "10",
                        minimumFare: fareForm.minimumFare || "0"
                      })
                    }
                    className="text-[11px] font-bold text-emerald-700 hover:underline cursor-pointer"
                  >
                    Reset to ₹10/km
                  </button>
                </div>
                <input
                  type="number"
                  required
                  min={0}
                  max={500}
                  step="0.5"
                  value={fareForm.defaultPerKmCharge}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFareForm((p) => ({
                      ...p,
                      defaultPerKmCharge: val
                    }));
                  }}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm font-bold outline-none tabular-nums"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Bike Fare (₹/km)
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    max={500}
                    step="0.5"
                    value={fareForm.bikePerKmCharge}
                    onChange={(e) => setFareForm((p) => ({ ...p, bikePerKmCharge: e.target.value }))}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm font-bold outline-none tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Toto Fare (₹/km)
                  </label>
                  <input
                    type="number"
                    required
                    min={0}
                    max={500}
                    step="0.5"
                    value={fareForm.totoPerKmCharge}
                    onChange={(e) => setFareForm((p) => ({ ...p, totoPerKmCharge: e.target.value }))}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm font-bold outline-none tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Minimum Ride Fare (₹)
                </label>
                <input
                  type="number"
                  min={0}
                  max={5000}
                  step="1"
                  value={fareForm.minimumFare}
                  onChange={(e) => setFareForm((p) => ({ ...p, minimumFare: e.target.value }))}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm font-bold outline-none tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Set to 0 to calculate strictly by distance × per-km charge.
                </p>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowFareModal(false)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingFare}
                  className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm cursor-pointer disabled:opacity-60"
                >
                  {isSavingFare ? "Updating..." : "Save Fare Settings"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Driver Modal */}
      {bookingToAssign && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-black text-slate-900">Assign Driver</h3>
                <p className="text-[11px] text-slate-500">
                  Booking #{bookingToAssign.id.slice(-6).toUpperCase()} · {bookingToAssign.vehicleType} requested
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBookingToAssign(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-2.5 flex-1">
              {rankedDriversForAssign.length === 0 ? (
                <div className="text-center py-8">
                  <p className="text-sm font-bold text-slate-700">No drivers registered yet</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Add a Bike or Toto driver first to assign rides.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setBookingToAssign(null);
                      openAddDriverModal();
                    }}
                    className="mt-3 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                  >
                    Add Driver
                  </button>
                </div>
              ) : (
                rankedDriversForAssign.map((driver) => {
                  const isAssigned = bookingToAssign.driverId === driver.id;
                  const est =
                    typeof bookingToAssign.distanceKm === "number" && bookingToAssign.distanceKm > 0
                      ? calculateRideFare(
                          bookingToAssign.distanceKm,
                          driver.perKmCharge,
                          fareSettings.minimumFare
                        )
                      : null;
                  return (
                    <div
                      key={driver.id}
                      className={`border rounded-xl p-3 flex items-center justify-between gap-3 ${
                        isAssigned ? "border-emerald-300 bg-emerald-50/50" : "border-slate-200 bg-white"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-extrabold text-slate-900 truncate">
                            {driver.name}
                          </span>
                          <VehicleBadge type={driver.vehicleType} />
                          <span
                            className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                              driver.isAvailable
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-slate-100 text-slate-500"
                            }`}
                          >
                            {driver.isAvailable ? "Online" : "Offline"}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                          {driver.vehicleNumber} · {driver.mobile} · ₹{driver.perKmCharge}/km
                          {est !== null ? ` (Est: ₹${est})` : ""}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={assigningDriverId === driver.id}
                        onClick={() => handleAssignDriverClick(driver)}
                        className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-60 ${
                          isAssigned
                            ? "bg-emerald-700 text-white"
                            : "bg-emerald-600 hover:bg-emerald-700 text-white"
                        }`}
                      >
                        {assigningDriverId === driver.id
                          ? "Assigning..."
                          : isAssigned
                          ? "Assigned"
                          : "Assign"}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Reject Ride Modal */}
      {bookingToReject && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-base font-black text-slate-900">Reject Ride Request</h3>
              <button
                type="button"
                onClick={() => setBookingToReject(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-600">
                Reject ride booking <span className="font-bold">#{bookingToReject.id.slice(-6).toUpperCase()}</span> for{" "}
                <span className="font-bold">{bookingToReject.customerName}</span>?
              </p>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Reason (optional)
                </label>
                <textarea
                  rows={3}
                  maxLength={300}
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="e.g., No driver available in this area right now"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-red-400 text-xs outline-none resize-none"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setBookingToReject(null)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={updatingBookingId === bookingToReject.id}
                  onClick={() => handleStatusChange(bookingToReject.id, "rejected", rejectionReason.trim())}
                  className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                >
                  {updatingBookingId === bookingToReject.id ? "Rejecting..." : "Confirm Reject"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-sm overflow-hidden p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 size={18} />
              </div>
              <div>
                <h3 className="text-base font-black text-slate-900">
                  Delete {deleteTarget.type === "driver" ? "Driver" : "Ride Booking"}?
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  {deleteTarget.type === "driver"
                    ? `Remove ${deleteTarget.item.name} (${deleteTarget.item.vehicleNumber}) permanently from Firebase?`
                    : `Remove ride booking #${deleteTarget.item.id.slice(-6).toUpperCase()} permanently from Firebase?`}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setDeleteTarget(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
              >
                {isDeleting ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
