// Shared helpers for the comments/guestbook Pages Functions.
// Files/dirs prefixed with "_" under /functions are not routable by
// Cloudflare Pages -- this is intentionally just a library module.

const MAX_NAME_LEN = 80;
const MAX_BODY_LEN = 1000;
const MAX_QUOTE_LEN = 500;
const MAX_EMAIL_LEN = 254;
const MAX_SLUG_LEN = 200;
// A thread key is either a post/note/interview slug ("my-post") 
// or a page URL ("/", "/posts/"): a-z, 0-9, -, _, /
const SLUG_PATTERN = /^[\p{L}\p{N}_\/-]+$/u;
const RATE_LIMIT_WINDOW_SECONDS = 60;
const RATE_LIMIT_MAX_PER_WINDOW = 5;
const DAILY_RATE_LIMIT_WINDOW_SECONDS = 24 * 60 * 60;
const DAILY_RATE_LIMIT_MAX_PER_WINDOW = 25;

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

export function errorJson(message, status = 400) {
  return json({ error: message }, status);
}

export async function hashIp(ip, salt) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(salt + ip));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Trims to a max length and collapses to null if empty.
function cleanString(value, maxLen) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, maxLen);
  return trimmed.length ? trimmed : null;
}

// Collapse multiple newlines into one
function cleanBody(value, maxLen) {
  if (typeof value !== "string") return null;
  return cleanString(value.replace(/\s*[\r\n]\s*/g, "\n"), maxLen);
}

// Length-caps without trimming. Unlike name/body/quote, prefix/suffix are
// exact surrounding-text context captured for re-anchoring a comment on
// the page -- trimming them corrupts that whenever the boundary sits next
// to whitespace (i.e. almost always, since words are separated by spaces),
// making prefix+quote+suffix no longer match the real text and silently
// falling back to a same-word match anywhere else in the post.
function cleanContext(value, maxLen) {
  if (typeof value !== "string") return "";
  return value.slice(0, maxLen);
}

/**
 * Parses and validates a comment/guestbook submission payload.
 * Returns { ok: true, value } or { ok: false, error }.
 */
export function parseSubmission(body, { requireQuote, requireBody = true }) {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "Invalid request body." };
  }

  // Honeypot: real visitors never fill this in.
  if (typeof body.website === "string" && body.website.trim().length > 0) {
    return { ok: false, error: "Rejected." };
  }

  const name = cleanString(body.name, MAX_NAME_LEN);
  const text = cleanBody(body.body, MAX_BODY_LEN);
  if (!name || (requireBody && !text)) {
    return { ok: false, error: requireBody ? "Name and comment are required." : "Name is required." };
  }

  const quote = cleanString(body.quote, MAX_QUOTE_LEN);
  if (requireQuote && !quote) {
    return { ok: false, error: "Missing highlighted text to attach the comment to." };
  }

  const email = cleanString(body.email, MAX_EMAIL_LEN);
  const prefix = cleanContext(body.prefix, 64);
  const suffix = cleanContext(body.suffix, 64);

  return {
    ok: true,
    value: { name, body: text, email, quote: quote || null, prefix, suffix }
  };
}

/**
 * Rejects if the given ip_hash has posted more than the allowed number of
 * times in either the short burst window or the rolling daily window.
 * Best-effort only -- this is a simple deterrent, not a substitute for
 * proper abuse protection (e.g. Cloudflare rate limiting rules or
 * Turnstile) if spam becomes a problem.
 */
export async function isRateLimited(db, ipHash) {
  if (!ipHash) return false;

  const shortSince = new Date(Date.now() - RATE_LIMIT_WINDOW_SECONDS * 1000).toISOString();
  const dailySince = new Date(Date.now() - DAILY_RATE_LIMIT_WINDOW_SECONDS * 1000).toISOString();

  const [shortRow, dailyRow] = await Promise.all([
    db
      .prepare("SELECT COUNT(*) AS n FROM comments WHERE ip_hash = ? AND created_at > ?")
      .bind(ipHash, shortSince)
      .first(),
    db
      .prepare("SELECT COUNT(*) AS n FROM comments WHERE ip_hash = ? AND created_at > ?")
      .bind(ipHash, dailySince)
      .first()
  ]);

  return (
    (shortRow?.n ?? 0) >= RATE_LIMIT_MAX_PER_WINDOW ||
    (dailyRow?.n ?? 0) >= DAILY_RATE_LIMIT_MAX_PER_WINDOW
  );
}

export function getClientIp(request) {
  return request.headers.get("CF-Connecting-IP") || "0.0.0.0";
}

/** Returns the trimmed slug, or null if invalid. Note that long slugs are rejected, not cut. */
export function parsePostSlug(value) {
  if (typeof value !== "string") return null;
  const slug = value.trim();
  if (!slug || slug.length > MAX_SLUG_LEN || !SLUG_PATTERN.test(slug)) return null;
  return slug;
}

/** Returns an error Response for writes possibly sent by a third-party page, or null if fine. */
export function checkWriteRequest(request) {
  // Cross-site forms and simple fetches can't send JSON.
  const contentType = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return errorJson("Content-Type must be application/json.", 415);
  }

  // Note that a missing Origin is allowed (curl, tests).
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(request.url).origin) {
    return errorJson("Cross-origin requests are not allowed.", 403);
  }

  return null;
}

/**
 * Get the address a rate limit counts against. IPv6 is cut to its /64, since a
 * client usually holds the whole range. An IPv4-mapped IPv6 address counts as
 * its IPv4 address, and anything unparseable is returned unchanged.
 */
export function rateLimitBucket(ip) {
  if (typeof ip !== "string" || !ip.includes(":")) return ip;

  let addr = ip.trim().toLowerCase();
  const zone = addr.indexOf("%");
  if (zone !== -1) addr = addr.slice(0, zone);

  // Turn a dotted IPv4 tail (::ffff:203.0.113.5) into its last two groups.
  let ipv4Tail = null;
  const lastColon = addr.lastIndexOf(":");
  if (addr.slice(lastColon + 1).includes(".")) {
    ipv4Tail = addr.slice(lastColon + 1);
    const octets = ipv4Tail.split(".").map(Number);
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return ip;
    addr =
      addr.slice(0, lastColon + 1) +
      ((octets[0] << 8) | octets[1]).toString(16) +
      ":" +
      ((octets[2] << 8) | octets[3]).toString(16);
  }

  const halves = addr.split("::");
  if (halves.length > 2) return ip;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return ip;

  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip;
  const normalised = groups.map((g) => parseInt(g, 16).toString(16));

  const isIpv4Mapped = normalised.slice(0, 5).every((g) => g === "0") && normalised[5] === "ffff";
  if (isIpv4Mapped) {
    const hi = parseInt(normalised[6], 16);
    const lo = parseInt(normalised[7], 16);
    return [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
  }

  return normalised.slice(0, 4).join(":") + "::/64";
}
