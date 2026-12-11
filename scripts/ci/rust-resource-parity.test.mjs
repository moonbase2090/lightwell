import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Rust language-pack resource matches the generated catalog", () => {
  assert.deepEqual(
    readJson("crates/lightwell-core/resources/builtin.language-packs.json"),
    readJson("src/languages/manifests/builtin.language-packs.json"),
  );
});

test("Rust ignored-directory resource matches the shared list", () => {
  assert.deepEqual(
    readJson("crates/lightwell-core/resources/workspace-ignored-directories.json"),
    readJson("shared/workspace-ignored-directories.json"),
  );
});

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}
