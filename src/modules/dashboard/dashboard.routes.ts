import { Router } from "express";
import { verifyAdmin } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { adminOverview } from "./dashboard.service.js";

export const dashboardRoutes = Router();

dashboardRoutes.get("/admin", verifyToken, verifyAdmin, async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await adminOverview() });
});
