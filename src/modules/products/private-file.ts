import { randomUUID } from "node:crypto";
import type { ObjectId } from "mongodb";
import multer from "multer";
import type { RequestHandler } from "express";
import type { Marketplace } from "../../database/collections.js";
import type { Product } from "../../database/types.js";
import { privateStorage } from "../../integrations/storage/supabase.js";
import { verifySeller } from "../../middleware/requireRole.js";
import { requestLimit } from "../../middleware/rateLimit.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { validateZip, zipPolicy, type ZipUpload } from "./zip.js";

// Mount on the product write routes in 07.04. Only authenticated Sellers can parse a ZIP.
const receive = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: zipPolicy.maxBytes, fields: 130, fieldSize: 80_000, fieldNameSize: 64 },
}).single("file");

const readFile: RequestHandler = (request, response, next) => {
  if (!request.is("multipart/form-data")) {
    throw new ApiError(415, "INVALID_MEDIA", "Use multipart/form-data for product files.");
  }
  receive(request, response, error => {
    if (error?.code === "LIMIT_FILE_SIZE") {
      return next(new ApiError(413, "FILE_TOO_LARGE", "ZIP exceeds 5 MiB."));
    }
    if (error) return next(new ApiError(400, "INVALID_UPLOAD", "Check the multipart product fields."));
    next();
  });
};

export const sellerUpload = [requestLimit(12), verifyToken, verifySeller, readFile];

// The caller supplies the product write. Never expose storage keys in a public response.
export async function savePrivateFile<T>(
  db: Marketplace,
  sellerId: ObjectId,
  file: ZipUpload,
  version: number,
  saveMetadata: (metadata: Product["file"]) => Promise<T>,
  connect = privateStorage,
) {
  if (!Number.isSafeInteger(version) || version < 1) throw new ApiError(422, "INVALID_VERSION", "Invalid file version.");
  const metadata = await validateZip(file);
  const seller = await db.users.findOne({ _id: sellerId, status: "Active", role: "Seller" }, { projection: { _id: 1 } });
  if (!seller) throw new ApiError(403, "FORBIDDEN", "Active Seller access required.");

  const storage = await connect();
  const key = "products/" + sellerId.toHexString() + "/" + randomUUID() + ".zip";
  await storage.put(key, file.buffer);
  try {
    return await saveMetadata({ key, version, ...metadata });
  } catch (error) {
    // A timed-out database commit may have succeeded. Preserve any referenced object.
    try {
      const product = await db.products.findOne({ "file.key": key }, { projection: { _id: 1 } });
      const order = await db.orders.findOne({ "items.privateKey": key }, { projection: { _id: 1 } });
      if (!product && !order) await storage.remove(key);
    } catch {
      console.error("Private upload cleanup needs review.");
    }
    throw error;
  }
}

// Supply the verified session's Buyer ID. Never accept a storage path from a request.
export async function signedDownload(
  db: Marketplace, buyerId: ObjectId, orderId: ObjectId, productId: ObjectId, connect = privateStorage,
) {
  const buyer = await db.users.findOne({ _id: buyerId, status: "Active", role: "Buyer" }, { projection: { _id: 1 } });
  const denied = () => new ApiError(403, "FORBIDDEN", "Download unavailable.");
  if (!buyer) throw denied();
  const order = await db.orders.findOne({
    _id: orderId, buyerId, status: "Completed", "payment.status": "Paid", "items.productId": productId,
  }, { projection: { items: 1 } });
  const item = order?.items.find(line => line.productId.equals(productId));
  if (!item || !item.privateKey.startsWith("products/" + item.sellerId.toHexString() + "/")
    || !/^products\/[a-f0-9]{24}\/[a-f0-9-]{36}\.zip$/.test(item.privateKey)) throw denied();
  try {
    const storage = await connect();
    const url = await storage.sign(item.privateKey);
    // Only the URL leaves the server. Recheck this exact snapshot before releasing it.
    return { url, privateKey: item.privateKey, fileVersion: item.fileVersion };
  } catch {
    throw new ApiError(503, "STORAGE_UNAVAILABLE", "Could not prepare the download. Please try again.");
  }
}
