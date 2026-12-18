import type { Db } from "mongodb";
import { runCommand } from "./command.js";

export async function ensureAccountIndex(db: Db) {
  const account = db.collection("account");
  const exists = await db.listCollections({ name: "account" }).hasNext();
  if (exists) {
    const matches = (await account.indexes()).filter(index =>
      Object.keys(index.key).length === 2 && index.key.providerId === 1 && index.key.accountId === 1);
    if (matches.some(index => index.unique && !index.sparse && !index.partialFilterExpression && !index.collation)) return;
    if (matches.length) throw new Error("Incompatible account index");
  }
  await account.createIndex({ providerId: 1, accountId: 1 }, { unique: true });
}

if (process.argv[2] === "auth-indexes") {
  await runCommand(async ({ db }) => {
    await ensureAccountIndex(db);
    console.log("Unique provider account index confirmed.");
  });
}
