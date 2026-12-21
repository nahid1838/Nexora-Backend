import { Router } from "express";
import { getAuth } from "../../config/auth.js";
import { env, readAuthEnv } from "../../config/env.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { credentials } from "./validation.js";
import { googlePurchaseReturn, purchaseReturn } from "./purchase-return.js";

export const authRoutes = Router();
const endpoints = new Set([
  "POST /sign-up/email", "POST /sign-in/email", "POST /sign-in/social",
  "GET /callback/google", "GET /get-session", "GET /token", "GET /jwks", "POST /sign-out",
]);

// Forward only known paths and explicitly selected fields to Better Auth's Web handler.
authRoutes.use(async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  const path = request.path;
  if (!endpoints.has(request.method + " " + path)) throw new ApiError(404, "NOT_FOUND", "Route not found.");
  if (request.method === "POST" && request.get("origin") !== env.siteOrigin) {
    throw new ApiError(403, "ORIGIN_DENIED", "Invalid origin.");
  }
  const headers = new Headers();
  if (request.headers.cookie) headers.set("cookie", request.headers.cookie);
  const { google, url } = readAuthEnv(process.env);
  const target = new URL("/api/auth" + path, url);
  const init: RequestInit = { headers, method: request.method, redirect: "manual" };
  if (request.method === "POST") {
    headers.set("origin", env.siteOrigin);
    headers.set("content-type", "application/json");
    if (!request.is("application/json") || !request.body || Array.isArray(request.body)) {
      throw new ApiError(400, "INVALID_BODY", "Send a JSON object.");
    }
    if (path.endsWith("/email")) {
      init.body = JSON.stringify(credentials(request.body, path === "/sign-up/email"));
    } else if (path === "/sign-in/social") {
      if (!google || request.body.provider !== "google") throw new ApiError(400, "PROVIDER", "Google unavailable.");
      const intent = request.body.returnTo === "/cart" ? "/cart" : purchaseReturn(request.body.returnTo);
      const destination = intent ?? (request.body.returnTo === "/become-a-seller"
        ? "/become-a-seller" : request.body.returnTo === "/checkout" ? "/checkout" : "/dashboard");
      init.body = JSON.stringify({ provider: "google", callbackURL: url + destination, errorCallbackURL: url + "/login?error=google" });
    } else {
      init.body = "{}";
    }
  }
  if (path === "/callback/google") {
    if (!google) throw new ApiError(404, "NOT_FOUND", "Google unavailable.");
    target.search = new URL(request.originalUrl, url).search;
  }
  const auth = await getAuth();
  if ((path === "/get-session" || path === "/token") && request.headers.cookie) {
    const current = await auth.api.getSession({ headers, query: { disableRefresh: true } });
    if (current && current.user.status !== "Active") throw new ApiError(403, "FORBIDDEN", "Account unavailable.");
  }
  const result = await auth.handler(new Request(target, init));
  for (const cookie of result.headers.getSetCookie()) response.append("Set-Cookie", cookie);
  if (path === "/callback/google" && result.status === 302) {
    const location = result.headers.get("location");
    const intent = googlePurchaseReturn(location, url);
    if (intent) return response.redirect(intent);
    if (location === url + "/dashboard") return response.redirect("/dashboard");
    if (location === url + "/checkout") return response.redirect("/checkout");
    if (location === url + "/cart") return response.redirect("/cart");
    if (location === url + "/become-a-seller") return response.redirect("/become-a-seller#application");
    return response.redirect("/login?error=google");
  }
  const body = await result.json().catch(() => null);
  if (!result.ok) {
    if (result.status === 429) throw new ApiError(429, "RATE_LIMIT", "Please wait and try again.");
    if (result.status >= 500) throw new ApiError(503, "AUTH_UNAVAILABLE", "Sign-in service unavailable.");
    if (path === "/sign-up/email") throw new ApiError(400, "SIGNUP_FAILED", "Check your details or try signing in.");
    throw new ApiError(401, "UNAUTHORIZED", "Check your email and password or sign in again.");
  }
  if (path === "/jwks") return response.json({ keys: body.keys });
  if (path === "/token") return response.json({ token: body.token });
  if (path === "/sign-in/social") return response.json({ url: body.url });
  if (path === "/sign-out") return response.json({ success: true });
  // Session tokens stay in HttpOnly cookies. Do not echo the adapter's session object.
  const user = body?.user;
  if (user && user.status !== "Active") throw new ApiError(403, "FORBIDDEN", "Account unavailable.");
  response.json({
    user: user ? { id: user.id, name: user.name, role: user.role, image: user.image ?? null } : null,
    google: Boolean(google),
  });
});
