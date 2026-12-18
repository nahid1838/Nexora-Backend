import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { app } from "../src/app.ts";
import { env, readEnv } from "../src/config/env.ts";
import { errorHandler } from "../src/middleware/errorHandler.ts";
import { requestId } from "../src/middleware/requestId.ts";
import { readPagination, paginated } from "../src/shared/pagination.ts";

async function listen(t, application) {
  const server = application.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test("local defaults and required production settings", () => {
  assert.equal(readEnv({}).port, 5000);
  assert.throws(() => readEnv({ NODE_ENV: "production" }), /SITE_ORIGIN/);
  assert.throws(() => readEnv({ SITE_ORIGIN: "https://example.org/path" }), /SITE_ORIGIN/);
  assert.throws(() => readEnv({ PORT: "65536" }), /PORT/);
});

test("reject invalid origins, invalid JSON, oversized bodies and unknown routes safely", async (t) => {
  const url = await listen(t, app);
  const ok = await fetch(url + "/api/health", { headers: { Origin: env.siteOrigin } });
  assert.equal(ok.status, 200);

  const json = { method: "POST", headers: { "Content-Type": "application/json" } };
  const ids = new Set();
  for (const [path, options, status, code] of [
    ["/api/health", { headers: { Origin: "https://untrusted.invalid" } }, 403, "ORIGIN_DENIED"],
    ["/api/health", { ...json, body: '{"private":"sensitive"' }, 400, "INVALID_JSON"],
    ["/api/health", { ...json, body: "x".repeat(110000) }, 413, "BODY_TOO_LARGE"],
    ["/api/missing?sensitive", {}, 404, "NOT_FOUND"],
  ]) {
    const response = await fetch(url + path, options);
    const { error } = await response.json();
    assert.equal(response.status, status);
    assert.equal(error.code, code);
    assert.ok(error.requestId);
    assert.equal(error.requestId, response.headers.get("x-request-id"));
    assert.doesNotMatch(JSON.stringify(error), /sensitive|stack/);
    ids.add(error.requestId);
  }
  assert.equal(ids.size, 4);
});

test("unexpected errors are redacted in logs and responses", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const sample = express();
  sample.use(requestId);
  sample.get("/", () => { throw new Error("sensitive"); });
  sample.use(errorHandler);
  const response = await fetch(await listen(t, sample));
  assert.equal(response.status, 500);
  const { error } = await response.json();
  assert.equal(error.code, "INTERNAL_ERROR");
  assert.doesNotMatch(JSON.stringify([error, log.mock.calls[0].arguments]), /sensitive/);
});

test("pagination defaults, counts and limits", () => {
  assert.deepEqual(paginated([], 0, readPagination({})), {
    data: [], meta: { total: 0, page: 1, pageSize: 12, totalPages: 0 },
  });
  assert.equal(paginated([], 13, readPagination({ page: "2" })).meta.totalPages, 2);
  for (const query of [{ page: "0" }, { pageSize: "51" }, { page: ["1"] }]) {
    assert.throws(() => readPagination(query), { code: "INVALID_PAGE" });
  }
});
