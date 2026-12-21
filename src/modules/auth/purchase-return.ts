// Only fixed local paths can carry purchase intent through Google OAuth.
export function purchaseReturn(value: unknown) {
  return typeof value === "string" && /^\/(?:purchase\/(?:buy|cart)\/|payment\/pending\?order=)[a-f0-9]{24}$/.test(value)
    ? value : null;
}

export function googlePurchaseReturn(location: string | null, origin: string) {
  if (!location?.startsWith(origin + "/")) return null;
  return purchaseReturn(location.slice(origin.length));
}
