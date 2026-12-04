import assert from "node:assert/strict";
import { test } from "node:test";
import { locateDeclarationLine } from "./block-line.js";

test("finds a Python function and a class by name", () => {
  const source = "import math\n\n\nclass Calc:\n    pass\n\n\ndef add(a, b):\n    return a + b\n";
  assert.equal(locateDeclarationLine(source, "add"), 8);
  assert.equal(locateDeclarationLine(source, "Calc"), 4);
});

test("finds a Rust function and module, and skips a call or a longer name", () => {
  const source = "use std::fmt;\nfn address() {}\nfn call() { add(); }\npub mod helpers;\npub fn add() {}\n";
  assert.equal(locateDeclarationLine(source, "add"), 5);
  assert.equal(locateDeclarationLine(source, "helpers"), 4);
});

test("finds TypeScript, Go and exported declarations", () => {
  assert.equal(locateDeclarationLine("const x = 1;\nexport async function load() {}\n", "load"), 2);
  assert.equal(locateDeclarationLine("package main\n\nfunc Run() {}\n", "Run"), 3);
  assert.equal(locateDeclarationLine("a\nexport interface Shape {}\n", "Shape"), 2);
});

test("uses the last part of a qualified name", () => {
  assert.equal(locateDeclarationLine("mod a;\nfn parse() {}\n", "crate::util::parse"), 2);
});

test("a whole-file block, or a name the file does not declare, starts at line 1", () => {
  assert.equal(locateDeclarationLine("def other():\n    pass\n", "calc.py"), 1);
  assert.equal(locateDeclarationLine("x = 1\n", "missing"), 1);
  assert.equal(locateDeclarationLine("x = 1\n", ""), 1);
});
