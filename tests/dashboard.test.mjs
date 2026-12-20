import assert from "node:assert/strict";
import test from "node:test";
import { registrationMonths } from "../src/modules/dashboard/dashboard.service.ts";

test("registration buckets follow Dhaka time across the year boundary", () => {
  assert.equal(registrationMonths(new Date("2026-12-31T17:59:59Z")).at(-1), "2026-12");
  assert.deepEqual(registrationMonths(new Date("2026-12-31T18:00:00Z")),
    ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01"]);
});
