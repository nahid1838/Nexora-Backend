import { ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import type { SellerApplication } from "../../database/types.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { checkSession, type Identity } from "../users/users.service.js";
import type { ApplicationInput } from "./applications.schema.js";

export async function findOwnApplication(buyerId: ObjectId) {
  const { collections } = await getDatabase();
  const applications = collections.sellerApplications;
  const current = await applications.findOne({ buyerId, status: { $in: ["Pending", "Approved"] } });
  if (current) return current;
  return applications.findOne({ buyerId, status: "Rejected" }, { sort: { createdAt: -1, _id: -1 } });
}

export async function insertApplication(actor: Identity, input: ApplicationInput) {
  const { collections, db, client } = await getDatabase();
  return inTransaction(client, async session => {
    await checkSession(db, actor, session);
    // Serialize with concurrent account changes without granting any permissions.
    const buyer = await collections.users.updateOne(
      { _id: actor.userId, role: "Buyer", status: "Active" },
      { $inc: { accessRevision: 1 } },
      { session },
    );
    if (!buyer.matchedCount) throw new ApiError(403, "FORBIDDEN", "An active Buyer account is required.");

    const now = new Date();
    const application: SellerApplication = {
      _id: new ObjectId(), buyerId: actor.userId, ...input,
      status: "Pending", createdAt: now, updatedAt: now,
    };
    // The partial unique index rejects a second active attempt, even in a race.
    await collections.sellerApplications.insertOne(application, { session });
    return application;
  });
}
