import { Router } from "express";
import { verifyToken } from "../../middleware/verifyToken.js";
import { verifyAdmin, verifySeller } from "../../middleware/requireRole.js";
import { profileSchema, roleSchema, sellerProfileSchema, statusSchema, validate } from "./users.schema.js";
import { changeAccess, sellerProfile, updateProfile } from "./users.service.js";
import { listUsers, userDetail } from "./users.read.js";

export const userRoutes = Router();

userRoutes.get("/me/seller", verifyToken, verifySeller, async (_request, response) => {
  response.json({ data: await sellerProfile(response.locals.identity.userId) });
});

userRoutes.patch("/me/seller", verifyToken, verifySeller, async (request, response) => {
  const edit = validate(sellerProfileSchema, request.body);
  response.json({ data: await updateProfile(response.locals.identity, edit) });
});

userRoutes.get("/me", verifyToken, (_request, response) => {
  response.json({ data: response.locals.member });
});

userRoutes.patch("/me", verifyToken, async (request, response) => {
  const edit = validate(profileSchema, request.body);
  response.json({ data: await updateProfile(response.locals.identity, edit) });
});

userRoutes.get("/admin/users", verifyToken, verifyAdmin, async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json(await listUsers(request.query));
});

userRoutes.get("/admin/users/:id", verifyToken, verifyAdmin, async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  response.json({ data: await userDetail(request.params.id) });
});

userRoutes.patch("/admin/users/:id/role", verifyToken, verifyAdmin, async (request, response) => {
  const edit = validate(roleSchema, request.body);
  response.json({ data: await changeAccess(response.locals.identity, request.params.id, edit) });
});

userRoutes.patch("/admin/users/:id/status", verifyToken, verifyAdmin, async (request, response) => {
  const edit = validate(statusSchema, request.body);
  response.json({ data: await changeAccess(response.locals.identity, request.params.id, edit) });
});
