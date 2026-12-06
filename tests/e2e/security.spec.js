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

test.describe("response headers", () => {
  test("pages carry the CSP and the other security headers", async ({ request }) => {
    for (const path of ["/", "/posts/hello-world/", "/guestbook/"]) {
      const headers = (await request.get(path)).headers();
      const csp = headers["content-security-policy"];
      expect(csp, path).toBeTruthy();
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toMatch(/script-src 'self'( 'sha256-[A-Za-z0-9+/=]+')+;/);
      expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
      expect(headers["x-frame-options"]).toBe("DENY");
      expect(headers["strict-transport-security"]).toMatch(/max-age=\d+/);
      expect(headers["permissions-policy"]).toBeTruthy();
    }
  });

  // Catches stale hashes. A blocked script or style logs a console error
  // and fires securitypolicyviolation.
  for (const path of ["/", "/posts/", "/posts/hello-world/", "/guestbook/", "/colophon/"]) {
    test(`${path} loads without violating the CSP`, async ({ page }) => {
      const problems = [];
      page.on("console", (msg) => {
        if (/content security policy/i.test(msg.text())) problems.push(msg.text());
      });
      await page.addInitScript(() => {
        window.__cspViolations = [];
        document.addEventListener("securitypolicyviolation", (e) => {
          window.__cspViolations.push(`${e.violatedDirective}: ${e.blockedURI || "inline"}`);
        });
      });

      await page.goto(path);
      await page.waitForLoadState("networkidle");

      expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
      expect(problems).toEqual([]);
    });
  }

  test("the hashed inline scripts still run", async ({ page }) => {
    // head.html applies a saved accessibility option before first paint.
    await page.addInitScript(() => {
      try { localStorage.setItem("a11y-size", "on"); } catch (e) {}
    });
    await page.goto("/posts/hello-world/");
    await expect(page.locator("html")).toHaveAttribute("data-a11y-size", "on");

    // entry.html keeps the authored title and lowercases the tab title.
    const original = await page.locator("html").getAttribute("data-original-title");
    expect(original).toBeTruthy();
    expect(await page.title()).toBe(original.toLowerCase());
  });
});

test.describe("published files", () => {
  // There's no 404 page, so an unknown path returns the homepage.
  // Either is fine as long as the file itself isn't served.
  const internals = [
    ["/CLAUDE.md", "Instructions from User"],
    ["/README.md", "npm run"],
    ["/scripts/encrypt-post.js", "ENCRYPTED_POST_PASSWORD"],
    ["/scripts/lib/encrypted-post-crypto.js", "PBKDF2_ITERATIONS"],
    ["/tests/e2e/helpers.js", "fakeIp"],
    ["/tests/unit/comments-lib.test.js", "parseSubmission"],
    ["/workers/comment-notifier/wrangler.jsonc", "database_id"],
    ["/workers/comment-notifier/src/index.js", "RESEND_API_KEY"],
    ["/functions/api/comments.js", "onRequestPost"],
    ["/playwright.config.js", "defineConfig"],
    ["/wrangler.toml", "database_id"],
    ["/package.json", "devDependencies"],
    ["/_config.yml", "collections_dir"],
  ];

  for (const [path, marker] of internals) {
    test(`${path} is not published`, async ({ request }) => {
      const res = await request.get(path);
      if (res.status() === 404) return;
      expect(res.headers()["content-type"]).toContain("text/html");
      expect(await res.text()).not.toContain(marker);
    });
  }

  test("the site's own files are still published", async ({ request }) => {
    for (const path of ["/assets/js/comments.js", "/assets/css/main.css", "/robots.txt", "/llms.txt", "/feed.xml"]) {
      expect((await request.get(path)).status(), path).toBe(200);
    }
  });
});
