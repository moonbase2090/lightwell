import assert from "node:assert/strict";
import { test } from "node:test";
import { mapFooterText } from "./map-footer.js";

test("a Cargo map keeps the cargo wording", () => {
  assert.deepEqual(mapFooterText({ crates: 8, modules: 133 }), { source: "cargo metadata --no-deps", mapped: "8 crates mapped" });
});

test("a map with no crates counts modules and does not mention cargo", () => {
  assert.deepEqual(mapFooterText({ crates: 0, modules: 29 }), { source: null, mapped: "29 modules mapped" });
  assert.deepEqual(mapFooterText({ crates: 0, modules: 1 }), { source: null, mapped: "1 module mapped" });
});
