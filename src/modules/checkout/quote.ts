import { createHash } from "node:crypto";
import { ApiError } from "../../shared/errors/ApiError.js";

export function quoteItems(buyerId: string, items: { status: string; product: Listing | null }[], previous?: string) {
  const products = items.map(item => {
    if (item.status === "owned") throw new ApiError(409, "OWNED", "You already own a selected product.");
    if (!item.product) throw new ApiError(409, "UNAVAILABLE", "A selected product is no longer available.");
    return item.product;
  });
  if (!products.length) throw new ApiError(409, "EMPTY_CART", "Your cart is empty.");
  return calculateQuote(buyerId, products, previous);
}

type Listing = {
  id: string; sellerId: string; seller: string; name: string; thumbnail: string;
  regular: number; effectivePrice: number; updatedAt: Date;
};

// Every amount is integer poisha. Reject the whole selection if any line is invalid.
export function calculateQuote(buyerId: string, products: Listing[], previous?: string) {
  let subtotal = 0;
  let total = 0;
  const lines = products.map(product => {
    const { id, name, sellerId, seller, thumbnail, regular, effectivePrice, updatedAt } = product;
    if (!Number.isSafeInteger(regular) || !Number.isSafeInteger(effectivePrice)
      || effectivePrice <= 0 || effectivePrice > regular) {
      throw new ApiError(409, "INVALID_PRICE", "A product price is unavailable.");
    }
    subtotal += regular;
    total += effectivePrice;
    if (!Number.isSafeInteger(subtotal)) throw new ApiError(422, "TOTAL_TOO_LARGE", "Select fewer products.");
    return { id, name, sellerId, seller, thumbnail, updatedAt, regular, discount: regular - effectivePrice, amount: effectivePrice };
  });

  // A fingerprint detects changes. It never authorizes a purchase or replaces a fresh quote.
  const sorted = [...lines].sort((a, b) => a.id.localeCompare(b.id));
  const fingerprint = createHash("sha256").update(JSON.stringify([1, buyerId, "BDT", sorted])).digest("hex");
  if (previous && previous !== fingerprint) {
    throw new ApiError(409, "QUOTE_CHANGED", "Your selection or its price changed. Review the updated total.");
  }
  return { lines, currency: "BDT", subtotal, discount: subtotal - total, total, fingerprint };
}
