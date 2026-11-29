import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const scale = 4;
const centerX = (word) => word.left + word.width / 2;
const centerY = (word) => word.top + word.height / 2;
const sameRow = (left, right) => Math.abs(centerY(left) - centerY(right)) < Math.max(left.height, right.height) / 2;

export function readWords(tsv) {
  return tsv.split("\n").flatMap((line) => {
    const columns = line.split("\t");
    if (columns[0] !== "5" || columns.length < 12 || Number(columns[10]) < 0) return [];
    const [left, top, width, height] = columns.slice(6, 10).map(Number);
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return [];
    return [{ left, top, width, height, text: columns[11].toLowerCase().replace(/[^a-z]/g, "") }];
  });
}

export function findMapControls(words) {
  const matches = [];
  for (const atlas of words.filter((word) => ["atlas", "alas"].includes(word.text))) {
    for (const files of words.filter((word) => ["files", "fles", "file"].includes(word.text))) {
      const gap = files.left - atlas.left - atlas.width;
      if (!sameRow(atlas, files) || gap < atlas.height || gap > atlas.height * 20) continue;
      const modules = words.find((word) => word.text === "modules" && sameRow(atlas, word)
        && word.left > atlas.left + atlas.width && word.left + word.width < files.left);
      // Borders can obscure Modules. Its two named neighbors still locate the button.
      const x = modules ? centerX(modules) : (centerX(atlas) + centerX(files)) / 2;
      matches.push({ atlas, files, x, y: (centerY(atlas) + centerY(files)) / 2 });
    }
  }
  if (matches.length !== 1) throw new Error(`Expected one Atlas / Modules / Files row; found ${matches.length}.`);
  return matches[0];
}

export function mapCrop(words) {
  const controls = findMapControls(words);
  const footer = words.find((word) => word.top > controls.y && (word.text === "featuregroups"
    || word.text === "feature" && words.some((next) => next.text === "groups" && next.left > word.left && sameRow(word, next))));
  if (!footer) throw new Error("Could not locate the Feature groups boundary below the map.");
  let right = controls.files;
  for (const word of words.filter((item) => item.left > controls.files.left && sameRow(controls.files, item)).sort((a, b) => a.left - b.left)) {
    if (word.left - right.left - right.width > Math.max(word.height, right.height) * 3) break;
    right = word;
  }
  const top = Math.ceil((controls.atlas.top + controls.atlas.height * 2) / scale);
  const bottom = Math.floor((footer.top - footer.height) / scale);
  const width = Math.floor((right.left + right.width) / scale);
  if (bottom <= top) throw new Error("The recognized map boundaries overlap.");
  return `${width}x${bottom - top}+0+${top}`;
}

export function toolbarCrop(words, width) {
  const show = words.find((word) => word.text === "showchanges" || word.text === "show" && words.some((next) => next.text === "changes" && next.left > word.left && sameRow(word, next)));
  if (!show) throw new Error("Could not locate the Show changes toolbar label.");
  const top = Math.max(0, Math.floor((show.top - show.height) / scale));
  const height = Math.ceil(show.height * 4 / scale);
  return { top, height, geometry: `${width}x${height}+0+${top}` };
}

function scan(image, prefix, threshold) {
  const ocrImage = `${prefix}-ocr.png`;
  execFileSync("convert", [image, "-colorspace", "Gray", "-threshold", threshold, "-negate", "-resize", `${scale * 100}%`, ocrImage]);
  const tsv = execFileSync("tesseract", [ocrImage, "stdout", "--psm", "11", "tsv"], { encoding: "utf8" });
  writeFileSync(`${prefix}.tsv`, tsv);
  return readWords(tsv);
}

export function recognize(image, prefix) {
  const words = scan(image, prefix, "55%");
  try { findMapControls(words); return words; } catch { /* Retry the named toolbar as a single OCR line. */ }
  const width = execFileSync("identify", ["-format", "%w", image], { encoding: "utf8" }).trim();
  const crop = toolbarCrop(words, width);
  const rowImage = `${prefix}-row-ocr.png`;
  // Remove long button borders without erasing the smaller text strokes.
  const lineLength = Math.ceil(crop.height * scale / 2.5);
  execFileSync("convert", [image, "-crop", crop.geometry, "+repage", "-colorspace", "Gray", "-threshold", "25%", "-resize", `${scale * 100}%`,
    "(", "+clone", "-morphology", "Open", `Rectangle:${lineLength}x1`, ")",
    "(", "-clone", "0", "-morphology", "Open", `Rectangle:1x${lineLength}`, ")",
    "-evaluate-sequence", "Subtract", "-negate", rowImage]);
  const rowTsv = execFileSync("tesseract", [rowImage, "stdout", "--psm", "6", "tsv"], { encoding: "utf8" });
  writeFileSync(`${prefix}-row.tsv`, rowTsv);
  const rowWords = readWords(rowTsv).map((word) => ({ ...word, top: word.top + crop.top * scale }));
  return words.filter((word) => centerY(word) < crop.top * scale || centerY(word) > (crop.top + crop.height) * scale).concat(rowWords);
}

function main() {
  const [mode, input, prefix] = process.argv.slice(2);
  if (mode === "click") {
    const image = `${prefix}.png`;
    execFileSync("import", ["-window", input, image]);
    const target = findMapControls(recognize(image, prefix));
    console.log(`${Math.round(target.x / scale)} ${Math.round(target.y / scale)}`);
  } else if (mode === "map") {
    const words = recognize(input, prefix);
    const footerWords = scan(input, `${prefix}-footer`, "25%")
      .filter((word) => ["feature", "groups", "featuregroups"].includes(word.text));
    console.log(mapCrop(words.concat(footerWords)));
  } else {
    throw new Error("Usage: capture-map-controls.mjs click <window-id> <artifact-prefix> | map <image> <artifact-prefix>");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
