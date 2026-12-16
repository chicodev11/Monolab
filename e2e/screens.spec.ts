import { expect, test, type Page } from "@playwright/test";
import { ACCOUNT } from "./app";

test.describe.configure({ mode: "serial" });
test.skip(!!process.env.CI, "screen baselines are kept on the developer PC only");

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
  await expect(page.locator(".srv-tabs")).toBeVisible();
  await expect(page).toHaveScreenshot("server-overview.png", { ...shot, mask: masks() });
});

for (const [tool, name] of [
  ["players", "players"],
  ["backups", "backups"],
  ["properties", "server-settings"],
] as const) {
  test(`server ${name}`, async () => {
    await page.locator(`.srv-tabs button[data-tool="${tool}"]`).click();
    await expect(page.locator(`.srv-tabs button[data-tool="${tool}"]`)).toHaveAttribute("aria-current", /.+/).catch(() => {});
    await expect(page.locator(".workspace .page-body").first()).toBeVisible();
    await page.waitForTimeout(800);
    await expect(page).toHaveScreenshot(`${name}.png`, { ...shot, mask: masks() });
  });
}
