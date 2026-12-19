import sharp from "sharp";
import { ApiError } from "../../shared/errors/ApiError.js";

const invalid = () => new ApiError(422, "INVALID_IMAGE", "Choose a valid JPEG, PNG or WebP image.");

export async function prepareImage(file: Express.Multer.File, maxBytes: number) {
  if (file.buffer.length > maxBytes) throw new ApiError(413, "IMAGE_TOO_LARGE", "Image exceeds the size limit.");
  const extension = file.originalname.split(".").pop()?.toLowerCase();
  const format = extension === "jpg" ? "jpeg" : extension;
  if (!file.originalname.includes(".") || !format || !["jpeg", "png", "webp"].includes(format)
    || file.mimetype !== "image/" + format) throw invalid();

  try {
    const source = sharp(file.buffer, { limitInputPixels: 16_000_000, failOn: "warning" });
    const info = await source.metadata();
    if (info.format !== format || (info.pages ?? 1) !== 1) throw invalid();

    // Decode and re-encode to remove metadata and any trailing non-image content.
    const clean = await source.rotate().resize({
      width: 2400, height: 2400, fit: "inside", withoutEnlargement: true,
    }).webp({ quality: 85 }).toBuffer();
    if (clean.length > maxBytes) throw new ApiError(413, "IMAGE_TOO_LARGE", "Optimized image exceeds the size limit.");
    return new Uint8Array(clean);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw invalid();
  }
}
