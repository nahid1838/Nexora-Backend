import { createHash, randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import type { Order, OrderItem } from "../../database/types.js";
import { objectId, poisha } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { cartItems } from "../cart/cart.service.js";
import { checkSession, type Identity } from "../users/users.service.js";
import { quoteItems } from "./quote.js";

const confirmation = {
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  idempotencyKey: z.string().trim().min(1).max(512),
};
const selection = z.union([
  z.strictObject({ ...confirmation, fromCart: z.literal(true) }),
  z.strictObject({
    ...confirmation,
    productIds: z.array(z.string().regex(/^[a-f0-9]{24}$/)).min(1).max(200)
      .refine(ids => new Set(ids).size === ids.length),
  }),
]);

// Round 10% half-up per license, including amounts near the safe integer limit.
export function splitAmount(amount: number) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Expected positive integer poisha.");
  const commission = Number((BigInt(amount) + 5n) / 10n);
  return { commission: poisha(commission), net: poisha(amount - commission) };
}

// Keep the Step 13.04 fingerprint format. The quote already binds prices, currency and Buyer.
function fingerprintFor(request: z.infer<typeof selection>, ids: ObjectId[]) {
  const source = "fromCart" in request ? "cart" : "direct";
  const productIds = ids.map(id => id.toHexString()).sort();
  return createHash("sha256").update(JSON.stringify([source, request.fingerprint, productIds])).digest("hex");
}

// Internal preparation only. Payment initiation will own this call, never a standalone order route.
export async function preparePendingOrder(actor: Identity, input: unknown) {
  const parsed = selection.safeParse(input);
  if (!parsed.success) throw new ApiError(422, "INVALID_ORDER", "Confirm a valid selection and quote.");
  const request = parsed.data;
  const { db, client, collections } = await getDatabase();
  const buyerId = actor.userId;
  const orderId = new ObjectId();
  const tranId = randomUUID();

  return inTransaction(client, async session => {
    await checkSession(db, actor, session);
    // Write before checking orders. Concurrent attempts by this Buyer must retry
    // the transaction with a fresh snapshot after the first attempt commits.
    const buyer = await collections.users.findOneAndUpdate(
      { _id: buyerId, role: "Buyer", status: "Active" },
      { $inc: { checkoutRevision: 1 } },
      { session, returnDocument: "after", projection: { email: 1, cartProductIds: 1 } },
    );
    if (!buyer) throw new ApiError(403, "FORBIDDEN", "An active Buyer account is required.");

    // Recover a lost response before checking mutable prices, cart contents or ownership.
    const previous = await collections.orders.findOne(
      { buyerId, idempotencyKey: request.idempotencyKey },
      { session, projection: { requestFingerprint: 1, status: 1, "items.productId": 1 } },
    );
    const ids = "fromCart" in request
      ? previous?.items.map(line => line.productId) ?? buyer.cartProductIds ?? []
      : request.productIds.map(objectId);
    const requestFingerprint = fingerprintFor(request, ids);
    if (previous) {
      if (previous.requestFingerprint !== requestFingerprint) {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "This checkout key belongs to a different selection.");
      }
      return { orderId: previous._id.toHexString(), status: previous.status };
    }

    // Never infer that an unresolved payment failed from its age or a browser timeout.
    const overlap = await collections.orders.findOne({
      buyerId, status: { $in: ["Pending", "On hold"] }, "items.productId": { $in: ids },
    }, { session, projection: { _id: 1 } });
    if (overlap) {
      throw new ApiError(409, "CHECKOUT_IN_PROGRESS", "A selected product is already in an unresolved checkout.");
    }

    const items = await cartItems(buyerId, ids, session);
    const quote = quoteItems(buyerId.toHexString(), items, request.fingerprint);
    if (quote.lines.length > 100 || quote.total > 99_999_999) {
      throw new ApiError(422, "CHECKOUT_LIMIT", "This selection exceeds Stripe checkout limits. Choose fewer products.");
    }

    // Keep private storage keys out of public catalog and quote responses.
    const products = await collections.products.find({ _id: { $in: ids } }, {
      session, projection: { "file.key": 1, "file.version": 1 },
    }).toArray();
    const files = new Map(products.map(product => [product._id.toHexString(), product.file]));
    const lines: OrderItem[] = quote.lines.map(line => {
      const file = files.get(line.id);
      if (!file) throw new ApiError(409, "UNAVAILABLE", "A selected download is unavailable.");
      return {
        productId: objectId(line.id), sellerId: objectId(line.sellerId), title: line.name, quantity: 1,
        privateKey: file.key, fileVersion: file.version, regular: poisha(line.regular),
        discount: poisha(line.discount), paidAmount: poisha(line.amount), ...splitAmount(line.amount),
      };
    });
    const now = new Date();
    const order: Order = {
      _id: orderId, buyerId, buyerEmailSnapshot: buyer.email, items: lines,
      subtotal: poisha(quote.subtotal), discount: poisha(quote.discount), total: poisha(quote.total),
      currency: "BDT", status: "Pending", createdAt: now, updatedAt: now,
      idempotencyKey: request.idempotencyKey, requestFingerprint,
      payment: { gateway: "Stripe", tranId, status: "Pending" },
      events: [{ at: now, type: "OrderCreated", source: "checkout" }],
    };
    await collections.orders.insertOne(order, { session });
    return { orderId: orderId.toHexString(), status: order.status };
  });
}
