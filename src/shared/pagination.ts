import { ApiError } from "./errors/ApiError.js";

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new ApiError(400, "INVALID_PAGE", `${field} must be a positive integer.`);
  }
  return Number(value);
}

export function readPagination(query: Record<string, unknown>) {
  const page = positiveInteger(query.page ?? "1", "page");
  const pageSize = positiveInteger(query.pageSize ?? "12", "pageSize");
  if (pageSize > 50 || !Number.isSafeInteger(page * pageSize)) {
    throw new ApiError(400, "INVALID_PAGE", "Page is out of range or pageSize exceeds 50.");
  }
  return { page, pageSize };
}

export function paginated<T>(data: T[], total: number, options: ReturnType<typeof readPagination>) {
  const { page, pageSize } = options;
  return { data, meta: { total, page, pageSize, totalPages: Math.ceil(total / pageSize) } };
}
