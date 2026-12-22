import { crc32 } from "node:zlib";
import { fromBufferPromise } from "yauzl";
import { ApiError } from "../../shared/errors/ApiError.js";
import { parseProductFile, type FilePolicy } from "./product-file.js";

export const zipPolicy: FilePolicy = {
  maxBytes: 5 * 1024 * 1024,
  formats: [
    { extension: "zip", mime: "application/zip" },
    { extension: "zip", mime: "application/x-zip-compressed" },
  ],
};

const invalidZip = () => new ApiError(422, "INVALID_ZIP", "Choose a valid, unencrypted ZIP with safe file paths.");

// Inspect bounded streams without extracting any files to the filesystem.
async function inspectArchive(bytes: Buffer) {
  if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) throw invalidZip();
  const zip = await fromBufferPromise(bytes, { strictFileNames: true });
  try {
    if (zip.entryCount > 1000) throw invalidZip();
    let remaining = 50 * 1024 * 1024;
    let files = 0;
    const paths = new Set<string>();
    for await (const entry of zip.eachEntry()) {
      const path = entry.fileName.toLowerCase();
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (!path || paths.has(path) || /[\p{Cc}:]/u.test(path) || path.split("/").includes("..")
        || entry.isEncrypted() || ![0, 8].includes(entry.compressionMethod)
        || ![0, 0x4000, 0x8000].includes(mode) || entry.uncompressedSize > remaining
        || /\.(exe|cmd|bat|scr|com|msi|ps1|vbs|lnk|zip|rar|7z)[. ]*$/i.test(path)) throw invalidZip();
      paths.add(path);
      const local = await zip.readLocalFileHeaderPromise(entry);
      if (!local.fileName.equals(entry.fileNameRaw) || local.compressionMethod !== entry.compressionMethod
        || local.generalPurposeBitFlag !== entry.generalPurposeBitFlag) throw invalidZip();
      if (path.endsWith("/")) {
        if (entry.uncompressedSize !== 0) throw invalidZip();
        continue;
      }

      const stream = await zip.openReadStreamPromise(entry);
      let checksum = 0;
      let size = 0;
      for await (const chunk of stream) {
        remaining -= chunk.length;
        if (remaining < 0) throw invalidZip();
        size += chunk.length;
        checksum = crc32(chunk, checksum);
      }
      if (size !== entry.uncompressedSize || checksum !== entry.crc32) throw invalidZip();
      if (size) files++;
    }
    if (!files) throw invalidZip();
  } finally {
    zip.close();
  }
}

export type ZipUpload = Pick<Express.Multer.File, "originalname" | "mimetype" | "buffer">;

export async function validateZip(file: ZipUpload) {
  if (file.buffer.length > zipPolicy.maxBytes) throw new ApiError(413, "FILE_TOO_LARGE", "ZIP exceeds 5 MiB.");
  const metadata = parseProductFile({
    filename: file.originalname, mime: file.mimetype, bytes: file.buffer.length,
  }, zipPolicy);
  try {
    await inspectArchive(file.buffer);
  } catch {
    throw invalidZip();
  }
  return metadata;
}
