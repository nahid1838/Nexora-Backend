import { Router } from "express";
import { privateStorage } from "../../integrations/storage/supabase.js";
import { verifySeller } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { sellerUpload } from "./private-file.js";
import { expectedRevision, productFilters, productId } from "./products.input.js";
import { listProducts, productDetail } from "./products.read.js";
import { archiveProduct, saveProduct } from "./products.write.js";

export function sellerProductRoutes(connect = privateStorage) {
  const router = Router();
  router.get("/", verifyToken, verifySeller, async (request, response) => {
    response.json(await listProducts(response.locals.identity.userId, productFilters(request.query)));
  });

  router.get("/:id", verifyToken, verifySeller, async (request, response) => {
    const data = await productDetail(response.locals.identity.userId, productId(request.params.id));
    response.json({ data });
  });

  router.post("/", ...sellerUpload, async (request, response) => {
    const data = await saveProduct(response.locals.identity, request.body, request.file, connect);
    response.status(201).json({ data });
  });

  router.patch("/:id", ...sellerUpload, async (request, response) => {
    const id = productId(request.params.id);
    const data = await saveProduct(response.locals.identity, request.body, request.file, connect, id);
    response.json({ data });
  });

  router.delete("/:id", verifyToken, verifySeller, async (request, response) => {
    const revision = expectedRevision(request.body?.revision);
    await archiveProduct(response.locals.identity, productId(request.params.id), revision);
    response.sendStatus(204);
  });
  return router;
}
