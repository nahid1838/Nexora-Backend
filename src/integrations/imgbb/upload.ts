import { randomUUID } from "node:crypto";
import { publicImageUrl } from "../../modules/products/products.schema.js";
import { ApiError } from "../../shared/errors/ApiError.js";

export async function uploadImage(bytes: Uint8Array<ArrayBuffer>, key: string, send = fetch) {
  if (!key.trim()) throw new ApiError(503, "IMAGE_UNAVAILABLE", "Image uploads are unavailable.");

  const form = new FormData();
  form.set("image", new Blob([bytes], { type: "image/webp" }), randomUUID() + ".webp");
  const endpoint = new URL("https://api.imgbb.com/1/upload");
  endpoint.searchParams.set("key", key);

  try {
    const response = await send(endpoint, {
      method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) {
      const body = await response.json();
      const result = publicImageUrl.safeParse(body?.data?.url);
      if (body?.success === true && result.success) return result.data;
    }
  } catch {
    // Provider errors can include the key, deletion link or request URL.
  }
  throw new ApiError(502, "IMAGE_UPLOAD_FAILED", "Unable to save the image. Please try again later.");
}
