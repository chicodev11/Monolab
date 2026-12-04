import { expect, test, type Page } from "@playwright/test";
import { ACCOUNT } from "./app";

// Screenshot comparison of the main screens (K3): a layout or style change that breaks a screen fails here.
// Make the reference pictures once with: npx playwright test screens --update-snapshots
// Live numbers (CPU, memory, times, the console) are masked so only the layout is compared.

test.describe.configure({ mode: "serial" });

let page: Page;
const shot = { maxDiffPixelRatio: 0.02, animations: "disabled" as const };

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    localStorage.setItem("monolab-language", "en");
    localStorage.setItem("monolab.firstRunDone", "1");
  });
  await page.goto("/");
  const inputs = page.locator("input");
  await inputs.nth(0).fill(ACCOUNT.name);
  await inputs.nth(1).fill(ACCOUNT.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".server-card:not(.drag-ghost)").first()).toBeVisible();
});

test.afterAll(async () => {
  await page.close();
});

const masks = () => [page.locator(".list-summary, .list-summary-line, .sc-meta, .summary-bar, time, .log-lines, .console-output")];

test("server list", async () => {
  await expect(page).toHaveScreenshot("server-list.png", { ...shot, mask: masks() });
});

test("server overview", async () => {
  await page.locator(".server-card:not(.drag-ghost)").first().click();
  await expect(page.locator(".wb-rail")).toBeVisible();
  await expect(page).toHaveScreenshot("server-overview.png", { ...shot, mask: masks() });
});

for (const [tool, name] of [
  ["players", "players"],
  ["backups", "backups"],
  ["properties", "server-settings"],
] as const) {
  test(`server ${name}`, async () => {
    await page.locator(`.wb-rail button[data-tool="${tool}"]`).click();
    // The server header hides the page h1, so wait for the tab to be picked and its body to show.
    await expect(page.locator(`.wb-rail button[data-tool="${tool}"]`)).toHaveAttribute("aria-current", /.+/).catch(() => {});
    await expect(page.locator(".workspace .page-body").first()).toBeVisible();
    await page.waitForTimeout(800);
    await expect(page).toHaveScreenshot(`${name}.png`, { ...shot, mask: masks() });
  });
}
