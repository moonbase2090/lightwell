import type { MapStats } from "./model.js";

/** The status bar's wording for how a map was made and what it holds. A map with no crates is not a Cargo map. */
export function mapFooterText(stats: Pick<MapStats, "crates" | "modules">): { readonly source: string | null; readonly mapped: string } {
  if (stats.crates > 0) return { source: "cargo metadata --no-deps", mapped: `${stats.crates} crates mapped` };
  return { source: null, mapped: `${stats.modules} ${stats.modules === 1 ? "module" : "modules"} mapped` };
}
