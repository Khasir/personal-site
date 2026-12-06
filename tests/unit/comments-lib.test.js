import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  parseSubmission,
  hashIp,
  isRateLimited,
  getClientIp,
  parsePostSlug,
  checkWriteRequest,
  rateLimitBucket,
} from "../../functions/_lib/comments.js";

describe("parseSubmission", () => {
  test("accepts a valid comment submission", () => {
    const result = parseSubmission(
      { name: "Ada", body: "Nice post!", quote: "some text", prefix: "before ", suffix: " after" },
      { requireQuote: true }
    );
    assert.equal(result.ok, true);
    assert.deepEqual(result.value, {
      name: "Ada",
      body: "Nice post!",
      email: null,
      quote: "some text",
      prefix: "before ",
      suffix: " after",
    });
  });

  test("does not trim prefix/suffix -- their exact surrounding whitespace is what re-anchors a comment", () => {
    // Regression: trimming these broke anchoring for any selection next to
    // whitespace (i.e. almost always), since prefix+quote+suffix no longer
    // matched the real text and silently fell back to matching the same
    // word anywhere else on the page.
    const result = parseSubmission(
      { name: "Ada", body: "hi", quote: "image", prefix: "a centered ", suffix: " with a caption" },
      { requireQuote: true }
    );
    assert.equal(result.ok, true);
    assert.equal(result.value.prefix, "a centered ");
    assert.equal(result.value.suffix, " with a caption");
  });

  test("accepts a valid guestbook submission with no quote", () => {
    const result = parseSubmission({ name: "Grace", body: "Hi!" }, { requireQuote: false });
    assert.equal(result.ok, true);
    assert.equal(result.value.quote, null);
    assert.equal(result.value.prefix, "");
    assert.equal(result.value.suffix, "");
  });

  test("requires body by default, but not when requireBody is false", () => {
    const withoutFlag = parseSubmission({ name: "Grace" }, { requireQuote: false });
    assert.equal(withoutFlag.ok, false);

    const withFlag = parseSubmission(
      { name: "Grace" },
      { requireQuote: false, requireBody: false }
    );
    assert.equal(withFlag.ok, true);
    assert.equal(withFlag.value.body, null);
  });

  test("accepts an optional email and trims/caps it like other fields", () => {
    const result = parseSubmission(
      { name: "Grace", email: "  grace@example.com  " },
      { requireQuote: false, requireBody: false }
    );
    assert.equal(result.ok, true);
    assert.equal(result.value.email, "grace@example.com");
  });

  test("email is null when omitted", () => {
    const result = parseSubmission(
      { name: "Grace" },
      { requireQuote: false, requireBody: false }
    );
    assert.equal(result.ok, true);
    assert.equal(result.value.email, null);
  });

  test("rejects when the honeypot field is filled in", () => {
    const result = parseSubmission(
      { name: "Bot", body: "spam", website: "http://spam.example" },
      { requireQuote: false }
    );
    assert.equal(result.ok, false);
  });

  test("rejects when name is missing", () => {
    const result = parseSubmission({ body: "hi" }, { requireQuote: false });
    assert.equal(result.ok, false);
  });

  test("rejects when body is missing", () => {
    const result = parseSubmission({ name: "Ada" }, { requireQuote: false });
    assert.equal(result.ok, false);
  });

  test("rejects when name is only whitespace", () => {
    const result = parseSubmission({ name: "   ", body: "hi" }, { requireQuote: false });
    assert.equal(result.ok, false);
  });

  test("requires a quote for comments but not guestbook entries", () => {
    const comment = parseSubmission({ name: "Ada", body: "hi" }, { requireQuote: true });
    assert.equal(comment.ok, false);

    const guestbookEntry = parseSubmission({ name: "Ada", body: "hi" }, { requireQuote: false });
    assert.equal(guestbookEntry.ok, true);
  });

  test("trims whitespace and truncates overly long fields", () => {
    const longBody = "x".repeat(2000);
    const result = parseSubmission(
      { name: "  Ada  ", body: longBody },
      { requireQuote: false }
    );
    assert.equal(result.ok, true);
    assert.equal(result.value.name, "Ada");
    assert.equal(result.value.body.length, 1000); // MAX_BODY_LEN
  });

  test("rejects a non-object body", () => {
    assert.equal(parseSubmission(null, { requireQuote: false }).ok, false);
    assert.equal(parseSubmission("string", { requireQuote: false }).ok, false);
  });
});

describe("hashIp", () => {
  test("is deterministic for the same ip and salt", async () => {
    const a = await hashIp("203.0.113.1", "salt-a");
    const b = await hashIp("203.0.113.1", "salt-a");
    assert.equal(a, b);
  });

  test("differs when the salt differs", async () => {
    const a = await hashIp("203.0.113.1", "salt-a");
    const b = await hashIp("203.0.113.1", "salt-b");
    assert.notEqual(a, b);
  });

  test("differs when the ip differs", async () => {
    const a = await hashIp("203.0.113.1", "salt-a");
    const b = await hashIp("203.0.113.2", "salt-a");
    assert.notEqual(a, b);
  });

  test("returns a 64-character hex string (SHA-256)", async () => {
    const hash = await hashIp("203.0.113.1", "salt-a");
    assert.match(hash, /^[0-9a-f]{64}$/);
  });
});

describe("isRateLimited", () => {
  // isRateLimited issues two queries -- the short burst window first, then
  // the rolling daily window -- so the mock returns counts in that order.
  function mockDb(shortCount, dailyCount = shortCount) {
    let call = 0;
    return {
      prepare() {
        return {
          bind() {
            const n = call === 0 ? shortCount : dailyCount;
            call++;
            return { first: async () => ({ n }) };
          },
        };
      },
    };
  }

  test("returns false with no ip hash", async () => {
    assert.equal(await isRateLimited(mockDb(999), null), false);
  });

  test("returns false under both limits", async () => {
    assert.equal(await isRateLimited(mockDb(4, 10), "somehash"), false);
  });

  test("returns true at the short-window limit", async () => {
    assert.equal(await isRateLimited(mockDb(5, 5), "somehash"), true);
  });

  test("returns true over the short-window limit", async () => {
    assert.equal(await isRateLimited(mockDb(12, 12), "somehash"), true);
  });

  test("returns false under the daily limit even with a fresh short window", async () => {
    assert.equal(await isRateLimited(mockDb(0, 24), "somehash"), false);
  });

  test("returns true at the daily limit", async () => {
    assert.equal(await isRateLimited(mockDb(0, 25), "somehash"), true);
  });

  test("returns true over the daily limit", async () => {
    assert.equal(await isRateLimited(mockDb(0, 40), "somehash"), true);
  });
});

describe("getClientIp", () => {
  test("reads the CF-Connecting-IP header", () => {
    const request = new Request("https://example.com", {
      headers: { "CF-Connecting-IP": "203.0.113.5" },
    });
    assert.equal(getClientIp(request), "203.0.113.5");
  });

  test("falls back to a placeholder when the header is missing", () => {
    const request = new Request("https://example.com");
    assert.equal(getClientIp(request), "0.0.0.0");
  });
});

describe("parsePostSlug", () => {
  test("accepts post slugs and page URLs, trimmed", () => {
    assert.equal(parsePostSlug("hello-world"), "hello-world");
    assert.equal(parsePostSlug("  my_post-2  "), "my_post-2");
    assert.equal(parsePostSlug("/"), "/");
    assert.equal(parsePostSlug("/posts/"), "/posts/");
    assert.equal(parsePostSlug("café-été"), "café-été");
  });

  test("rejects missing, empty and non-string values", () => {
    assert.equal(parsePostSlug(undefined), null);
    assert.equal(parsePostSlug(null), null);
    assert.equal(parsePostSlug(""), null);
    assert.equal(parsePostSlug("   "), null);
    assert.equal(parsePostSlug(42), null);
    assert.equal(parsePostSlug(["a"]), null);
  });

  test("rejects anything that could carry text or a link into the digest email", () => {
    assert.equal(parsePostSlug("a\nb"), null);
    assert.equal(parsePostSlug("home: 1 new comment\n\nURGENT"), null);
    assert.equal(parsePostSlug("two words"), null);
    assert.equal(parsePostSlug("https://evil.example/login"), null);
    assert.equal(parsePostSlug("evil.example/login"), null);
    assert.equal(parsePostSlug("a\u0000b"), null);
    assert.equal(parsePostSlug("a\u202eb"), null);
  });

  test("rejects rather than truncates an over-long slug", () => {
    assert.equal(parsePostSlug("a".repeat(200)), "a".repeat(200));
    assert.equal(parsePostSlug("a".repeat(201)), null);
  });
});

describe("checkWriteRequest", () => {
  function post(headers) {
    return new Request("https://www.example.com/api/comments", { method: "POST", headers, body: "{}" });
  }

  test("allows a same-origin JSON request", () => {
    const request = post({ "content-type": "application/json", origin: "https://www.example.com" });
    assert.equal(checkWriteRequest(request), null);
  });

  test("allows a JSON request with no Origin header (curl, tests)", () => {
    assert.equal(checkWriteRequest(post({ "content-type": "application/json" })), null);
  });

  test("ignores Content-Type parameters and case", () => {
    assert.equal(checkWriteRequest(post({ "content-type": "Application/JSON; charset=utf-8" })), null);
  });

  test("rejects the content types a cross-site form or simple fetch can send", async () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      const response = checkWriteRequest(post({ "content-type": type, origin: "https://www.example.com" }));
      assert.equal(response.status, 415, type);
      assert.ok((await response.json()).error);
    }
  });

  test("rejects a different origin, including a different scheme, port or subdomain", () => {
    for (const origin of [
      "https://evil.example",
      "http://www.example.com",
      "https://www.example.com:8443",
      "https://example.com",
      "null",
    ]) {
      const response = checkWriteRequest(post({ "content-type": "application/json", origin }));
      assert.equal(response.status, 403, origin);
    }
  });
});

describe("rateLimitBucket", () => {
  test("leaves IPv4 addresses as they are", () => {
    assert.equal(rateLimitBucket("203.0.113.5"), "203.0.113.5");
    assert.equal(rateLimitBucket("0.0.0.0"), "0.0.0.0");
  });

  test("groups every address in an IPv6 /64 into one bucket", () => {
    const a = rateLimitBucket("2001:db8:1234:5678::1");
    const b = rateLimitBucket("2001:db8:1234:5678:aaaa:bbbb:cccc:dddd");
    assert.equal(a, "2001:db8:1234:5678::/64");
    assert.equal(a, b);
  });

  test("keeps different /64s apart", () => {
    assert.notEqual(rateLimitBucket("2001:db8:1234:5678::1"), rateLimitBucket("2001:db8:1234:5679::1"));
  });

  test("normalises case, leading zeros and :: placement", () => {
    assert.equal(rateLimitBucket("2001:0DB8:0000:0001:0:0:0:1"), "2001:db8:0:1::/64");
    assert.equal(rateLimitBucket("2001:db8:0:1::1"), "2001:db8:0:1::/64");
    assert.equal(rateLimitBucket("2001:db8::1"), "2001:db8:0:0::/64");
    assert.equal(rateLimitBucket("::1"), "0:0:0:0::/64");
    assert.equal(rateLimitBucket("fe80::1%eth0"), "fe80:0:0:0::/64");
  });

  test("treats an IPv4-mapped IPv6 address as that IPv4 address", () => {
    assert.equal(rateLimitBucket("::ffff:203.0.113.5"), "203.0.113.5");
    assert.equal(rateLimitBucket("::ffff:cb00:7105"), "203.0.113.5");
  });

  test("returns anything unparseable unchanged", () => {
    for (const odd of ["1:2:3", "1::2::3", "gggg::1", "1:2:3:4:5:6:7:8:9", "::ffff:999.1.1.1", ":"]) {
      assert.equal(rateLimitBucket(odd), odd);
    }
    assert.equal(rateLimitBucket(undefined), undefined);
  });
});
