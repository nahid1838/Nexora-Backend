import type { ErrorRequestHandler } from "express";
import { ApiError } from "../shared/errors/ApiError.js";

function publicError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;

  // Body parser errors can contain the original request body.
  if (error instanceof Error && "type" in error) {
    if (error.type === "entity.parse.failed") {
      return new ApiError(400, "INVALID_JSON", "Send a valid JSON body.");
    }
    if (error.type === "entity.too.large") {
      return new ApiError(413, "BODY_TOO_LARGE", "Request body is too large.");
    }
  }

  return new ApiError(500, "INTERNAL_ERROR", "Something went wrong.");
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  if (response.headersSent) return next(error);

  const { status, code, message, fields } = publicError(error);
  const requestId = response.getHeader("X-Request-Id");
  if (status >= 500) console.error({ requestId, status, code });

  response.status(status).json({ error: { code, message, fields, requestId } });
};
