import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import sharp from "sharp";
import { app } from "../src/app.ts";
import { uploadImage } from "../src/integrations/imgbb/upload.ts";
import { errorHandler } from "../src/middleware/errorHandler.ts";
import { imageRoutes } from "../src/modules/images/images.routes.ts";
import { prepareImage } from "../src/modules/images/image.ts";

const url = "https://i.ibb.co/test/clean.webp";
const output = { success: true, data: { url, delete_url: "private" } };

test("accepted image formats are decoded and normalized to WebP within the 2 MiB cap", async () => {
  const max = 2 * 1024 * 1024;
  for (const ext of ["jpg", "jpeg", "webp", "png"]) {
    const format = ext === "jpg" ? "jpeg" : ext;
    const buffer = await sharp({ create: { width: 4, height: 4, channels: 3, background: "black" } })
      .toFormat(format).toBuffer();
    const bytes = await prepareImage({ mimetype: "image/" + format, originalname: "test." + ext, buffer }, max);
    assert.equal((await sharp(bytes).metadata()).format, "webp");
  }
  await assert.rejects(prepareImage({ buffer: Buffer.alloc(max + 1) }, max), { status: 413 });
});

test("ImgBB only returns a validated public URL and hides provider errors", async () => {
  const bytes = new Uint8Array([1]);
  const saved = await uploadImage(bytes, "fixture", async (endpoint, options) => {
    assert.equal(endpoint.origin, "https://api.imgbb.com");
    assert.equal(endpoint.search, "");
    assert.equal(options.body.get("key"), "fixture");
    assert.equal(options.body.get("image").type, "image/webp");
    return Response.json(output);
  });
  assert.equal(saved, url);
  await assert.rejects(uploadImage(bytes, ""), { status: 503 });
  for (const fake of [
    () => Response.json({ success: true, data: { url: "https://example.org/image.png" } }),
    () => { throw new Error("fixture"); },
  ]) {
    await assert.rejects(uploadImage(bytes, "fixture", fake),
      error => error.status === 502 && !error.message.includes("fixture"));
  }
});

test("ImgBB distinguishes slow, busy and rejected uploads without leaking credentials", async () => {
  const bytes = new Uint8Array([1]);
  const send = fake => uploadImage(bytes, "private-fixture", fake);
  await assert.rejects(send(() => { throw new DOMException("private-fixture", "TimeoutError"); }),
    { status: 504, code: "IMAGE_UPLOAD_TIMEOUT" });
  for (const [status, code] of [[429, "IMAGE_PROVIDER_BUSY"], [400, "IMAGE_PROVIDER_REJECTED"]]) {
    await assert.rejects(send(() => Response.json({ error: "private-fixture" }, { status })),
      error => error.code === code && !error.message.includes("private-fixture"));
  }
});

test("the actual image endpoint requires authentication before parsing uploads", async t => {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/images", { method: "POST" });
  assert.equal(response.status, 401);
});

test("multipart checks, image conversion, missing key and output privacy", async t => {
  const api = express();
  const savedKey = process.env.IMGBB_API_KEY;
  const uploaded = [];
  api.use(imageRoutes(1024, async bytes => {
    uploaded.push(bytes);
    return url;
  }, (_req, _res, next) => next()));
  api.use(errorHandler);
  const server = api.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    if (savedKey === undefined) delete process.env.IMGBB_API_KEY;
    else process.env.IMGBB_API_KEY = savedKey;
  });
  const post = body => fetch("http://127.0.0.1:" + server.address().port, { method: "POST", body });
  const png = await sharp({ create: { width: 5, height: 5, channels: 3, background: "red" } }).png().toBuffer();
  const form = (bytes = png, name = "photo.png", type = "image/png") => {
    const body = new FormData();
    body.set("image", new Blob([bytes], { type }), name);
    return body;
  };
  delete process.env.IMGBB_API_KEY;
  assert.equal((await post(form())).status, 503);
  process.env.IMGBB_API_KEY = "fixture";
  assert.equal((await post("text")).status, 415);
  assert.equal((await post(new FormData())).status, 400);
  const extra = form();
  extra.set("owner", "other");
  assert.equal((await post(extra)).status, 400);
  assert.equal((await post(form(Buffer.alloc(1025)))).status, 413);
  assert.equal((await post(form(png, "test.jpg", "image/jpeg"))).status, 422);
  assert.equal((await post(form(png.subarray(0, 30)))).status, 422);
  assert.equal((await post(form(png, "test.svg", "image/svg+xml"))).status, 422);
  assert.equal(uploaded.length, 0);
  const response = await post(form());
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { data: { url } });
  assert.equal((await sharp(uploaded[0]).metadata()).format, "webp");
});
