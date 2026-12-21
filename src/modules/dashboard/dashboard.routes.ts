import { Router } from "express";
import { verifyAdmin, verifyBuyer, verifySeller } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { adminOverview, buyerOverview, sellerOverview } from "./dashboard.service.js";

export const dashboardRoutes = Router();

dashboardRoutes.get("/buyer", verifyToken, verifyBuyer, async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await buyerOverview(response.locals.identity.userId) });
});

dashboardRoutes.get("/seller", verifyToken, verifySeller, async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await sellerOverview(response.locals.identity.userId) });
});

dashboardRoutes.get("/admin", verifyToken, verifyAdmin, async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await adminOverview() });
});
