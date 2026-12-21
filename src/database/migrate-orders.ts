import { isDeepStrictEqual } from "node:util";
import { runCommand } from "./command.js";
import { missingIndexes } from "./setup.js";
import { orderValidator, validators } from "./validators.js";

await runCommand(async ({ db, collections }) => {
  const orders = collections.orders;
  const options = await orders.options();
  const current = isDeepStrictEqual(options.validator, validators.orders);
  if ((!current && !isDeepStrictEqual(options.validator, orderValidator(false))) ||
      (options.validationLevel ?? "strict") !== "strict" || (options.validationAction ?? "error") !== "error") {
    throw new Error("Unexpected order validation rules");
  }

  // Build uniqueness constraints before accepting Stripe writes. No document rewrites.
  const missing = missingIndexes("orders", await orders.listIndexes().toArray());
  if (missing.length) await orders.createIndexes(missing);
  if (!current) await db.command({ collMod: "orders", validator: validators.orders });
  if (!isDeepStrictEqual((await orders.options()).validator, validators.orders) ||
      missingIndexes("orders", await orders.listIndexes().toArray()).length) {
    throw new Error("Order migration verification failed");
  }
  console.log("Verified Stripe and legacy order rules and indexes on", db.databaseName);
});
