import type { RequestHandler } from "express";
import { createLocalJWKSet, jwtVerify } from "jose";
import { audience, getAuth } from "../config/auth.js";
import { env } from "../config/env.js";
import { getDatabase } from "../database/client.js";
import { objectId } from "../database/values.js";
import { ApiError } from "../shared/errors/ApiError.js";

const unauthorized = () => new ApiError(401, "UNAUTHORIZED", "Sign in again.");

export const verifyToken: RequestHandler = async (request, response, next) => {
  response.set("Cache-Control", "private, no-store");
  const token = request.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) throw unauthorized();
  const auth = await getAuth();
  const keys = await auth.api.getJwks();
  const { payload } = await jwtVerify(token, createLocalJWKSet(keys), {
    algorithms: ["EdDSA"], issuer: env.siteOrigin, audience, requiredClaims: ["exp", "iat", "sid", "sub"],
  }).catch(() => { throw unauthorized(); });

  const { sub, sid } = payload;
  if (typeof sub !== "string" || typeof sid !== "string" ||
      !/^[a-f0-9]{24}$/.test(sub) || !/^[a-f0-9]{24}$/.test(sid)) throw unauthorized();

  const { db, collections } = await getDatabase();
  const userId = objectId(sub);
  const session = await db.collection("session").findOne(
    { _id: objectId(sid), userId, expiresAt: { $gt: new Date() } }, { projection: { _id: 1 } },
  );
  if (!session) throw unauthorized();
  if (request.headers.cookie) {
    const current = await auth.api.getSession({
      headers: new Headers({ cookie: request.headers.cookie }), query: { disableRefresh: true },
    });
    if (current && (current.user.id !== sub || current.session.id !== sid)) throw unauthorized();
  }
  const user = await collections.users.findOne({ _id: userId }, {
    projection: { name: 1, role: 1, status: 1, image: 1, email: 1, phone: 1, bio: 1 },
  });
  if (!user) throw unauthorized();
  if (user.status !== "Active" || !["Buyer", "Seller", "Admin"].includes(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Account unavailable.");
  }
  // /me answers with this record: the member's own safe profile, never anyone else's.
  response.locals.member = {
    id: sub, name: user.name, role: user.role, image: user.image ?? null,
    email: user.email, phone: user.phone ?? null, bio: user.bio ?? null,
  };
  response.locals.identity = { userId, sessionId: session._id };
  next();
};
