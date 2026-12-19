import { Router } from "express";
import { verifyAdmin, verifyBuyer } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { applicationId, parseApplication, parseReview, reviewFilters } from "./applications.schema.js";
import { listApplications, inspectApplication, reviewApplication } from "./review.service.js";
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

export const adminApplicationRoutes = Router();
adminApplicationRoutes.use(verifyToken, verifyAdmin);

adminApplicationRoutes.get("/", async (request, response) => {
  response.json(await listApplications(reviewFilters(request.query)));
});

adminApplicationRoutes.get("/:id", async (request, response) => {
  const data = await inspectApplication(applicationId(request.params.id));
  response.json({ data });
});

adminApplicationRoutes.patch("/:id", async (request, response) => {
  const id = applicationId(request.params.id);
  const data = await reviewApplication(response.locals.identity, id, parseReview(request.body));
  response.json({ data });
});
