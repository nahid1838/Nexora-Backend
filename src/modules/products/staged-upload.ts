import { randomUUID } from "node:crypto";
import type { ObjectId } from "mongodb";
import { privateStorage } from "../../integrations/storage/supabase.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { zipPolicy, type ZipUpload } from "./zip.js";

function stagingKey(seller: ObjectId, id: string) {
  return "staging/" + seller.toHexString() + "/" + id + ".zip";
}

export async function beginUpload(seller: ObjectId, connect = privateStorage) {
  const uploadId = randomUUID();
  const storage = await connect();
  const url = await storage.signUpload(stagingKey(seller, uploadId), zipPolicy.maxBytes);
  return { uploadId, url };
}

// Only consume a temporary object under the authenticated seller's own prefix.
// savePrivateFile validates these exact bytes and writes a separate permanent key.
export async function takeUpload(seller: ObjectId, id: unknown, connect = privateStorage): Promise<ZipUpload> {
  if (typeof id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) {
    throw new ApiError(422, "INVALID_UPLOAD", "Invalid ZIP upload reference.");
  }
  const storage = await connect();
  const key = stagingKey(seller, id);
  const buffer = await storage.readUpload(key, zipPolicy.maxBytes);
  await storage.remove(key);
  return { originalname: "product.zip", mimetype: "application/zip", buffer };
}
