import type { Document } from "mongodb";
import type { CollectionName } from "./collections.js";

const id = { bsonType: "objectId" };
const date = { bsonType: "date" };
const bool = { bsonType: "bool" };
const count = { bsonType: ["int", "long"], minimum: 0 };
const positive = { ...count, minimum: 1 };
const money = { bsonType: "long", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const price = { ...money, minimum: 1 };
const text = { bsonType: "string", maxLength: 512, pattern: "^\\S([\\s\\S]*\\S)?$" };
const description = { ...text, maxLength: 20000 };
const email = { ...text, pattern: "^[^A-Z\\s@]+@[^A-Z\\s@]+\\.[^A-Z\\s@]+$" };
const url = { ...text, maxLength: 2048, pattern: "^https://\\S+$" };
const list = (items: Document, maxItems: number, minItems = 0) =>
  ({ bsonType: "array", items, maxItems, minItems });
const ids = { ...list(id, 200), uniqueItems: true };

function shape(required: Document, optional: Document = {}, open = false) {
  return {
    bsonType: "object", required: Object.keys(required),
    properties: { ...required, ...optional }, additionalProperties: open,
  };
}

function record(required: Document, optional: Document = {}, open = false) {
  return { $jsonSchema: shape({ _id: id, createdAt: date, updatedAt: date, ...required }, optional, open) };
}

const decision = { reviewedBy: id, reviewedAt: date };
const decided = { reviewedBy: { $exists: true }, reviewedAt: { $exists: true } };
const undecided = { reviewedBy: { $exists: false }, reviewedAt: { $exists: false } };

const line = shape({
  productId: id, sellerId: id, title: text, quantity: { enum: [1], bsonType: "int" },
  privateKey: text, fileVersion: positive, regular: price, discount: money,
  paidAmount: price, commission: money, net: money,
}, { lastDownloadedAt: date, lastAccessedAt: date });

const legacyPayment = shape({
  gateway: { enum: ["SSLCommerz"] }, tranId: text,
  status: { enum: ["Pending", "Paid", "Failed", "Cancelled", "Review"] },
}, {
  valId: text, bankReference: text, validatedAt: date, validatedAmount: money,
  validatedCurrency: { enum: ["BDT"] }, validationStatus: text, risk: text, lastCheckedAt: date,
});

const stripePayment = shape({
  gateway: { enum: ["Stripe"] }, tranId: text,
  status: { enum: ["Pending", "Paid", "Failed", "Cancelled", "Review"] },
}, {
  checkoutSessionId: { ...text, pattern: "^cs_(test|live)_[A-Za-z0-9]+$" },
  paymentIntentId: { ...text, pattern: "^pi_[A-Za-z0-9]+$" },
  processedEventIds: { ...list({ ...text, pattern: "^evt_[A-Za-z0-9]+$" }, 100), uniqueItems: true },
  validatedAt: date, validatedAmount: money, validatedCurrency: { enum: ["BDT"] },
  validationStatus: text, lastCheckedAt: date,
});

// A unique multikey index only detects duplicate licenses across different orders.
const orderMath = {
  $and: [
    { $eq: [{ $size: "$items" }, { $size: { $setUnion: ["$items.productId", []] } }] },
    { $eq: ["$subtotal", { $sum: "$items.regular" }] },
    { $eq: ["$discount", { $sum: "$items.discount" }] },
    { $eq: ["$total", { $sum: "$items.paidAmount" }] },
    { $allElementsTrue: [{ $map: {
      input: "$items", as: "line", in: { $and: [
        { $ne: ["$$line.sellerId", "$buyerId"] },
        { $eq: ["$$line.paidAmount", { $subtract: ["$$line.regular", "$$line.discount"] }] },
        { $eq: ["$$line.net", { $subtract: ["$$line.paidAmount", "$$line.commission"] }] },
        // Convert before division so half-up rounding stays exact.
        { $eq: ["$$line.commission", { $floor: { $divide: [
          { $add: [{ $toDecimal: "$$line.paidAmount" }, 5] }, 10,
        ] } }] },
      ] },
    } }] },
  ],
};

export const validators: Record<CollectionName, Document> = {
  users: {
    ...record({
      name: text, email, emailVerified: bool,
      role: { enum: ["Buyer", "Seller", "Admin"] }, status: { enum: ["Active", "Blocked"] },
    }, {
      image: { ...url, bsonType: ["string", "null"] }, phone: text, bio: description,
      store: shape({ name: text, description }), cartProductIds: ids, wishlistProductIds: ids,
      roleChangedBy: id, statusChangedBy: id, roleChangedAt: date, statusChangedAt: date,
      accessRevision: count, checkoutRevision: count,
    }, true), // Leave room for adapter-managed fields.
    $or: [{ role: { $ne: "Seller" } }, { status: "Blocked" }, { store: { $exists: true } }],
  },
  categories: record({
    name: text, slug: { ...text, pattern: "^[a-z0-9]+(-[a-z0-9]+)*$" },
    active: bool, displayOrder: count,
  }),
  products: {
    ...record({
      sellerId: id, categoryId: id, title: text, shortDescription: description, description,
      thumbnail: url, previews: list(url, 20, 1),
      file: shape({ key: text, type: text, bytes: positive, version: positive }),
      regular: price, effectivePrice: price, tags: list(text, 50, 1), searchTerms: list(text, 2000, 1),
      status: { enum: ["Pending", "Approved", "Rejected", "Archived"] },
      revision: positive, totalSales: count, ratingCount: count,
    }, {
      discountPrice: price, software: list(text, 50), ...decision, rejectionReason: description,
      publishedAt: date, archivedAt: date, deletedAt: date,
      averageRating: { bsonType: ["int", "long", "double", "decimal"], minimum: 1, maximum: 5 },
    }),
    $expr: { $eq: ["$effectivePrice", { $ifNull: ["$discountPrice", "$regular"] }] },
    $and: [
      { $or: [{ discountPrice: { $exists: false } }, { $expr: { $lt: ["$discountPrice", "$regular"] } }] },
      { $or: [
        { status: "Pending", ...undecided, rejectionReason: { $exists: false } },
        { status: "Approved", ...decided, publishedAt: { $exists: true } },
        { status: "Rejected", ...decided, rejectionReason: { $exists: true } },
        { status: "Archived", archivedAt: { $exists: true } },
      ] },
      { $or: [
        { ratingCount: 0, averageRating: { $exists: false } },
        { ratingCount: { $gt: 0 }, averageRating: { $exists: true } },
      ] },
    ],
  },
  sellerApplications: {
    ...record({
      buyerId: id, storeName: text, description, contact: {
        ...text, pattern: "^(\\+?[0-9][0-9 ()-]{5,18}[0-9]|[^\\s@]+@[^\\s@]+\\.[^\\s@]+)$",
      },
      status: { enum: ["Pending", "Approved", "Rejected"] },
    }, { ...decision, reason: description }),
    $or: [{ status: "Pending", ...undecided }, { status: { $in: ["Approved", "Rejected"] }, ...decided }],
  },
  orders: orderValidator(true),
  reviews: {
    ...record({
      buyerId: id, productId: id, orderId: id, rating: { ...positive, maximum: 5 },
      comment: description, status: { enum: ["Visible", "Deleted", "Moderated"] },
    }, { deletedAt: date, moderatedBy: id, moderatedAt: date, moderationReason: description }),
    $or: [
      { status: "Visible" }, { status: "Deleted", deletedAt: { $exists: true } },
      { status: "Moderated", moderatedBy: { $exists: true }, moderatedAt: { $exists: true },
        moderationReason: { $exists: true } },
    ],
  },
};

// The migration accepts only the exact previous validator or the current one.
export function orderValidator(includeStripe: boolean) {
  const payment = includeStripe ? { oneOf: [legacyPayment, stripePayment] } : legacyPayment;
  return {
    ...record({
      buyerId: id, buyerEmailSnapshot: email, items: list(line, 200, 1),
      subtotal: price, discount: money, total: price, currency: { enum: ["BDT"] },
      status: { enum: ["Pending", "Completed", "Failed", "Cancelled", "On hold"] },
      idempotencyKey: text, requestFingerprint: text, payment,
      events: list(shape({ at: date, type: text, source: text }, { reasonCode: text }), 100),
    }, { paidAt: date, retryOf: id }),
    $expr: orderMath,
    $or: [
      {
        paidAt: { $exists: false },
        $or: [
          { status: "Pending", "payment.status": "Pending" },
          { status: "Failed", "payment.status": "Failed" },
          { status: "Cancelled", "payment.status": "Cancelled" },
          { status: "On hold", "payment.status": "Review" },
        ],
      },
      {
        status: "Completed", "payment.status": "Paid", paidAt: { $exists: true },
        "payment.valId": { $exists: true }, "payment.validatedAt": { $exists: true },
        "payment.validatedCurrency": "BDT", "payment.validationStatus": { $in: ["VALID", "VALIDATED"] },
        "payment.risk": "0", $expr: { $eq: ["$payment.validatedAmount", "$total"] },
      },
      ...(includeStripe ? [{
        status: "Completed", "payment.gateway": "Stripe", "payment.status": "Paid",
        paidAt: { $exists: true }, "payment.validatedAt": { $exists: true },
        "payment.checkoutSessionId": { $exists: true }, "payment.paymentIntentId": { $exists: true },
        "payment.validatedCurrency": "BDT", "payment.validationStatus": "succeeded",
        $expr: { $eq: ["$payment.validatedAmount", "$total"] },
      }] : []),
    ],
  };
}
