import { Router } from "express";
import { verifyBuyer } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { productId } from "../products/products.input.js";
import { changeCart, readCart } from "./cart.service.js";

export const cartRoutes = Router();
cartRoutes.use(verifyToken, verifyBuyer);

cartRoutes.get("/", async (_request, response) => {
  response.json({ data: await readCart(response.locals.identity.userId) });
});

for (const method of ["put", "delete"] as const) {
  cartRoutes[method]("/:id", async (request, response) => {
    if (request.body && Object.keys(request.body).length) {
      throw new ApiError(422, "INVALID_CART_INPUT", "Only a product ID is needed.");
    }
    await changeCart(response.locals.identity, productId(request.params.id), method);
    response.sendStatus(204);
  });
}
