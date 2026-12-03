import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test as base } from "@playwright/test";
import { test, expect } from "./helpers.js";

// The embed build (`npm run build:embed`) shows a map that the framing page posts to it.

const EMBED = "http://localhost:4174";
// The framing page is served from the viewer's own origin, as the try page does. A different
// origin string stands in for a page the viewer was not told to trust.
const HOST_ORIGIN = EMBED;
const OTHER_ORIGIN = "http://127.0.0.1:4174";

function readMap(name: string): { facts: unknown; annotations: unknown } {
  const read = (suffix: string): unknown =>
    JSON.parse(readFileSync(fileURLToPath(new URL(`../maps/${name}.${suffix}.json`, import.meta.url)), "utf8"));
  return { facts: read("facts"), annotations: read("annotations") };
}

const scorecard = readMap("scorecard");
const prismattyc = readMap("prismattyc");

test.describe("embed build", () => {
  test("shows a handed-in map, takes a live update, and makes no network request for data", async ({ page }) => {
    const requests: { url: string; type: string }[] = [];
    page.on("request", (request) => requests.push({ url: request.url(), type: request.resourceType() }));

    await page.goto("/");
    // No map yet: the viewer waits, and the checked-in preview maps are not offered.
    await expect(page.getByLabel("Project summary")).toBeHidden();

    await page.evaluate((map) => window.postMessage({ type: "lightwell:map", ...map }, "*"), scorecard);
    await expect(page.getByLabel("Project summary")).toContainText("Scorecard");
    await expect(page.getByRole("combobox", { name: "PROJECT" }).locator("option")).toHaveText(["Scorecard"]);

    await page.evaluate((map) => window.postMessage({ type: "lightwell:map", ...map }, "*"), prismattyc);
    await expect(page.getByLabel("Project summary")).toContainText("Prismattyc");

    // Every request was one of the build's own files; none was a fetch, XHR or socket.
    const dataTypes = new Set(["fetch", "xhr", "websocket", "eventsource", "ping", "other"]);
    expect(requests.filter((request) => !request.url.startsWith(`${EMBED}/`))).toEqual([]);
    expect(requests.filter((request) => dataTypes.has(request.type))).toEqual([]);
  });

  test("the bundle carries none of the checked-in preview maps", async ({ page }) => {
    const bodies: Promise<string>[] = [];
    page.on("response", (response) => {
      if (response.request().resourceType() === "script") bodies.push(response.text());
    });
    await page.goto("/");
    await expect(page.getByText("Loading workspaces")).toBeVisible();
    const scripts = await Promise.all(bodies);
    expect(scripts.length).toBeGreaterThan(0);
    // Phrases from the checked-in maps, which hold project notes that are not meant to ship in the embed.
    for (const phrase of ["local code-quality gate", "workspace:prismattyc", "workspace:scorecard"]) {
      expect(scripts.some((script) => script.includes(phrase)), `the bundle contains "${phrase}"`).toBe(false);
    }
  });

  test("a page that frames the viewer hands it a map once the viewer says it is ready", async ({ page }) => {
    await page.route(`${HOST_ORIGIN}/host`, (route) => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><body style="margin:0">
        <iframe id="viewer" style="border:0;width:100vw;height:100vh" src="${EMBED}/?parentOrigin=${encodeURIComponent(HOST_ORIGIN)}"></iframe>
        <script>
          window.addEventListener("message", (event) => {
            if (event.origin !== "${EMBED}" || event.data.type !== "lightwell:ready") return;
            document.getElementById("viewer").contentWindow.postMessage({ type: "lightwell:map", ...window.handedMap }, "${EMBED}");
          });
        </script>`,
    }));
    await page.addInitScript((map) => { (window as unknown as { handedMap: unknown }).handedMap = map; }, scorecard);
    await page.goto(`${HOST_ORIGIN}/host`);
    await expect(page.frameLocator("#viewer").getByLabel("Project summary")).toContainText("Scorecard");
  });

  test("a viewer pinned to one parent origin ignores a page from another origin", async ({ page }) => {
    await page.route(`${HOST_ORIGIN}/host`, (route) => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><body style="margin:0">
        <iframe id="viewer" style="border:0;width:100vw;height:100vh" src="${EMBED}/?parentOrigin=${encodeURIComponent(OTHER_ORIGIN)}"></iframe>
        <script>
          const frame = document.getElementById("viewer");
          frame.addEventListener("load", () => {
            frame.contentWindow.postMessage({ type: "lightwell:map", ...window.handedMap }, "${EMBED}");
          });
        </script>`,
    }));
    await page.addInitScript((map) => { (window as unknown as { handedMap: unknown }).handedMap = map; }, scorecard);
    await page.goto(`${HOST_ORIGIN}/host`);
    const viewer = page.frameLocator("#viewer");
    await page.waitForTimeout(1500);
    await expect(viewer.getByLabel("Project summary")).toBeHidden();
  });

  test("the status bar does not call a map with no crates a cargo map", async ({ page }) => {
    await page.goto("/");
    await page.evaluate((map) => window.postMessage({ type: "lightwell:map", ...map }, "*"), scorecard);
    await expect(page.locator(".statusbar")).toContainText("cargo metadata --no-deps");
    await expect(page.locator(".statusbar")).toContainText("8 crates mapped");
    const noCrates = { ...scorecard, facts: { ...(scorecard.facts as { stats: object }), stats: { ...(scorecard.facts as { stats: object }).stats, crates: 0, modules: 29 } } };
    await page.evaluate((map) => window.postMessage({ type: "lightwell:map", ...map }, "*"), noCrates);
    await expect(page.locator(".statusbar")).toContainText("29 modules mapped");
    await expect(page.locator(".statusbar")).not.toContainText("cargo");
    await expect(page.locator(".statusbar")).not.toContainText("crates mapped");
  });

  test("a map for another project arrives while a block is selected", async ({ page }) => {
    await page.goto("/");
    await page.evaluate((map) => window.postMessage({ type: "lightwell:map", ...map }, "*"), scorecard);
    await expect(page.getByLabel("Project summary")).toContainText("Scorecard");
    await page.getByPlaceholder("Search blocks and features…").fill("main");
    await page.keyboard.press("Enter");
    await page.evaluate((map) => window.postMessage({ type: "lightwell:map", ...map }, "*"), prismattyc);
    await expect(page.getByLabel("Project summary")).toContainText("Prismattyc");
    // The console gate fails this test on any page error.
    await expect(page.getByText(/Could not apply a live map update/)).toBeHidden();
  });

  test("a map the viewer cannot read shows an error, and a valid map handed in after it replaces the error", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => window.postMessage({ type: "lightwell:map", facts: { nope: true } }, "*"));
    await expect(page.getByText(/Could not load map data|does not match/i).first()).toBeVisible();
    await page.evaluate((map) => window.postMessage({ type: "lightwell:map", ...map }, "*"), scorecard);
    await expect(page.getByLabel("Project summary")).toContainText("Scorecard");
  });

  test("the viewer loads all of its files, the logo included, from the path it is hosted at", async ({ page }) => {
    const prefix = "/hosted/under/a/path/";
    const requested: string[] = [];
    // Serve the build from a nested path, as a host that publishes only the embed directory would.
    await page.route(`${EMBED}${prefix}**`, async (route) => {
      const file = new URL(route.request().url()).pathname.slice(prefix.length);
      requested.push(`/${file}`);
      await route.fulfill({ response: await route.fetch({ url: `${EMBED}/${file}` }) });
    });
    await page.route(`${EMBED}/lightwell-mark.svg`, (route) => route.fulfill({ status: 404, body: "outside the build" }));
    await page.goto(`${EMBED}${prefix}`);
    await page.evaluate((map) => window.postMessage({ type: "lightwell:map", ...map }, "*"), scorecard);
    await expect(page.getByLabel("Project summary")).toContainText("Scorecard");
    const logo = page.getByRole("img", { name: "Lightwell" });
    await expect(logo).toBeVisible();
    expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    expect(requested).toContain("/lightwell-mark.svg");
  });
});

// The console gate treats any console error as a failure, so the blocked request is checked without it.
base("the page's policy refuses a request even if some code asked for one", async ({ page }) => {
  await page.goto(`${EMBED}/`);
  const fetchResult = await page.evaluate(() => fetch("/favicon.svg").then(() => "sent", () => "blocked"));
  expect(fetchResult).toBe("blocked");
});
