/** Keywords that introduce a named declaration in the languages Lightwell maps. */
const DECLARATION_KEYWORDS = [
  "fn", "def", "class", "function", "func", "mod", "struct", "enum", "trait", "impl", "type",
  "interface", "const", "let", "var", "module", "namespace", "object", "record", "protocol", "extension",
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The 1-based line where a block's declaration starts: the first line that declares its name.
 * A block that is a whole file, or whose name is not declared in the file, starts at line 1.
 */
export function locateDeclarationLine(content: string, label: string): number {
  const name = label.split(/::|\.|\//).filter((part) => part !== "").at(-1) ?? "";
  if (name === "") return 1;
  const declaration = new RegExp(`(?:^|[^\\w$])(?:${DECLARATION_KEYWORDS.join("|")})\\s+${escapeRegExp(name)}(?![\\w$])`);
  const lines = content.split("\n");
  const index = lines.findIndex((line) => declaration.test(line));
  return index === -1 ? 1 : index + 1;
}
