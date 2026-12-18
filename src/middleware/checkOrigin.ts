import type { RequestHandler } from "express";
import { env } from "../config/env.js";
import { ApiError } from "../shared/errors/ApiError.js";

// Browsers use the same-origin Next.js proxy. Server requests may omit Origin.
export const checkOrigin: RequestHandler = (request, _response, next) => {
  const origin = request.get("Origin");
  if (origin !== undefined && origin !== env.siteOrigin) {
    return next(new ApiError(403, "ORIGIN_DENIED", "Origin is not allowed."));
  }
  next();
};
