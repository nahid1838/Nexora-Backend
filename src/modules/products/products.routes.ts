import { Router } from "express";
import { privateStorage } from "../../integrations/storage/supabase.js";
import { verifyAdmin, verifySeller } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { sellerUpload } from "./private-file.js";
import { beginUpload, takeUpload } from "./staged-upload.js";
import { requestLimit } from "../../middleware/rateLimit.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import type { RequestHandler } from "express";
import { expectedRevision, productFilters, productId } from "./products.input.js";
import { compareProducts } from "./selections.js";
import { listProducts, productDetail } from "./products.read.js";
import { archiveProduct, saveProduct } from "./products.write.js";
import { catalog, catalogDetail } from "./products.catalog.js";
import { moderateProduct, parseDecision, parseDeletion } from "./products.moderation.js";

export const publicProductRoutes = Router();
publicProductRoutes.get("/", async (request, response) => {
  response.json(await catalog("public", request.query));
});
publicProductRoutes.get("/compare", compareProducts);
publicProductRoutes.get("/:id", async (request, response) => {
  response.json({ data: await catalogDetail("public", productId(request.params.id)) });
});

export const adminProductRoutes = Router();
adminProductRoutes.use(verifyToken, verifyAdmin);
adminProductRoutes.get("/", async (request, response) => {
  response.json(await catalog("admin", request.query));
});
adminProductRoutes.get("/:id", async (request, response) => {
  response.json({ data: await catalogDetail("admin", productId(request.params.id)) });
});
adminProductRoutes.patch("/:id/status", async (request, response) => {
  const id = productId(request.params.id);
  const data = await moderateProduct(response.locals.identity, id, parseDecision(request.body));
  response.json({ data });
});
adminProductRoutes.delete("/:id", async (request, response) => {
  const id = productId(request.params.id);
  await moderateProduct(response.locals.identity, id, parseDeletion(request.body));
  response.sendStatus(204);
});

export function sellerProductRoutes(connect = privateStorage) {
  const router = Router();
  router.get("/", verifyToken, verifySeller, async (request, response) => {
    response.json(await listProducts(response.locals.identity.userId, productFilters(request.query)));
  });

  router.get("/:id", verifyToken, verifySeller, async (request, response) => {
    const data = await productDetail(response.locals.identity.userId, productId(request.params.id));
    response.json({ data });
  });

  router.post("/uploads", requestLimit(12), verifyToken, verifySeller, async (_request, response) => {
    const data = await beginUpload(response.locals.identity.userId, connect);
    response.set("Cache-Control", "private, no-store").json({ data });
  });

  const write: RequestHandler = async (request, response) => {
    const actor = response.locals.identity;
    const id = request.method === "PATCH" ? productId(request.params.id) : undefined;
    const { uploadId, ...fields } = request.body;
    if (request.file && uploadId !== undefined) {
      throw new ApiError(422, "INVALID_UPLOAD", "Provide only one ZIP.");
    }
    const file = uploadId === undefined ? request.file : await takeUpload(actor.userId, uploadId, connect);
    const data = await saveProduct(actor, fields, file, connect, id);
    response.status(id ? 200 : 201).json({ data });
  };
  router.post("/", ...sellerUpload, write);
  router.patch("/:id", ...sellerUpload, write);

  router.delete("/:id", verifyToken, verifySeller, async (request, response) => {
    const revision = expectedRevision(request.body?.revision);
    await archiveProduct(response.locals.identity, productId(request.params.id), revision);
    response.sendStatus(204);
  });
  return router;
}
