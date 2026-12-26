import { randomUUID } from "node:crypto";
import { publicImageUrl } from "../../modules/products/products.schema.js";
import { ApiError } from "../../shared/errors/ApiError.js";

export async function uploadImage(bytes: Uint8Array<ArrayBuffer>, key: string, send = fetch) {
  if (!key.trim()) throw new ApiError(503, "IMAGE_UNAVAILABLE", "Image uploads are unavailable.");

  const form = new FormData();
  // Keep credentials out of request URLs and URL-based tracing.
  form.set("key", key.trim());
  form.set("image", new Blob([bytes], { type: "image/webp" }), randomUUID() + ".webp");
  const endpoint = new URL("https://api.imgbb.com/1/upload");

  // Allow slow ImgBB responses within the browser's 60-second request budget.
  const signal = AbortSignal.timeout(45_000);
  try {
    const response = await send(endpoint, {
      method: "POST", body: form, redirect: "error", signal,
    });
    if (!response.ok) {
      console.error({ provider: "ImgBB", status: response.status });
      if (response.status === 429) {
        throw new ApiError(503, "IMAGE_PROVIDER_BUSY", "Image hosting is busy. Wait a moment before retrying.");
      }
      throw new ApiError(502, "IMAGE_PROVIDER_REJECTED", "Image hosting rejected the upload. Please try again later.");
    }
    const body = await response.json();
    const result = publicImageUrl.safeParse(body?.data?.url);
    if (body?.success === true && result.success) return result.data;
  } catch (error) {
    // Never log raw provider errors, response bodies or deletion links.
    if (error instanceof ApiError) throw error;
    if (signal.aborted || (error instanceof Error && error.name === "TimeoutError")) {
      throw new ApiError(504, "IMAGE_UPLOAD_TIMEOUT", "Image hosting took too long. Please retry the upload.");
    }
    if (!(error instanceof SyntaxError)) {
      throw new ApiError(502, "IMAGE_PROVIDER_UNREACHABLE", "Could not reach image hosting. Please retry the upload.");
    }
  }
  throw new ApiError(502, "IMAGE_INVALID_RESPONSE", "Image hosting did not return a valid image link.");
}
