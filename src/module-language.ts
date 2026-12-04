const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  python: "Python",
  go: "Go",
  jvm: "Java/Kotlin",
  java: "Java",
  kotlin: "Kotlin",
  html: "HTML",
  css: "CSS",
  scss: "SCSS",
  json: "JSON",
  php: "PHP",
  ruby: "Ruby",
  swift: "Swift",
  cpp: "C/C++",
  csharp: "C#",
  vb: "VB.NET",
  typescript: "TypeScript",
  javascript: "JavaScript",
  web: "Web",
  yaml: "YAML",
  terraform: "Terraform",
  dockerfile: "Dockerfile",
};

/** The detail-panel label for a module block. A block with no language is a Rust module. */
export function moduleKindLabel(language: string | undefined): string {
  if (language === undefined) return "Rust module";
  return `${LANGUAGE_NAMES[language] ?? "Source"} module`;
}

/** Rust modules list their `cfg` attributes; other languages list imports or the kind of declaration. */
export function moduleAttributesLabel(language: string | undefined): string {
  return language === undefined ? "COMPILE CONDITIONS" : "DETAILS";
}
