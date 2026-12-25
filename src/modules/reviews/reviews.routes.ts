import { Router, type RequestHandler } from "express";
import type { Document } from "mongodb";
import { z } from "zod";
import { getDatabase } from "../../database/client.js";
import { objectId } from "../../database/values.js";
import { verifyAdmin, verifyBuyer } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated, readPagination } from "../../shared/pagination.js";
import { listAdminReviews, moderateReview, moderationReason } from "./admin-reviews.js";
import { buyerReviews, publicReviews } from "./reviews.read.js";
import { writeReview } from "./reviews.write.js";

export const reviewRoutes = Router();
const buyer = [verifyToken, verifyBuyer];
const feedback = z.strictObject({ rating: z.number().int().min(1).max(5), comment: z.string().trim().min(1).max(1000) });

function id(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/.test(value)) {
    throw new ApiError(400, "INVALID_ID", "Invalid product or review ID.");
  }
  return objectId(value);
}

function list(own: boolean): RequestHandler {
  return async (request, response) => {
    if (own) response.set("Cache-Control", "private, no-store");
    const allowed = own ? ["page", "pageSize", "productId"] : ["page", "pageSize"];
    if (Object.keys(request.query).some(key => !allowed.includes(key))) {
      throw new ApiError(400, "INVALID_QUERY", "Unsupported review filter.");
    }
    const options = readPagination(request.query);
    const { page, pageSize } = options;
    const pipeline = own
      ? buyerReviews(response.locals.identity.userId, request.query.productId === undefined ? undefined : id(request.query.productId))
      : publicReviews(id(request.params.id));
    const { collections } = await getDatabase();
    const result = await collections.reviews.aggregate<{ rows: Document[]; count: { total: number }[] }>([
      ...pipeline,
      { $facet: {
        rows: [{ $skip: (page - 1) * pageSize }, { $limit: pageSize }],
        count: [{ $count: "total" }],
      } },
    ]).next();
    response.json(paginated(result?.rows ?? [], result?.count[0]?.total ?? 0, options));
  };
}

reviewRoutes.get("/products/:id/reviews", list(false));
reviewRoutes.get("/reviews/me", ...buyer, list(true));

reviewRoutes.post("/products/:id/reviews", ...buyer, async (request, response) => {
  const input = feedback.safeParse(request.body);
  if (!input.success) throw new ApiError(422, "INVALID_REVIEW", "Choose 1–5 stars and write 1–1,000 characters.");
  const data = await writeReview(response.locals.identity, {
    kind: "create", productId: id(request.params.id), feedback: input.data,
  });
  response.status(201).json({ data });
});

reviewRoutes.patch("/reviews/:id", ...buyer, async (request, response) => {
  const input = feedback.partial().safeParse(request.body);
  if (!input.success || !Object.keys(input.data).length) throw new ApiError(422, "INVALID_REVIEW", "Check your rating and comment.");
  const { rating, comment } = input.data;
  const changes = {
    ...(rating !== undefined && { rating }),
    ...(comment !== undefined && { comment }),
  };
  const data = await writeReview(response.locals.identity, {
    kind: "edit", reviewId: id(request.params.id), feedback: changes,
  });
  response.json({ data });
});

reviewRoutes.delete("/reviews/:id", ...buyer, async (request, response) => {
  await writeReview(response.locals.identity, { kind: "delete", reviewId: id(request.params.id) });
  response.status(204).end();
});

// Mounted at /api/admin/reviews. Admins inspect every review and hide one with a reason.
export const adminReviewRoutes = Router();
adminReviewRoutes.use(verifyToken, verifyAdmin);

adminReviewRoutes.get("/", async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json(await listAdminReviews(request.query));
});

adminReviewRoutes.delete("/:id", async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  const reason = moderationReason(request.body);
  response.json({ data: await moderateReview(response.locals.identity, id(request.params.id), reason) });
});
