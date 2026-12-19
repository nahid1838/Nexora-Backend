import { rateLimit } from "express-rate-limit";
import { ApiError } from "../shared/errors/ApiError.js";

// In-memory limits apply per running API instance. Never trust arbitrary forwarded IPs.
export function requestLimit(limit: number) {
  return rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    handler: (_request, _response, next) => {
      next(new ApiError(429, "RATE_LIMIT", "Too many requests. Please wait a minute."));
    },
  });
}
