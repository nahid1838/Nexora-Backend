import { Long, ObjectId } from "mongodb";

export function objectId(value: string) {
  if (!/^[0-9a-f]{24}$/i.test(value)) throw new Error("Invalid ObjectId.");
  return new ObjectId(value);
}

export function poisha(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Expected a safe, non-negative integer in poisha.");
  }
  return Long.fromNumber(value);
}

export function moneyToNumber(value: Long) {
  const amount = value.toNumber();
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("Invalid stored amount.");
  return amount;
}
