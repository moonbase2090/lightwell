import assert from "node:assert/strict";
import { test } from "node:test";
import { moduleAttributesLabel, moduleKindLabel } from "./module-language.js";

test("a module with no language is a Rust module with compile conditions", () => {
  assert.equal(moduleKindLabel(undefined), "Rust module");
  assert.equal(moduleAttributesLabel(undefined), "COMPILE CONDITIONS");
});

test("a Python or TypeScript module is not called Rust and has no compile conditions", () => {
  assert.equal(moduleKindLabel("python"), "Python module");
  assert.equal(moduleKindLabel("typescript"), "TypeScript module");
  assert.equal(moduleAttributesLabel("python"), "DETAILS");
});

test("a language with no name of its own reads as a source module", () => {
  assert.equal(moduleKindLabel("cobol"), "Source module");
});
