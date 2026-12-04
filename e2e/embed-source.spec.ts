import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { test, expect } from "./helpers.js";

// A page that offers the project's files lets the embed viewer show a selected block's source.

const EMBED = "http://localhost:4174";

const scorecard = {
  facts: JSON.parse(readFileSync(fileURLToPath(new URL("../maps/scorecard.facts.json", import.meta.url)), "utf8")),
  annotations: JSON.parse(readFileSync(fileURLToPath(new URL("../maps/scorecard.annotations.json", import.meta.url)), "utf8")),
};

const RUST_FILE = ["//! Output formats.", "", "use std::fmt;", "", "pub enum Format { Json, Pretty }", "", "pub fn render(format: Format) -> String {", "    String::new()", "}", ""].join("\n");
const PYTHON_FILE = ["import os", "", "", "def settings():", "    return {}", "", "", "def font(size):", "    return size", ""].join("\n");

type Answer = { readonly path?: string; readonly content?: string; readonly error?: string; readonly bytes?: number };

/** Frame the viewer in a page on the same origin that hands it the map and answers file requests. */
async function frameViewer(page: Page, options: { files: Record<string, Answer>; offerSource: boolean; startingFirst?: boolean }) {
  await page.route(`${EMBED}/host`, (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><body style="margin:0">
      <iframe id="viewer" style="border:0;width:100vw;height:100vh" src="${EMBED}/?parentOrigin=${encodeURIComponent(EMBED)}"></iframe>
      <script>
        const viewer = document.getElementById("viewer");
        const to = (message) => viewer.contentWindow.postMessage(message, "${EMBED}");
        window.requestsSeen = [];
        let starting = window.startingFirst;
        window.finishStarting = () => { starting = false; to({ type: "lightwell:source-ready" }); };
        window.addEventListener("message", (event) => {
          if (event.origin !== "${EMBED}") return;
          const data = event.data;
          if (data.type === "lightwell:ready") to({ type: "lightwell:map", ...window.handedMap, source: window.offerSource });
          if (data.type === "lightwell:source-request") {
            window.requestsSeen.push(data.path);
            if (starting) { to({ type: "lightwell:source", id: data.id, error: "starting" }); return; }
            const answer = window.files[data.path];
            to({ type: "lightwell:source", id: data.id, ...(answer ?? { error: "not-found" }) });
          }
        });
      </script>`,
  }));
  await page.addInitScript((init) => {
    const w = window as unknown as Record<string, unknown>;
    w.handedMap = init.map;
    w.files = init.files;
    w.offerSource = init.offerSource;
    w.startingFirst = init.startingFirst;
  }, { map: scorecard, files: options.files, offerSource: options.offerSource, startingFirst: options.startingFirst ?? false });
  await page.goto(`${EMBED}/host`);
  const viewer = page.frameLocator("#viewer");
  await expect(viewer.getByLabel("Project summary")).toContainText("Scorecard");
  return viewer;
}

async function selectBlock(viewer: ReturnType<Page["frameLocator"]>, name: string) {
  await viewer.getByPlaceholder("Search blocks and features…").fill(name);
  await viewer.getByLabel("Map search results").getByRole("button").filter({ hasText: name }).first().click();
}

test.describe("embed source panel", () => {
  test("selecting a block shows its file, read-only, scrolled to the block", async ({ page }) => {
    const viewer = await frameViewer(page, {
      offerSource: true,
      files: {
        "crates/sc-cli/src/format.rs": { path: "crates/sc-cli/src/format.rs", content: RUST_FILE },
      },
    });
    await selectBlock(viewer, "format");
    const panel = viewer.getByLabel(/Source inspector for/);
    await expect(panel).toBeVisible();
    await expect(panel.getByText("READ-ONLY SOURCE")).toBeVisible();
    await expect(panel.locator("code").first()).toHaveText("crates/sc-cli/src/format.rs");
    await expect(panel.locator(".view-lines")).toContainText("pub enum Format");
    await expect(panel.getByRole("button", { name: /Open in editor/ })).toHaveCount(0);
  });

  test("a Python function opens at its declaration, and its details do not call it Rust", async ({ page }) => {
    const viewer = await frameViewer(page, {
      offerSource: true,
      files: {
        "packaging/make-dmg-background.py": { path: "packaging/make-dmg-background.py", content: PYTHON_FILE },
      },
    });
    await selectBlock(viewer, "font");
    const panel = viewer.getByLabel(/Source inspector for/);
    await expect(panel.locator(".view-lines")).toContainText("def font(size)");
    await expect(panel.locator(".inspector-position")).toHaveText(/LINE 8\s+COLUMN 1/);

    await panel.getByRole("button", { name: /close/i }).first().click();
    const details = viewer.locator(".details-panel");
    await expect(details).toContainText("Python module");
    await expect(details).not.toContainText("Rust module");
    await expect(details).not.toContainText("COMPILE CONDITIONS");
  });

  test("a file the page cannot show is explained in one line, not an empty editor", async ({ page }) => {
    const viewer = await frameViewer(page, {
      offerSource: true,
      files: {
        "crates/sc-cli/src/format.rs": { error: "binary" },
        "crates/sc-cli/src/pretty.rs": { error: "too-large", bytes: 600000 },
      },
    });
    await selectBlock(viewer, "format");
    await expect(viewer.getByLabel(/Source inspector for/)).toContainText("not text");
    await selectBlock(viewer, "pretty");
    await expect(viewer.getByLabel(/Source inspector for/)).toContainText("586 KB, too large");
  });

  test("while the page is starting the panel waits, and shows the file once the page is ready", async ({ page }) => {
    const viewer = await frameViewer(page, {
      offerSource: true,
      startingFirst: true,
      files: {
        "crates/sc-cli/src/format.rs": { path: "crates/sc-cli/src/format.rs", content: RUST_FILE },
      },
    });
    await selectBlock(viewer, "format");
    await expect(viewer.getByLabel(/Source inspector for/)).toBeVisible();
    await expect(viewer.getByLabel(/Source inspector for/).locator(".view-lines")).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { finishStarting: () => void }).finishStarting());
    await expect(viewer.getByLabel(/Source inspector for/).locator(".view-lines")).toContainText("pub enum Format");
  });

  test("without an offer of files the viewer shows details only and never asks for a file", async ({ page }) => {
    const viewer = await frameViewer(page, { offerSource: false, files: {} });
    await selectBlock(viewer, "format");
    await expect(viewer.locator(".details-panel")).toBeVisible();
    await expect(viewer.getByLabel(/Source inspector for/)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { requestsSeen: string[] }).requestsSeen)).toEqual([]);
  });
});
