import { test, expect, gotoWeb, gotoIpc } from "./helpers.js";

test.describe("feature groups (web)", () => {
  test("GRP-01: the fixture build shows groups but offers no editing", async ({ page }) => {
    await gotoWeb(page);
    await expect(page.getByRole("tablist", { name: "Feature groups" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New group" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New feature" })).toHaveCount(0);
  });
});

test.describe("feature groups (desktop)", () => {
  test.beforeEach(async ({ page }) => gotoIpc(page));

  test("GRP-02: a workspace with no saved groups offers to create one", async ({ page }) => {
    const footer = page.locator(".feature-footer");
    await expect(footer).toContainText("No feature groups yet");
    await footer.getByRole("button", { name: "Create a group" }).click();
    await expect(page.getByRole("dialog", { name: "New feature group" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("GRP-03: create a group, add a feature, edit it, then delete it and the group", async ({ page }) => {
    const footer = page.locator(".feature-footer");
    await footer.getByRole("button", { name: "New group" }).click();
    await page.getByLabel("Group name").fill("Core engine");
    await page.getByRole("button", { name: "Create group" }).click();
    const tabs = footer.getByRole("tablist", { name: "Feature groups" });
    await expect(tabs.getByRole("tab", { name: /Core engine/ })).toHaveAttribute("aria-selected", "true");

    await footer.getByRole("button", { name: /New feature/ }).click();
    const dialog = page.getByRole("dialog", { name: "New feature" });
    await expect(dialog.getByRole("button", { name: "Create feature" })).toBeDisabled();
    await dialog.getByLabel("Name").fill("Sample page");
    await dialog.getByLabel(/Description/).fill("The sample web page.");
    await dialog.getByPlaceholder("Search blocks by name or path").fill("web-sample");
    await dialog.getByRole("checkbox").first().check();
    await dialog.getByLabel("Status").selectOption("ready");
    await dialog.getByRole("button", { name: "Create feature" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    const card = footer.locator(".feature-card[data-feature-id]");
    await expect(card).toHaveCount(1);
    await expect(card).toContainText("Sample page");
    await expect(card).toContainText("1 blocks");
    await expect(tabs.getByRole("tab", { name: /Core engine/ })).toContainText("1");

    // Selecting a feature opens its details with an edit action.
    await expect(page.locator(".details-panel")).toContainText("The sample web page.");
    await page.getByRole("button", { name: "Edit feature" }).click();
    const edit = page.getByRole("dialog", { name: "Edit feature" });
    await edit.getByLabel("Name").fill("Sample page v2");
    await edit.getByRole("button", { name: "Save feature" }).click();
    await expect(card).toContainText("Sample page v2");

    // Delete the feature from the editor.
    page.once("dialog", (confirm) => confirm.accept());
    await page.getByRole("button", { name: "Edit feature" }).click();
    await page.getByRole("dialog", { name: "Edit feature" }).getByRole("button", { name: "Delete feature" }).click();
    await expect(footer.locator(".feature-card[data-feature-id]")).toHaveCount(0);

    // Rename, then delete the group.
    await footer.getByRole("button", { name: "Rename group" }).click();
    await page.getByLabel("Group name").fill("Engine");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(tabs.getByRole("tab", { name: /Engine/ })).toBeVisible();
    page.once("dialog", (confirm) => confirm.accept());
    await footer.getByRole("button", { name: "Delete group" }).click();
    await expect(tabs.getByRole("tab")).toHaveCount(0);
    await expect(footer).toContainText("No feature groups yet");
  });

  test("GRP-04: a save the desktop app rejects keeps the dialog open and shows why", async ({ page }) => {
    const footer = page.locator(".feature-footer");
    await footer.getByRole("button", { name: "New group" }).click();
    await page.getByLabel("Group name").fill("One");
    await page.getByRole("button", { name: "Create group" }).click();
    await page.evaluate(() => { (window as unknown as Record<string, unknown>).__LW_FAIL_FEATURE_SAVE__ = "Feature groups are not valid: damaged file."; });
    await footer.getByRole("button", { name: /New feature/ }).click();
    const dialog = page.getByRole("dialog", { name: "New feature" });
    await dialog.getByLabel("Name").fill("Broken");
    await dialog.getByPlaceholder("Search blocks by name or path").fill("web-sample");
    await dialog.getByRole("checkbox").first().check();
    await dialog.getByRole("button", { name: "Create feature" }).click();
    await expect(dialog.getByRole("alert")).toContainText("damaged file");
    await expect(dialog).toBeVisible();
  });
});
