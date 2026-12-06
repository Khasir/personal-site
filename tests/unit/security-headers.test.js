// Guards parts of the security setup that can drift silently.
// - The CSP in _headers allows inline scripts only by hash, so editing a
//   script without updating its hash blocks it in every browser.
// - _config.yml has to ship _headers and keep repo internals out of _site.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Normalise CRLF to LF, which browsers do before hashing an inline script.
function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8").replace(/\r\n/g, "\n");
}

function walk(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = `${dir}/${entry.name}`;
    return entry.isDirectory() ? walk(relative) : [relative];
  });
}

// Every inline script in the templates with its CSP hash, skipping JSON data blocks.
function inlineScripts() {
  const found = [];
  for (const file of [...walk("_layouts"), ...walk("_includes")]) {
    for (const match of read(file).matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
      const attrs = match[1] || "";
      if (/\ssrc=/.test(attrs) || /type="application\/(ld\+)?json"/.test(attrs)) continue;
      const hash = "sha256-" + createHash("sha256").update(match[2], "utf8").digest("base64");
      found.push({ file, hash, body: match[2] });
    }
  }
  return found;
}

// The headers under /* in _headers, by lowercase name.
function globalHeaders() {
  const headers = {};
  let inGlobalBlock = false;
  for (const line of read("_headers").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      inGlobalBlock = line.trim() === "/*";
      continue;
    }
    if (!inGlobalBlock) continue;
    const colon = line.indexOf(":");
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return headers;
}

function cspDirectives() {
  const directives = {};
  for (const part of globalHeaders()["content-security-policy"].split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) directives[name] = values;
  }
  return directives;
}

describe("_headers", () => {
  test("sets the security headers for every path", () => {
    const headers = globalHeaders();
    assert.ok(headers["content-security-policy"]);
    assert.equal(headers["x-frame-options"], "DENY");
    assert.match(headers["strict-transport-security"], /^max-age=\d{7,}/);
    assert.ok(headers["permissions-policy"]);
  });

  test("asks AI crawlers to stay out, for every path", () => {
    const headers = globalHeaders();
    assert.match(headers["x-robots-tag"], /\bnoai\b/);
    assert.match(headers["x-robots-tag"], /\bnoimageai\b/);
    assert.equal(headers["tdm-reservation"], "1");
  });

  test("the CSP locks down scripts, framing, plugins, base and form targets", () => {
    const csp = cspDirectives();
    assert.deepEqual(csp["default-src"], ["'self'"]);
    assert.deepEqual(csp["object-src"], ["'none'"]);
    assert.deepEqual(csp["base-uri"], ["'self'"]);
    assert.deepEqual(csp["form-action"], ["'self'"]);
    assert.deepEqual(csp["frame-ancestors"], ["'none'"]);
    assert.deepEqual(csp["connect-src"], ["'self'"]);

    const scriptSrc = csp["script-src"];
    assert.ok(scriptSrc.includes("'self'"));
    for (const banned of ["'unsafe-inline'", "'unsafe-eval'", "*", "https:", "http:", "data:"]) {
      assert.ok(!scriptSrc.includes(banned), `script-src must not allow ${banned}`);
    }
  });

  test("every inline script in the templates has its hash in script-src", () => {
    const scripts = inlineScripts();
    assert.ok(scripts.length > 0, "expected to find the inline scripts");
    const scriptSrc = cspDirectives()["script-src"];
    for (const { file, hash } of scripts) {
      assert.ok(
        scriptSrc.includes(`'${hash}'`),
        `The inline script in ${file} changed (or is new). Add '${hash}' to script-src in _headers.`
      );
    }
  });

  test("script-src lists no hash that no longer matches an inline script", () => {
    const current = new Set(inlineScripts().map((s) => `'${s.hash}'`));
    const listed = cspDirectives()["script-src"].filter((v) => v.startsWith("'sha256-"));
    for (const hash of listed) {
      assert.ok(current.has(hash), `${hash} in _headers matches no inline script; remove it.`);
    }
  });

  test("inline scripts contain no Liquid, which would make their hash vary per page", () => {
    for (const { file, body } of inlineScripts()) {
      assert.ok(!/\{\{|\{%/.test(body), `${file}: inline script contains Liquid`);
    }
  });
});

describe("_config.yml", () => {
  const config = load(read("_config.yml"));

  test("ships _headers despite the leading underscore", () => {
    assert.ok(config.include.includes("_headers"));
  });

  test("keeps repo internals out of the published site", () => {
    for (const entry of ["CLAUDE.md", "README.md", "docs", "scripts", "tests", "workers", "functions", "migrations", "playwright.config.js", "wrangler.toml", "package.json"]) {
      assert.ok(config.exclude.includes(entry), `${entry} should be in exclude`);
    }
  });

  test("every top-level file or directory is either site source or excluded", () => {
    // Anything at the repo root is published unless Jekyll skips it ("_" or ".")
    // or it's in `exclude`. New entries go in `exclude` or the published list below.
    const published = new Set([
      "assets", "content", "colophon.md", "feed.xml", "guestbook.md", "index.md",
      "interviews-feed.xml", "interviews.md", "llms.txt", "notes.md", "posts.md", "robots.txt",
    ]);
    const excluded = new Set(config.exclude);
    const ignoredLocally = new Set(["node_modules", "vendor", "test-results", "playwright-report"]);
    for (const name of fs.readdirSync(ROOT)) {
      if (name.startsWith("_") || name.startsWith(".")) continue;
      if (published.has(name) || excluded.has(name) || ignoredLocally.has(name)) continue;
      assert.fail(`${name} would be copied into _site: add it to exclude in _config.yml (or to this test's published list).`);
    }
  });
});

describe("head.html", () => {
  const head = read("_includes/head.html");

  test("has the AI opt-out meta tags", () => {
    assert.match(head, /<meta name="robots" content="noai, noimageai">/);
    assert.match(head, /<meta name="tdm-reservation" content="1">/);
  });
});
