export interface OrderItem {
  name: string;
  qty: number;
  price: number;
}

export interface Order {
  id: string;
  userId?: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  customerAddress: string;
  village?: string;
  total: number;
  deliveryCharge?: number;
  deliveryFee?: number;
  status: string;
  orderStatus?: string;
  deliveryStatus?: string;
  items: OrderItem[];
  createdAt: any;
  updatedAt?: any;
  acceptedAt?: any;
  packagingAt?: any;
  packedAt?: any;
  onTheWayAt?: any;
  dispatchedAt?: any;
  outForDeliveryAt?: any;
  deliveredAt?: any;
  cancelledAt?: any;
  paymentMethod: string;
  paymentStatus?: string;
  notes?: string;
  customerNotes?: string;
  internalNotes?: string;
  adminNotes?: string;
  type?: string;
  returnStatus?: string;
  returnNotes?: string;
  returnRejectionReason?: string;
  returnApprovedAt?: any;
  returnRejectedAt?: any;
  isCompleted?: boolean;
}

export interface Product {
  id: string;
  slug?: string;
  name: string;
  category: string;
  price: number;
  unit?: string;
  image?: string;
  imageUrl?: string;
  description?: string;
  isAvailable: boolean;
  isOffer?: boolean;
  offerType?: "percentage" | "fixed";
  offerValue?: number;
  offerPrice?: number;
  offerStartDate?: string | null;
  offerEndDate?: string | null;
  offerEnabled?: boolean;
}

export interface Category {
  id: string;
  name: string;
  imageUrl?: string;
  image?: string;
  displayOrder?: number;
  isActive?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type BannerActionType =
  | "none"
  | "category"
  | "offers"
  | "search"
  | "product"
  | "url";

export interface Banner {
  id: string;
  title: string;
  subtitle: string;
  buttonText: string;
  imageUrl: string;
  mobileImageUrl?: string;
  actionType: BannerActionType;
  actionValue: string;
  enabled: boolean;
  displayOrder: number;
  badgeText?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AppUser {
  uid: string;
  name: string;
  mobile: string;
  email: string;
  village: string;
  address?: string;
  createdAt: string | number | null;
  lastLoginAt: string | number | null;
  disabled?: boolean;
  emailVerified?: boolean;
  providers?: string[];
  photoURL?: string;
  role?: string;
  source: "auth" | "firestore" | "both";
}

export type VehicleType = "Bike" | "Toto";

export type RideBookingStatus =
  | "pending"
  | "accepted"
  | "driver_on_the_way"
  | "ride_started"
  | "completed"
  | "rejected"
  | "cancelled";

export interface Driver {
  id: string;
  name: string;
  mobile: string;
  vehicleType: VehicleType;
  vehicleNumber: string;
  perKmCharge: number;
  isAvailable: boolean;
  createdAt?: any;
  updatedAt?: any;
  updatedBy?: string;
}

export interface RideFareSettings {
  defaultPerKmCharge: number;
  bikePerKmCharge: number;
  totoPerKmCharge: number;
  minimumFare: number;
  updatedAt?: any;
  updatedBy?: string;
}

export interface RideBooking {
  id: string;
  userId?: string;
  uid?: string;
  customerName: string;
  customerPhone: string;
  pickupLocation: string;
  dropLocation: string;
  vehicleType: VehicleType;
  distanceKm?: number;
  perKmCharge: number;
  estimatedFare?: number;
  finalFare?: number;
  status: RideBookingStatus;
  driverId?: string | null;
  driverName?: string | null;
  driverMobile?: string | null;
  driverVehicleType?: VehicleType | null;
  driverVehicleNumber?: string | null;
  notes?: string;
  rejectionReason?: string;
  paymentMethod?: string;
  paymentStatus?: string;
  createdAt?: any;
  updatedAt?: any;
  acceptedAt?: any;
  driverOnTheWayAt?: any;
  rideStartedAt?: any;
  completedAt?: any;
  rejectedAt?: any;
  updatedBy?: string;
}

