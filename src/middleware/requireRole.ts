import type { RequestHandler } from "express";
import type { User } from "../database/types.js";
import { ApiError } from "../shared/errors/ApiError.js";

export function requireRole(role: User["role"]): RequestHandler {
  return (_request, response, next) => {
    const member = response.locals.member;
    if (!member) throw new ApiError(401, "UNAUTHORIZED", "Sign in again.");
    if (member.role !== role) throw new ApiError(403, "FORBIDDEN", "This action is not available to your role.");
    next();
  };
}

export const verifyBuyer = requireRole("Buyer");
export const verifySeller = requireRole("Seller");
export const verifyAdmin = requireRole("Admin");
