import { Router } from "express";
import { verifyAdmin } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { listOrders, listPayments, orderDetail, paymentDetail } from "./admin-orders.js";

// Admin order and payment inspection. Both families stay private, uncached and sanitized.
export const adminOrderRoutes = Router();
export const adminPaymentRoutes = Router();

adminOrderRoutes.use(verifyToken, verifyAdmin);

adminOrderRoutes.get("/", async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json(await listOrders(request.query));
});

adminOrderRoutes.get("/:id", async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await orderDetail(request.params.id) });
});

adminPaymentRoutes.use(verifyToken, verifyAdmin);

adminPaymentRoutes.get("/", async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json(await listPayments(request.query));
});

adminPaymentRoutes.get("/:id", async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await paymentDetail(request.params.id) });
});
