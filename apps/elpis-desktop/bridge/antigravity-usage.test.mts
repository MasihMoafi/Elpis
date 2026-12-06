import assert from "node:assert/strict";
import { test } from "node:test";
import { antigravityLimits } from "./antigravity-usage.mts";

test("Antigravity reports remaining fractions independently of chat activity", () => {
  const groups = [{ name: "Pro", buckets: [
    { window: "weekly", remaining_fraction: 0.94 }, { window: "5h", remaining_fraction: 0 },
  ] }, { name: "Flash", buckets: [{ window: "weekly" }] }];
  const [pro, flash] = antigravityLimits(JSON.stringify({ command: { data: { groups } } }));
  assert.equal(pro?.primary?.usedPercent, 100);
  assert.equal(pro?.secondary?.usedPercent, 6);
  assert.equal(flash?.secondary?.usedPercent, null);
});
