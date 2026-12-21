import type { Long, ObjectId } from "mongodb";

interface BaseRecord {
  _id: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export interface User extends BaseRecord {
  name: string;
  email: string;
  emailVerified: boolean;
  image?: string | null;
  role: "Buyer" | "Seller" | "Admin";
  status: "Active" | "Blocked";
  phone?: string;
  bio?: string;
  store?: { name: string; description: string };
  cartProductIds?: ObjectId[];
  wishlistProductIds?: ObjectId[];
  roleChangedBy?: ObjectId;
  statusChangedBy?: ObjectId;
  roleChangedAt?: Date;
  statusChangedAt?: Date;
  accessRevision?: number;
  checkoutRevision?: number;
}

export interface Category extends BaseRecord {
  name: string;
  slug: string;
  active: boolean;
  displayOrder: number;
}

export interface Product extends BaseRecord {
  sellerId: ObjectId;
  categoryId: ObjectId;
  title: string;
  shortDescription: string;
  description: string;
  thumbnail: string;
  previews: string[];
  file: { key: string; type: string; bytes: number; version: number };
  regular: Long;
  discountPrice?: Long;
  effectivePrice: Long;
  tags: string[];
  software?: string[];
  searchTerms: string[];
  status: "Pending" | "Approved" | "Rejected" | "Archived";
  revision: number;
  reviewedBy?: ObjectId;
  reviewedAt?: Date;
  rejectionReason?: string;
  publishedAt?: Date;
  archivedAt?: Date;
  deletedAt?: Date;
  totalSales: number;
  ratingCount: number;
  averageRating?: number;
}

export interface SellerApplication extends BaseRecord {
  buyerId: ObjectId;
  storeName: string;
  description: string;
  contact: string;
  status: "Pending" | "Approved" | "Rejected";
  reviewedBy?: ObjectId;
  reviewedAt?: Date;
  reason?: string;
}

export interface OrderItem {
  readonly productId: ObjectId;
  readonly sellerId: ObjectId;
  readonly title: string;
  readonly quantity: 1;
  readonly privateKey: string;
  readonly fileVersion: number;
  readonly regular: Long;
  readonly discount: Long;
  readonly paidAmount: Long;
  readonly commission: Long;
  readonly net: Long;
  lastDownloadedAt?: Date;
  lastAccessedAt?: Date;
}

interface PaymentDetails {
  tranId: string;
  status: "Pending" | "Paid" | "Failed" | "Cancelled" | "Review";
  validatedAt?: Date;
  validatedAmount?: Long;
  validatedCurrency?: "BDT";
  validationStatus?: string;
  lastCheckedAt?: Date;
}

export type Payment = PaymentDetails & (
  | { gateway: "SSLCommerz"; valId?: string; bankReference?: string; risk?: string }
  | { gateway: "Stripe"; checkoutSessionId?: string; paymentIntentId?: string; processedEventIds?: string[] }
);

export interface Order extends BaseRecord {
  buyerId: ObjectId;
  buyerEmailSnapshot: string;
  readonly items: OrderItem[];
  subtotal: Long;
  discount: Long;
  total: Long;
  currency: "BDT";
  status: "Pending" | "Completed" | "Failed" | "Cancelled" | "On hold";
  paidAt?: Date;
  idempotencyKey: string;
  requestFingerprint: string;
  retryOf?: ObjectId;
  payment: Payment;
  events: { at: Date; type: string; source: string; reasonCode?: string }[];
}

export interface Review extends BaseRecord {
  buyerId: ObjectId;
  productId: ObjectId;
  orderId: ObjectId;
  rating: number;
  comment: string;
  status: "Visible" | "Deleted" | "Moderated";
  deletedAt?: Date;
  moderatedBy?: ObjectId;
  moderatedAt?: Date;
  moderationReason?: string;
}
