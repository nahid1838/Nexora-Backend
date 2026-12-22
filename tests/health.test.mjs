import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import handler, { app } from "../src/app.ts";

test("Vercel default handler serves GET /api/health without a database", async (t) => {
  assert.equal(typeof handler, "function");
  assert.equal(handler, app);
  const server = handler.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});
