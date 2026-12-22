import { createClient } from "@supabase/supabase-js";
import { ApiError } from "../../shared/errors/ApiError.js";

const unavailable = () => new ApiError(503, "STORAGE_UNAVAILABLE", "Private storage is unavailable.");

// Never initialize storage during server startup. Other routes work without these settings.
export async function privateStorage(settings = process.env, send = fetch) {
  const url = settings.SUPABASE_URL?.trim();
  const secret = settings.SUPABASE_SECRET_KEY?.trim();
  const bucket = settings.SUPABASE_PRIVATE_BUCKET?.trim();
  if (!url || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !secret
    || !bucket || !/^[a-zA-Z0-9_-]+$/.test(bucket)) throw unavailable();

  const client = createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => send(input, {
      ...init, redirect: "error", signal: AbortSignal.timeout(30_000),
    }) },
  });
  const { data, error } = await client.storage.getBucket(bucket);
  if (error || data?.public !== false || data.id !== bucket) throw unavailable();
  const storage = client.storage.from(bucket);
  return {
    async signUpload(key: string, maxBytes: number) {
      // A signed PUT bypasses Express. Storage must enforce the same hard ceiling.
      if (data.file_size_limit !== maxBytes) {
        throw new ApiError(503, "UPLOAD_LIMIT_REQUIRED", "Large ZIP uploads require a 5 MiB private bucket limit.");
      }
      const result = await storage.createSignedUploadUrl(key, { upsert: false });
      if (result.error || !result.data?.signedUrl.startsWith(url + "/storage/v1/object/upload/sign/")) throw unavailable();
      return result.data.signedUrl;
    },
    async readUpload(key: string, maxBytes: number) {
      if (data.file_size_limit !== maxBytes) throw unavailable();
      const result = await storage.download(key);
      if (result.error || !result.data) throw new ApiError(422, "UPLOAD_MISSING", "Upload the ZIP again.");
      if (result.data.size > maxBytes) throw new ApiError(413, "FILE_TOO_LARGE", "ZIP exceeds 5 MiB.");
      return Buffer.from(await result.data.arrayBuffer());
    },
    async put(key: string, bytes: Buffer) {
      const result = await storage.upload(key, bytes, { contentType: "application/zip", upsert: false });
      if (result.error || result.data?.path !== key) throw unavailable();
    },
    async remove(key: string) {
      const result = await storage.remove([key]);
      if (result.error) throw unavailable();
    },
    async sign(key: string) {
      const result = await storage.createSignedUrl(key, 60, { download: true });
      if (result.error || !result.data?.signedUrl.startsWith(url + "/storage/v1/object/sign/")) throw unavailable();
      return result.data.signedUrl;
    },
  };
}
