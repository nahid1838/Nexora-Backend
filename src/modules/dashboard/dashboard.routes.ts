import { Router } from "express";
import { verifyAdmin, verifyBuyer, verifySeller } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { readPagination } from "../../shared/pagination.js";
import { adminOverview, buyerOverview, sellerOverview } from "./dashboard.service.js";
import { sellerEarningsSummary, sellerTransactions } from "./seller-earnings.js";
import { sellerReviewProducts, sellerReviews, reviewQuery } from "./seller-reviews.js";
import { sellerSales, salesQuery } from "./seller-sales.js";

export const dashboardRoutes = Router();

dashboardRoutes.get("/buyer", verifyToken, verifyBuyer, async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await buyerOverview(response.locals.identity.userId) });
});

dashboardRoutes.get("/seller", verifyToken, verifySeller, async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await sellerOverview(response.locals.identity.userId) });
});

dashboardRoutes.get("/seller/sales", verifyToken, verifySeller, async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  const query = salesQuery(request.query);
  const options = readPagination(request.query);
  response.json(await sellerSales(response.locals.identity.userId, query, options));
});

dashboardRoutes.get("/seller/earnings", verifyToken, verifySeller, async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await sellerEarningsSummary(response.locals.identity.userId) });
});

dashboardRoutes.get("/seller/earnings/transactions", verifyToken, verifySeller, async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  if (Object.keys(request.query).some(key => key !== "page" && key !== "pageSize")) {
    throw new ApiError(400, "INVALID_QUERY", "Only page and pageSize are supported.");
  }
  response.json(await sellerTransactions(response.locals.identity.userId, readPagination(request.query)));
});

dashboardRoutes.get("/seller/reviews", verifyToken, verifySeller, async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  const filters = reviewQuery(request.query);
  const options = readPagination(request.query);
  response.json(await sellerReviews(response.locals.identity.userId, filters, options));
});

dashboardRoutes.get("/seller/reviews/products", verifyToken, verifySeller, async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  if (Object.keys(request.query).length) {
    throw new ApiError(400, "INVALID_QUERY", "This endpoint accepts no query parameters.");
  }
  response.json({ data: await sellerReviewProducts(response.locals.identity.userId) });
});

dashboardRoutes.get("/admin", verifyToken, verifyAdmin, async (_request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await adminOverview() });
});
