import { isDeepStrictEqual } from "node:util";
import { ObjectId, type ClientSession } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import type { Product } from "../../database/types.js";
import type { privateStorage } from "../../integrations/storage/supabase.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { checkSession, type Identity } from "../users/users.service.js";
import { savePrivateFile } from "./private-file.js";
import type { ZipUpload } from "./zip.js";
import { expectedRevision, productInput, searchTerms } from "./products.input.js";
import { ownProduct, sellerView } from "./products.read.js";
import { activeCategory } from "./products.service.js";

const stale = () => new ApiError(409, "STALE_PRODUCT", "This listing changed or was archived. Reload it.");

async function sellerWrite<T>(actor: Identity, work: (session: ClientSession, creator: string) => Promise<T>) {
  const { client, db, collections } = await getDatabase();
  return inTransaction(client, async session => {
    await checkSession(db, actor, session);
    // Serialize with blocking or role changes while an upload was in progress.
    const seller = await collections.users.findOneAndUpdate(
      { _id: actor.userId, status: "Active", role: "Seller" },
      { $inc: { accessRevision: 1 } },
      { session, projection: { name: 1, store: 1 } },
    );
    if (!seller) throw new ApiError(403, "FORBIDDEN", "Active Seller access required.");
    return work(session, seller.store?.name ?? seller.name);
  });
}

function writable(product: Product, revision: number) {
  if (product.status === "Archived" || product.revision !== revision) throw stale();
  return {
    _id: product._id, sellerId: product.sellerId, revision, status: product.status,
    deletedAt: { $exists: false } as const,
  };
}

export async function saveProduct(
  actor: Identity, body: Record<string, unknown>, upload: ZipUpload | undefined,
  connect: typeof privateStorage, id?: ObjectId,
) {
  const current = id ? await ownProduct(actor.userId, id) : undefined;
  const { revision, ...edits } = body;
  const filter = current ? writable(current, expectedRevision(revision)) : undefined;
  const content = productInput(current ? edits : body, current);
  if (current && !upload && isDeepStrictEqual(content, productInput({}, current))) {
    throw new ApiError(409, "UNCHANGED", "Change a product field or replace the ZIP file.");
  }

  const { collections } = await getDatabase();
  await activeCategory(collections.categories, content.categoryId);

  // Only the MongoDB work can be retried. Never repeat a storage upload in a transaction.
  const persist = (file: Product["file"]) => sellerWrite(actor, async (session, creator) => {
    const category = await activeCategory(collections.categories, content.categoryId, session);
    const now = new Date();
    const changes = {
      ...content, file, updatedAt: now, status: "Pending" as const,
      searchTerms: searchTerms(content, creator, category, file.type),
    };
    if (!filter) {
      const product: Product = {
        ...changes, _id: new ObjectId(), sellerId: actor.userId, createdAt: now,
        revision: 1, totalSales: 0, ratingCount: 0,
      };
      await collections.products.insertOne(product, { session });
      return sellerView(product, category, true);
    }

    // Keep sales and ratings intact. A new revision needs a fresh moderation decision.
    const updated = await collections.products.findOneAndUpdate(filter, {
      $set: changes, $inc: { revision: 1 },
      $unset: {
        reviewedAt: "", reviewedBy: "", rejectionReason: "", publishedAt: "",
        ...(!content.discountPrice ? { discountPrice: "" } : {}),
        ...(!content.software ? { software: "" } : {}),
      },
    }, { session, returnDocument: "after" });
    if (!updated) throw stale();
    return sellerView(updated, category, true);
  });

  if (upload) {
    const version = (current?.file.version ?? 0) + 1;
    return savePrivateFile(collections, actor.userId, upload, version, persist, connect);
  }
  if (!current) throw new ApiError(422, "FILE_REQUIRED", "Include a ZIP file.");
  return persist(current.file);
}

export async function archiveProduct(actor: Identity, id: ObjectId, revision: number) {
  const current = await ownProduct(actor.userId, id);
  const filter = writable(current, revision);
  const { collections } = await getDatabase();
  await sellerWrite(actor, async session => {
    const now = new Date();
    const result = await collections.products.updateOne(filter, {
      $set: { status: "Archived", archivedAt: now, updatedAt: now }, $inc: { revision: 1 },
    }, { session });
    if (!result.matchedCount) throw stale();
  });
}
