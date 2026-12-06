// The site asks crawlers and AI scrapers to stay out through response headers
// (_headers) and meta tags (_includes/head.html), on top of robots.txt and llms.txt.
// Unit-level checks are in tests/unit/security-headers.test.js.
import { test, expect } from "@playwright/test";

const PAGES = ["/", "/posts/", "/posts/hello-world/", "/notes/", "/interviews/", "/guestbook/", "/colophon/"];

test.describe("AI opt-out headers", () => {
  for (const path of [...PAGES, "/feed.xml", "/assets/css/main.css", "/llms.txt", "/robots.txt"]) {
    test(`${path} is served with the opt-out headers`, async ({ request }) => {
      const headers = (await request.get(path)).headers();
      expect(headers["x-robots-tag"], path).toMatch(/\bnoai\b/);
      expect(headers["x-robots-tag"], path).toMatch(/\bnoimageai\b/);
      expect(headers["tdm-reservation"], path).toBe("1");
    });
  }
});

test.describe("AI opt-out meta tags", () => {
  for (const path of PAGES) {
    test(`${path} has the opt-out meta tags`, async ({ page }) => {
      await page.goto(path);
      // Strict locators, so a duplicate tag fails too.
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noai, noimageai");
      await expect(page.locator('meta[name="tdm-reservation"]')).toHaveAttribute("content", "1");
    });
  }
});

test.describe("hidden AI opt-out notice", () => {
  for (const path of PAGES) {
    test(`${path} has the notice in the HTML but not on screen`, async ({ page }) => {
      await page.goto(path);
      const notice = page.locator("[data-ai-notice]");
      await expect(notice).toHaveCount(1);
      await expect(notice).toHaveAttribute("hidden", "");
      await expect(notice).toBeHidden();
      await expect(notice).toContainText("does not grant permission");
      // Not in the rendered footer text, which is also what a screen reader gets.
      expect(await page.locator(".site-footer").innerText()).not.toContain("does not grant permission");
    });
  }

  test("the notice says the same as llms.txt", async ({ page, request }) => {
    const llms = await (await request.get("/llms.txt")).text();
    const expected = llms.replace(/^#.*$/m, "").replace(/\s+/g, " ").trim();
    await page.goto("/");
    const text = (await page.locator("[data-ai-notice]").textContent()).replace(/\s+/g, " ").trim();
    expect(text).toBe(expected);
  });
});
