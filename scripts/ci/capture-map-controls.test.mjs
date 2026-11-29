import assert from "node:assert/strict";
import test from "node:test";
import { findMapControls, mapCrop, readWords, toolbarCrop } from "./capture-map-controls.mjs";

const word = (text, left, top, width = 120, height = 40) => ({ text, left, top, width, height });
const toolbar = [word("atlas", 2000, 600), word("modules", 2140, 600, 180), word("files", 2340, 600), word("states", 2480, 600)];

test("Modules follows the recognized label after a toolbar move and resize", () => {
  const moved = toolbar.map((item) => ({ ...item, left: item.left * 1.5 + 400, top: item.top * 1.5 + 240, width: item.width * 1.5, height: item.height * 1.5 }));
  const target = findMapControls(moved);
  assert.equal(target.x, 3745);
  assert.equal(target.y, 1170);
});

test("obscured Modules is located between its same-row named neighbors", () => {
  const target = findMapControls(toolbar.filter((item) => item.text !== "modules"));
  assert.equal(target.x, 2230);
  assert.equal(target.y, 620);
});

test("the Modules word wins when it is offset from its neighbors midpoint", () => {
  const target = findMapControls([word("atlas", 2000, 600), word("modules", 2160, 600, 100), word("files", 2340, 600)]);
  assert.equal(target.x, 2210);
  assert.equal(target.y, 620);
});

test("map text and unrelated Atlas / Files rows cannot produce a click", () => {
  assert.throws(() => findMapControls([word("atlas", 100, 100), word("files", 500, 500)]), /found 0/);
  assert.throws(() => findMapControls([word("atlas", 100, 100), word("files", 5000, 100)]), /found 0/);
  assert.throws(() => findMapControls([...toolbar, ...toolbar.map((item) => ({ ...item, top: 2000 }))]), /found 2/);
});

test("map OCR excludes the toolbar, footer and source column using label bounds", () => {
  const words = [...toolbar, word("feature", 80, 2400), word("groups", 240, 2400), word("source", 3000, 600)];
  assert.equal(mapCrop(words), "650x420+0+170");
  const moved = words.map((item) => ({ ...item, top: item.top + 400 }));
  assert.equal(mapCrop(moved), "650x420+0+270");
  assert.throws(() => mapCrop(toolbar), /Feature groups/);
});

test("map bounds ignore a Feature groups heading above the toolbar", () => {
  const words = [word("feature", 80, 100), word("groups", 240, 100), ...toolbar, word("feature", 80, 2400), word("groups", 240, 2400)];
  assert.equal(mapCrop(words), "650x420+0+170");
});

test("TSV parsing accepts word boxes and rejects hierarchy and invalid geometry", () => {
  const rows = [
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
    "5\t1\t1\t1\t1\t1\t2000\t600\t120\t40\t80\t|Atlas|",
    "4\t1\t1\t1\t1\t0\t0\t0\t3000\t1000\t-1\t",
    "5\t1\t1\t1\t1\t2\tNaN\t600\t120\t40\t80\tFiles",
    "5\t1\t1\t1\t1\t3\t2340\t600\t0\t40\t80\tFiles",
  ];
  assert.deepEqual(readWords(rows.join("\n")), [word("atlas", 2000, 600)]);
});

test("the focused OCR row follows Show changes, including a merged OCR word", () => {
  const words = [word("show", 135, 699, 122, 38), word("changes", 271, 700, 190, 45)];
  assert.deepEqual(toolbarCrop(words, 1280), { top: 165, height: 38, geometry: "1280x38+0+165" });
  assert.equal(toolbarCrop([word("showchanges", 400, 1099, 326, 38)], 1500).geometry, "1500x38+0+265");
  assert.throws(() => toolbarCrop([word("show", 100, 100), word("changes", 400, 900)], 1280), /Show changes/);
});
