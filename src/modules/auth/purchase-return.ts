// Only fixed local paths can carry purchase intent through Google OAuth.
export function purchaseReturn(value: unknown) {
  if (typeof value !== "string") return null;
  const purchase = /^\/(?:purchase\/(?:buy|cart)\/|payment\/pending\?order=)[a-f0-9]{24}$/.test(value);
  const history = /^\/dashboard\/buyer\/purchases(?:\/[a-f0-9]{24})?$/.test(value);
  return purchase || history || value === "/dashboard/buyer/reviews" || value === "/wishlist"
    || /^\/products\/[a-f0-9]{24}$/.test(value) ? value : null;
}

export function googlePurchaseReturn(location: string | null, origin: string) {
  if (!location?.startsWith(origin + "/")) return null;
  return purchaseReturn(location.slice(origin.length));
}
