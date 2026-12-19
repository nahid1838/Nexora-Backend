import { z } from "zod";
import { ApiError } from "../../shared/errors/ApiError.js";

// Only the server supplies this policy. No format is enabled by default.
export interface FilePolicy {
  maxBytes: number;
  formats: ReadonlyArray<{ extension: string; mime: string }>;
}

const metadata = z.strictObject({
  filename: z.string().min(1).max(255).regex(/^[^/\\:]+\.[a-zA-Z0-9]+$/)
    .refine(name => !/\p{Cc}/u.test(name)),
  mime: z.string().trim().toLowerCase().min(1).max(255),
  bytes: z.int().positive(),
});

// Use the measured size from the upload stream, never a Seller-supplied byte count.
// This is a metadata check only. Phase 07.03 must verify the actual content.
export function parseProductFile(file: unknown, policy: FilePolicy) {
  if (!Number.isSafeInteger(policy.maxBytes) || policy.maxBytes < 1 || !policy.formats.length) {
    throw new ApiError(503, "UPLOAD_UNAVAILABLE", "Product uploads are unavailable.");
  }

  const result = metadata.safeParse(file);
  if (!result.success || result.data.bytes > policy.maxBytes) {
    throw new ApiError(422, "INVALID_FILE", "Provide a nonempty product file within the size limit.");
  }
  const { filename, mime, bytes } = result.data;
  const type = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  const allowed = policy.formats.some(format => format.extension === type && format.mime === mime);
  if (!allowed) throw new ApiError(422, "INVALID_FILE_TYPE", "Unsupported file extension or media type.");
  return { type, bytes };
}
