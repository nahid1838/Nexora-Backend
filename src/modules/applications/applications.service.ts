import { MongoServerError } from "mongodb";
import type { SellerApplication } from "../../database/types.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import type { Identity } from "../users/users.service.js";
import { findOwnApplication, insertApplication } from "./applications.repository.js";
import type { ApplicationInput } from "./applications.schema.js";

// Keep private contact details and reviewer IDs out of API responses.
export function applicationSummary(application: SellerApplication) {
  return {
    id: application._id.toHexString(),
    storeName: application.storeName,
    status: application.status,
    createdAt: application.createdAt,
    reason: application.reason,
  };
}

export async function readApplication(actor: Identity) {
  const application = await findOwnApplication(actor.userId);
  return application ? applicationSummary(application) : null;
}

export async function submitApplication(actor: Identity, input: ApplicationInput) {
  try {
    return applicationSummary(await insertApplication(actor, input));
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) {
      throw new ApiError(409, "APPLICATION_EXISTS", "You already have a pending or approved application.");
    }
    throw error;
  }
}
