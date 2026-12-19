import { Router, type RequestHandler } from "express";
import multer from "multer";
import { uploadImage } from "../../integrations/imgbb/upload.js";
import { requestLimit } from "../../middleware/rateLimit.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { prepareImage } from "./image.js";

export function imageRoutes(maxBytes: number, publish = uploadImage, authenticate: RequestHandler = verifyToken) {
  const router = Router();
  const receive = multer({
    storage: multer.memoryStorage(),
    limits: { files: 1, fields: 0, parts: 1, fileSize: maxBytes },
  }).single("image");

  const readImage: RequestHandler = (request, response, next) => {
    if (!request.is("multipart/form-data")) {
      throw new ApiError(415, "INVALID_MEDIA", "Send an image using multipart/form-data.");
    }
    receive(request, response, error => {
      if (error?.code === "LIMIT_FILE_SIZE") {
        return next(new ApiError(413, "IMAGE_TOO_LARGE", "Image exceeds the size limit."));
      }
      if (error || !request.file) {
        return next(new ApiError(400, "INVALID_UPLOAD", "Send exactly one file named image."));
      }
      next();
    });
  };

  router.post("/", requestLimit(30), authenticate, readImage, async (request, response) => {
    if (!request.file) throw new ApiError(400, "MISSING_IMAGE", "Choose an image.");
    const key = process.env.IMGBB_API_KEY?.trim();
    if (!key) throw new ApiError(503, "IMAGE_UNAVAILABLE", "Image uploads are unavailable.");
    const bytes = await prepareImage(request.file, maxBytes);
    const url = await publish(bytes, key);
    response.status(201).json({ data: { url } });
  });
  return router;
}
