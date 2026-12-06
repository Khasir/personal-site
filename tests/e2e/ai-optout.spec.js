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
