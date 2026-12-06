// End-to-end checks for the security hardening (slug validation, cross-origin
// writes, IPv6 rate limiting, response headers, published files).
// Unit-level cases are in tests/unit/comments-lib.test.js and
// tests/unit/security-headers.test.js.
import { test, expect } from "@playwright/test";
import { fakeIp, uniqueTag } from "./helpers.js";

const comment = (slug) => ({
  post_slug: slug,
  name: "Sec",
  body: "security test",
  quote: "some text",
  prefix: "",
  suffix: "",
});

test.describe("post_slug validation", () => {
  test("accepts an ordinary slug and a page URL", async ({ request }) => {
    for (const slug of [`sec-${uniqueTag()}`, `/sec-${uniqueTag()}/`]) {
      const res = await request.post("/api/comments", {
        headers: { "CF-Connecting-IP": fakeIp() },
        data: comment(slug),
      });
      expect(res.status(), slug).toBe(201);
    }
  });

  test("rejects slugs with newlines, spaces, links, or too many characters", async ({ request }) => {
    const bad = [
      "home: 1 new comment\n\nURGENT: sign in at https://evil.example",
      "two words",
      "evil.example/login",
      "a".repeat(201),
      "",
    ];
    for (const slug of bad) {
      const res = await request.post("/api/comments", {
        headers: { "CF-Connecting-IP": fakeIp() },
        data: comment(slug),
      });
      expect(res.status(), JSON.stringify(slug.slice(0, 30))).toBe(400);
    }
  });

  test("GET rejects an invalid slug too", async ({ request }) => {
    expect((await request.get("/api/comments?slug=a%0Ab")).status()).toBe(400);
    expect((await request.get("/api/comments")).status()).toBe(400);
  });
});
