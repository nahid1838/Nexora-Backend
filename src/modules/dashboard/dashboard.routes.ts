import { Router } from "express";
import { verifyAdmin, verifySeller } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { adminOverview, sellerOverview } from "./dashboard.service.js";

export const dashboardRoutes = Router();

dashboardRoutes.get("/seller", verifyToken, verifySeller, async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await sellerOverview(response.locals.identity.userId) });
});

dashboardRoutes.get("/admin", verifyToken, verifyAdmin, async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await adminOverview() });
});
