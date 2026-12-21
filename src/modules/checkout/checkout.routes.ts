import { Router } from "express";
import { z } from "zod";
import { objectId } from "../../database/values.js";
import { verifyBuyer } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { cartItems, readCart } from "../cart/cart.service.js";
import { calculateQuote } from "./quote.js";

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/).optional();
const selection = z.union([
  z.strictObject({ fromCart: z.literal(true), fingerprint }),
  z.strictObject({
    productIds: z.array(z.string().regex(/^[a-f0-9]{24}$/)).min(1).max(200)
      .refine(ids => new Set(ids).size === ids.length),
    fingerprint,
  }),
]);

export const checkoutRoutes = Router();

checkoutRoutes.post("/quote", verifyToken, verifyBuyer, async (request, response) => {
  const input = selection.safeParse(request.body);
  if (!input.success) throw new ApiError(422, "INVALID_SELECTION", "Choose a cart or distinct product IDs.");
  const buyerId = response.locals.identity.userId;
  const items = "fromCart" in input.data
    ? await readCart(buyerId)
    : await cartItems(buyerId, input.data.productIds.map(objectId));
  const products = items.map(item => {
    if (item.status === "owned") throw new ApiError(409, "OWNED", "You already own a selected product.");
    if (!item.product) throw new ApiError(409, "UNAVAILABLE", "A selected product is no longer available.");
    return item.product;
  });
  if (!products.length) throw new ApiError(409, "EMPTY_CART", "Your cart is empty.");
  const data = calculateQuote(buyerId.toHexString(), products, input.data.fingerprint);
  response.json({ data });
});
