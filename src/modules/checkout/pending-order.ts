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
    const buyer = await collections.users.findOne(
      { _id: buyerId, role: "Buyer", status: "Active" },
      { session, projection: { email: 1, cartProductIds: 1 } },
    );
    if (!buyer) throw new ApiError(403, "FORBIDDEN", "An active Buyer account is required.");
    const ids = "fromCart" in request ? buyer.cartProductIds ?? [] : request.productIds.map(objectId);
    const items = await cartItems(buyerId, ids, session);
    const quote = quoteItems(buyerId.toHexString(), items, request.fingerprint);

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
    const source = "fromCart" in request ? "cart" : "direct";
    const requestFingerprint = createHash("sha256")
      .update(JSON.stringify([source, quote.fingerprint, quote.lines.map(line => line.id).sort()])).digest("hex");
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
