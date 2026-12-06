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

test.describe("cross-origin write protection", () => {
  const endpoints = [
    { path: "/api/comments", data: () => comment(`sec-${uniqueTag()}`) },
    { path: "/api/guestbook", data: () => ({ name: `Sec ${uniqueTag()}` }) },
    { path: "/api/reactions", data: () => ({ comment_id: "no-such-comment", emoji: "👍", action: "add" }) },
  ];

  for (const { path, data } of endpoints) {
    test(`${path} rejects a non-JSON content type`, async ({ request }) => {
      // What a cross-site form or a simple fetch can send.
      const res = await request.post(path, {
        headers: { "CF-Connecting-IP": fakeIp(), "Content-Type": "text/plain" },
        data: JSON.stringify(data()),
      });
      expect(res.status()).toBe(415);
    });

    test(`${path} rejects another site's Origin`, async ({ request }) => {
      const res = await request.post(path, {
        headers: { "CF-Connecting-IP": fakeIp(), Origin: "https://evil.example" },
        data: data(),
      });
      expect(res.status()).toBe(403);
    });
  }

  test("accepts this site's own Origin", async ({ request, baseURL }) => {
    const res = await request.post("/api/comments", {
      headers: { "CF-Connecting-IP": fakeIp(), Origin: new URL(baseURL).origin },
      data: comment(`sec-${uniqueTag()}`),
    });
    expect(res.status()).toBe(201);
  });

  test("the guestbook form still posts from the page itself", async ({ page }) => {
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": fakeIp() });
    await page.goto("/guestbook/");
    const name = `Sec ${uniqueTag()}`;
    await page.fill("#gb-name", name);
    const posted = page.waitForResponse(
      (res) => res.url().includes("/api/guestbook") && res.request().method() === "POST"
    );
    await page.click('[data-guestbook-form] button[type="submit"]');
    expect((await posted).status()).toBe(201);
    await expect(page.locator("[data-guestbook-entries]")).toContainText(name);
  });
});

test.describe("IPv6 rate limiting", () => {
  test("addresses in the same /64 share one rate-limit bucket", async ({ request }) => {
    const hex = () => Math.floor(Math.random() * 0xffff).toString(16);
    const prefix = `2001:db8:${hex()}:${hex()}`;
    const slug = `sec-v6-${uniqueTag()}`;
    const postFrom = (ip) => request.post("/api/comments", { headers: { "CF-Connecting-IP": ip }, data: comment(slug) });

    // Five per minute are allowed, each from a different address in the /64.
    for (let i = 1; i <= 5; i++) {
      expect((await postFrom(`${prefix}::${i}`)).status(), `post ${i}`).toBe(201);
    }
    expect((await postFrom(`${prefix}:aaaa:bbbb:cccc:dddd`)).status()).toBe(429);

    // A neighbouring /64 is unaffected.
    expect((await postFrom(`2001:db8:${hex()}:${hex()}::1`)).status()).toBe(201);
  });
});
