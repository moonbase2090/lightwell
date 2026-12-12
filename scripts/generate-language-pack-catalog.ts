import { writeFileSync } from "node:fs";
import path from "node:path";
import { BUILTIN_LANGUAGE_PACKS } from "../src/languages/builtin-packs.js";
import { manifestForLanguagePack } from "../src/languages/loader.js";

const repositoryRoot = process.cwd();
const outputPaths = [
  path.join(
    repositoryRoot,
    "src",
    "languages",
    "manifests",
    "builtin.language-packs.json",
  ),
  path.join(
    repositoryRoot,
    "crates",
    "lightwell-core",
    "resources",
    "builtin.language-packs.json",
  ),
];
const manifests = BUILTIN_LANGUAGE_PACKS.map(manifestForLanguagePack);
const contents = `${JSON.stringify(manifests, null, 2)}\n`;
for (const outputPath of outputPaths) {
  writeFileSync(outputPath, contents, "utf8");
}
console.log(`Wrote ${manifests.length} built-in language pack manifests to both catalogs.`);
