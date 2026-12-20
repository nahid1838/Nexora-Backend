import { z } from "zod";
import { getDatabase } from "../../database/client.js";
import { objectId } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated, readPagination } from "../../shared/pagination.js";
import { roleSchema, statusSchema, validate } from "./users.schema.js";

const listSchema = z.strictObject({
  q: z.string().trim().max(100).optional(),
  role: roleSchema.shape.role.optional(),
  status: statusSchema.shape.status.optional(),
  page: z.string().optional(),
  pageSize: z.string().optional(),
});

// Keep the response independent of Better Auth and private marketplace fields.
const summary = {
  _id: 0, id: { $toString: "$_id" }, name: 1, email: 1, image: { $ifNull: ["$image", null] },
  role: 1, status: 1, createdAt: 1,
};

export function userFilters(query: Record<string, unknown>) {
  const { q, role, status } = validate(listSchema, query);
  // Search for literal text, including punctuation in email addresses.
  const text = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
  return {
    ...(role && { role }),
    ...(status && { status }),
    ...(text && { $or: [{ name: text }, { email: text }] }),
  };
}

export async function listUsers(query: Record<string, unknown>) {
  const { page, pageSize } = readPagination(query);
  const filter = userFilters(query);
  const { collections } = await getDatabase();
  const result = await collections.users.aggregate([
    { $match: filter },
    { $sort: { createdAt: -1, _id: -1 } },
    { $facet: {
      rows: [{ $skip: (page - 1) * pageSize }, { $limit: pageSize }, { $project: summary }],
      count: [{ $count: "total" }],
    } },
  ]).next();
  return paginated(result?.rows ?? [], result?.count[0]?.total ?? 0, { page, pageSize });
}

export async function userDetail(id: unknown) {
  if (typeof id !== "string" || !/^[a-f0-9]{24}$/i.test(id)) {
    throw new ApiError(400, "INVALID_ID", "Invalid user ID.");
  }
  const _id = objectId(id);
  const { collections } = await getDatabase();
  const user = await collections.users.findOne({ _id }, {
    projection: { ...summary, emailVerified: 1, "store.name": 1 },
  });
  if (!user) throw new ApiError(404, "NOT_FOUND", "User not found.");
  const approval = user.store && await collections.sellerApplications.findOne(
    { buyerId: _id, status: "Approved" }, { projection: { _id: 1 } },
  );
  return { ...user, sellerEligible: Boolean(approval) };
}
