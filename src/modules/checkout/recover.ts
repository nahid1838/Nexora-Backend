import { runCommand } from "../../database/command.js";
import { reconcile } from "./webhook.js";

// Recheck pre-settlement sandbox orders without replaying or trusting saved event data.
await runCommand(async ({ collections }) => {
  const pending = collections.orders.find({
    status: "Pending", "payment.gateway": "Stripe", "payment.validationStatus": "awaiting_settlement",
  });
  let checked = 0;
  let unresolved = 0;
  for await (const order of pending) {
    if (order.payment.gateway !== "Stripe" || !order.payment.checkoutSessionId) {
      unresolved++;
      continue;
    }
    try {
      await reconcile(order, order.payment.checkoutSessionId);
      checked++;
    } catch {
      unresolved++;
    }
  }
  console.log("Stripe recovery checks:", checked, "unresolved:", unresolved);
  if (unresolved) process.exitCode = 1;
});
