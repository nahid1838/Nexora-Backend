import { Router } from "express";
import { verifyBuyer } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { parseApplication } from "./applications.schema.js";
import { readApplication, submitApplication } from "./applications.service.js";

export const applicationRoutes = Router();

applicationRoutes.get("/me", verifyToken, async (_request, response) => {
  const { member, identity } = response.locals;
  if (member.role !== "Buyer" && member.role !== "Seller") {
    throw new ApiError(403, "FORBIDDEN", "Only applicants can view their status.");
  }
  response.json({ data: await readApplication(identity) });
});

applicationRoutes.post("/", verifyToken, verifyBuyer, async (request, response) => {
  const input = parseApplication(request.body);
  const data = await submitApplication(response.locals.identity, input);
  response.status(201).json({ data });
});
