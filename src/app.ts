import express from "express";
import { adminApplicationRoutes, applicationRoutes } from "./modules/applications/applications.routes.js";
import { adminOrderRoutes, adminPaymentRoutes } from "./modules/orders/admin.routes.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { userRoutes } from "./modules/users/users.routes.js";
import { requestLimit } from "./middleware/rateLimit.js";
import { categoryRoutes } from "./modules/categories/categories.routes.js";
import { creatorRoutes } from "./modules/creators/creators.routes.js";
import { dashboardRoutes } from "./modules/dashboard/dashboard.routes.js";
import { checkOrigin } from "./middleware/checkOrigin.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { requestId } from "./middleware/requestId.js";
import { adminReviewRoutes, reviewRoutes } from "./modules/reviews/reviews.routes.js";
import { wishlistRoutes } from "./modules/products/selections.js";
import { healthRoutes } from "./modules/health/health.routes.js";
import { homeRoutes } from "./modules/home/home.routes.js";
import { imageRoutes } from "./modules/images/images.routes.js";
import { cartRoutes } from "./modules/cart/cart.routes.js";
import { checkoutRoutes, orderRoutes, paymentRoutes } from "./modules/checkout/checkout.routes.js";
import { stripeWebhook } from "./modules/checkout/webhook.js";
import { adminProductRoutes, publicProductRoutes, sellerProductRoutes } from "./modules/products/products.routes.js";
import { recommendationRoutes } from "./modules/recommendations/recommendations.routes.js";
import { ApiError } from "./shared/errors/ApiError.js";

export const app = express();

app.disable("x-powered-by");
app.use(requestId);
// Stripe signs the exact request bytes. Only this POST bypasses browser origin checks.
app.post("/api/payments/webhook", express.raw({ type: "application/json", limit: "256kb", inflate: false }), stripeWebhook);
app.use(checkOrigin);
app.use("/api", requestLimit(240));
app.use(["/api/auth/sign-in", "/api/auth/sign-up"], requestLimit(20));
app.use(["/api/me", "/api/admin", "/api/applications"], requestLimit(90));
app.use(express.json({ limit: "100kb" }));
app.use("/api/auth", authRoutes);
app.use("/api/cart", requestLimit(90), cartRoutes);
app.use("/api/wishlist", requestLimit(90), wishlistRoutes);
app.use("/api/checkout", requestLimit(90), checkoutRoutes);
app.use("/api/payments", requestLimit(30), paymentRoutes);
app.use("/api/orders", requestLimit(90), orderRoutes);
app.use("/api/images", imageRoutes(2 * 1024 * 1024));
app.use("/api/seller/products", requestLimit(90), sellerProductRoutes());
app.use("/api/admin/products", adminProductRoutes);
app.use("/api/products", publicProductRoutes);
app.use("/api", reviewRoutes);
app.use("/api/applications", applicationRoutes);
app.use("/api/admin/applications", adminApplicationRoutes);
app.use("/api/admin/orders", adminOrderRoutes);
app.use("/api/admin/payments", adminPaymentRoutes);
app.use("/api/admin/reviews", adminReviewRoutes);
app.use("/api/dashboard", requestLimit(90), dashboardRoutes);
app.use("/api", userRoutes);

app.use("/api/health", healthRoutes);
app.use("/api/home", homeRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/creators", creatorRoutes);
app.use("/api/recommendations", requestLimit(10), recommendationRoutes);

app.use((_request, _response, next) => {
  next(new ApiError(404, "NOT_FOUND", "Route not found."));
});
app.use(errorHandler);

// Vercel loads this module directly. The local listener uses the named export.
export default app;
