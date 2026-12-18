import { Router } from "express";
import { getDatabase } from "../../database/client.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { getHealth } from "./health.controller.js";

export const healthRoutes = Router();

healthRoutes.get("/", getHealth);
healthRoutes.get("/ready", async (_request, response) => {
  response.set("Cache-Control", "no-store");
  try {
    const { db } = await getDatabase();
    await db.command({ ping: 1 });
    response.json({ status: "ready" });
  } catch {
    throw new ApiError(503, "DATABASE_UNAVAILABLE", "Database unavailable.");
  }
});
