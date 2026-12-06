import { test, expect } from "@playwright/test";
import { PAGER_BOTH, PAGER_NEXT_ONLY, PAGER_TARGET } from "./fixtures/pager-fixture-constants.js";

const pager = (page) => page.locator(".entry-content .page-pager");

test.describe("previous_page / next_page arrows", () => {
  test("both arrows link to the given pages, previous left of the centre and next right of it", async ({ page }) => {
    await page.goto(PAGER_BOTH.url);
    const previous = pager(page).locator("a.page-pager-previous");
    const next = pager(page).locator("a.page-pager-next");
    await expect(previous).toHaveAttribute("href", PAGER_TARGET.url);
    await expect(next).toHaveAttribute("href", PAGER_TARGET.url);
    await expect(previous).toHaveAttribute("aria-label", "previous page");
    await expect(next).toHaveAttribute("aria-label", "next page");

    const [p, n] = await Promise.all([previous.boundingBox(), next.boundingBox()]);
    expect(p.x).toBeLessThan(n.x);
    const content = await page.locator(".entry-content").boundingBox();
    const centre = content.x + content.width / 2;
    expect(p.x + p.width).toBeLessThan(centre);
    expect(n.x).toBeGreaterThan(centre);
    // Close together, either side of the centre line
    expect(centre - (p.x + p.width)).toBeCloseTo(n.x - centre, 0);
    // 10rem apart on desktop
    expect(n.x - (p.x + p.width)).toBeCloseTo(160, 0);
  });

  test("the images load", async ({ page }) => {
    await page.goto(PAGER_BOTH.url);
    for (const img of await pager(page).locator("img").all()) {
      await expect(img).toBeVisible();
      expect(await img.evaluate((el) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
    }
  });

  test("the arrows sit after the body and just before the footnotes", async ({ page }) => {
    await page.goto(PAGER_BOTH.url);
    const order = await page.evaluate(() => {
      const content = document.querySelector(".entry-content");
      const kids = [...content.children].map((el) => el.className || el.tagName.toLowerCase());
      return kids;
    });
    expect(order.indexOf("page-pager")).toBeGreaterThan(order.lastIndexOf("p") - 1);
    expect(order.indexOf("page-pager")).toBe(order.indexOf("footnotes") - 1);
    await expect(page.locator(".footnotes")).toHaveCount(1);
  });

  test("a lone next arrow stays right of the centre, and without footnotes it ends the content", async ({ page }) => {
    await page.goto(PAGER_NEXT_ONLY.url);
    await expect(pager(page).locator("a")).toHaveCount(1);
    await expect(pager(page).locator("a.page-pager-previous")).toHaveCount(0);

    const next = await pager(page).locator("a.page-pager-next").boundingBox();
    const content = await page.locator(".entry-content").boundingBox();
    expect(next.x).toBeGreaterThan(content.x + content.width / 2);

    const last = await page.evaluate(() => document.querySelector(".entry-content").lastElementChild.className);
    expect(last).toBe("page-pager");
  });

  test("a page without either field has no arrows", async ({ page }) => {
    await page.goto(PAGER_TARGET.url);
    await expect(page.locator(".page-pager")).toHaveCount(0);
  });

  test("hovering an arrow previews the page it links to", async ({ page }) => {
    await page.goto(PAGER_BOTH.url);
    await pager(page).locator("a.page-pager-next").dispatchEvent("mouseenter");
    const tooltip = page.locator(".page-preview-tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip.locator(".page-preview-title")).toContainText(PAGER_TARGET.title);
    await expect(tooltip.locator(".page-preview-subtitle")).toHaveText(PAGER_TARGET.subtitle);
    await pager(page).locator("a.page-pager-next").dispatchEvent("mouseleave");
    await expect(tooltip).toBeHidden();
  });

  test("focusing an arrow with the keyboard previews it too", async ({ page }) => {
    await page.goto(PAGER_BOTH.url);
    await pager(page).locator("a.page-pager-previous").focus();
    await expect(page.locator(".page-preview-tooltip")).toBeVisible();
  });

  test("the arrows are 4rem apart on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(PAGER_BOTH.url);
    const [p, n] = await Promise.all([
      pager(page).locator("a.page-pager-previous").boundingBox(),
      pager(page).locator("a.page-pager-next").boundingBox(),
    ]);
    expect(n.x - (p.x + p.width)).toBeCloseTo(64, 0);
  });

  test("no horizontal overflow at 375px", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(PAGER_BOTH.url);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  });
});
