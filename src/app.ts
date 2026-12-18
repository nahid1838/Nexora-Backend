import express from "express";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { verifyToken } from "./middleware/verifyToken.js";
import { categoryRoutes } from "./modules/categories/categories.routes.js";
import { checkOrigin } from "./middleware/checkOrigin.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { requestId } from "./middleware/requestId.js";
import { healthRoutes } from "./modules/health/health.routes.js";
import { ApiError } from "./shared/errors/ApiError.js";

export const app = express();

app.disable("x-powered-by");
app.use(requestId);
app.use(checkOrigin);
app.use(express.json({ limit: "100kb" }));
app.use("/api/auth", authRoutes);
app.get("/api/me", verifyToken, (_request, response) => {
  response.set("Cache-Control", "private, no-store").json({ data: response.locals.member });
});

app.use("/api/health", healthRoutes);
app.use("/api/categories", categoryRoutes);

app.use((_request, _response, next) => {
  next(new ApiError(404, "NOT_FOUND", "Route not found."));
});
app.use(errorHandler);
