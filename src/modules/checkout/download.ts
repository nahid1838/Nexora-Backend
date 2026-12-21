import type { RequestHandler } from "express";
import { z } from "zod";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import { objectId } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { signedDownload } from "../products/private-file.js";
import { checkSession } from "../users/users.service.js";

const id = z.string().regex(/^[a-f0-9]{24}$/).transform(objectId);
const params = z.strictObject({ id, productId: id });

export const downloadOrderItem: RequestHandler = async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  const input = params.safeParse(request.params);
  if (!input.success || Object.keys(request.query).length) {
    throw new ApiError(400, "INVALID_DOWNLOAD", "Choose a purchased item.");
  }
  const { id: orderId, productId } = input.data;
  const actor = response.locals.identity;
  const { collections, db, client } = await getDatabase();
  const file = await signedDownload(collections, actor.userId, orderId, productId);

  // Supabase signing may take time. Recheck access after signing and outside any network retry.
  await inTransaction(client, async session => {
    await checkSession(db, actor, session);
    const denied = new ApiError(403, "FORBIDDEN", "Download unavailable.");
    const buyer = await collections.users.updateOne({
      _id: actor.userId, role: "Buyer", status: "Active",
    }, { $inc: { accessRevision: 1 } }, { session });
    if (!buyer.matchedCount) throw denied;

    const result = await collections.orders.updateOne({
      _id: orderId, buyerId: actor.userId, status: "Completed", "payment.status": "Paid",
      items: { $elemMatch: { productId, privateKey: file.privateKey, fileVersion: file.fileVersion } },
    }, {
      // The browser transfers the ZIP directly from Supabase. We can only observe link issuance.
      $currentDate: { "items.$.lastAccessedAt": true, updatedAt: true },
    }, { session });
    if (!result.matchedCount) throw denied;
  });

  response.json({ data: { url: file.url } });
};
