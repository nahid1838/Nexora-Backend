import { Router } from "express";
import { verifyToken } from "../../middleware/verifyToken.js";
import { verifyAdmin } from "../../middleware/requireRole.js";
import { profileSchema, roleSchema, statusSchema, validate } from "./users.schema.js";
import { changeAccess, updateProfile } from "./users.service.js";

export const userRoutes = Router();

userRoutes.get("/me", verifyToken, (_request, response) => {
  response.json({ data: response.locals.member });
});

userRoutes.patch("/me", verifyToken, async (request, response) => {
  const edit = validate(profileSchema, request.body);
  response.json({ data: await updateProfile(response.locals.identity, edit) });
});

userRoutes.patch("/admin/users/:id/role", verifyToken, verifyAdmin, async (request, response) => {
  const edit = validate(roleSchema, request.body);
  response.json({ data: await changeAccess(response.locals.identity, request.params.id, edit) });
});

userRoutes.patch("/admin/users/:id/status", verifyToken, verifyAdmin, async (request, response) => {
  const edit = validate(statusSchema, request.body);
  response.json({ data: await changeAccess(response.locals.identity, request.params.id, edit) });
});
