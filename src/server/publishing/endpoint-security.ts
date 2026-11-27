/**
 * OR-R01 — WordPress Endpoint SSRF & Redirect Security Guard
 *
 * Validates CMS destination URLs before storing credentials or making any
 * outbound HTTP request:
 * - Blocks non-HTTP(S) schemes, credentials in URLs, private RFC1918 networks,
 *   link-local / cloud metadata (169.254.169.254), CGNAT, multicast, IPv6 ULA
 *   and link-local ranges, and DNS hostnames resolving to blocked IPs.
 * - Requires HTTPS for all public endpoints.
 * - Permits local WordPress loopback (127.0.0.1 / localhost / ::1) ONLY when
 *   explicit local WordPress test mode is enabled (NEVER in production).
 * - Enforces `redirect: "manual"` and rejects unsafe or cross-origin redirects
 *   so Authorization headers and requests cannot be redirected to internal hosts.
 */

import dns from "node:dns/promises";
import net from "node:net";
import { getServerEnv } from "../env.ts";

export interface EndpointValidationOptions {
  /** Explicit override for unit/integration tests; ignored in production */
  allowLocalWordPress?: boolean;
  /** Optional custom DNS resolver for deterministic unit tests */
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export class UnsafeCmsEndpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeCmsEndpointError";
  }
}

export function isLocalWordPressPermitted(override?: boolean): boolean {
  const env = getServerEnv();
  if (env.NODE_ENV === "production") {
    return false;
  }
  if (override !== undefined) {
    return Boolean(override);
  }
  if (process.env.ALLOW_LOCAL_WORDPRESS_TEST !== undefined) {
    return env.ALLOW_LOCAL_WORDPRESS_TEST;
  }
  return env.NODE_ENV === "test" || process.env.VITEST === "true";
}

function isLoopbackHostOrIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (clean === "localhost" || clean === "::1" || clean === "0:0:0:0:0:0:0:1") {
    return true;
  }
  if (net.isIPv4(clean)) {
    const firstOctet = Number(clean.split(".")[0]);
    return firstOctet === 127;
  }
  if (clean.startsWith("::ffff:")) {
    return isLoopbackHostOrIp(clean.slice(7));
  }
  return false;
}

function isBlockedIpv4(ip: string, allowLoopback: boolean): string | null {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return "Invalid IPv4 address";
  }
  const [a, b] = parts;

  if (a === 0) return "0.0.0.0/8 unspecified network is blocked";
  if (a === 127) {
    return allowLoopback ? null : "Loopback 127.0.0.0/8 is blocked outside explicit local WordPress test mode";
  }
  if (a === 10) return "RFC1918 private network 10.0.0.0/8 is blocked";
  if (a === 172 && b >= 16 && b <= 31) return "RFC1918 private network 172.16.0.0/12 is blocked";
  if (a === 192 && b === 168) return "RFC1918 private network 192.168.0.0/16 is blocked";
  if (a === 169 && b === 254) return "Link-local / cloud metadata range 169.254.0.0/16 is blocked";
  if (a === 100 && b >= 64 && b <= 127) return "CGNAT range 100.64.0.0/10 is blocked";
  if (a === 192 && b === 0 && parts[2] === 0) return "IETF protocol range 192.0.0.0/24 is blocked";
  if (a === 198 && (b === 18 || b === 19)) return "Benchmarking range 198.18.0.0/15 is blocked";
  if (a >= 224) return "Multicast / reserved IPv4 range is blocked";

  return null;
}

function isBlockedIpv6(ip: string, allowLoopback: boolean): string | null {
  const clean = ip.replace(/^\[|\]$/g, "").toLowerCase();
  if (clean === "::" || clean === "0:0:0:0:0:0:0:0") {
    return "IPv6 unspecified address :: is blocked";
  }
  if (clean === "::1" || clean === "0:0:0:0:0:0:0:1") {
    return allowLoopback ? null : "IPv6 loopback ::1 is blocked outside explicit local WordPress test mode";
  }
  if (clean.startsWith("::ffff:")) {
    const mappedV4 = clean.slice(7);
    if (net.isIPv4(mappedV4)) {
      return isBlockedIpv4(mappedV4, allowLoopback);
    }
  }
  // Unique Local Addresses fc00::/7 (fc.. or fd..)
  if (/^f[cd][0-9a-f]{2}:/.test(clean) || clean.startsWith("fc") || clean.startsWith("fd")) {
    return "IPv6 unique local address (fc00::/7) is blocked";
  }
  // Link-local fe80::/10
  if (/^fe[89ab][0-9a-f]:/.test(clean) || clean.startsWith("fe80")) {
    return "IPv6 link-local address (fe80::/10) is blocked";
  }
  // Multicast ff00::/8
  if (clean.startsWith("ff")) {
    return "IPv6 multicast address (ff00::/8) is blocked";
  }
  return null;
}

export function checkIpAddressSafety(ip: string, allowLoopback: boolean): string | null {
  const clean = ip.replace(/^\[|\]$/g, "").trim();
  const ipType = net.isIP(clean);
  if (ipType === 4) return isBlockedIpv4(clean, allowLoopback);
  if (ipType === 6) return isBlockedIpv6(clean, allowLoopback);
  return `Unrecognized IP address '${ip}'`;
}

/**
 * Validates a WordPress endpoint URL against SSRF, scheme downgrade, metadata
 * hosts, and DNS-resolved private IPs. Returns the normalized URL string.
 */
export async function validateWordPressEndpointUrl(
  rawUrl: string,
  options?: EndpointValidationOptions
): Promise<URL> {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new UnsafeCmsEndpointError("SSRF_BLOCKED: CMS endpoint URL is required");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new UnsafeCmsEndpointError(`SSRF_BLOCKED: Invalid CMS endpoint URL '${rawUrl}'`);
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new UnsafeCmsEndpointError(
      `SSRF_BLOCKED: Unsupported URL scheme '${parsed.protocol}'; only HTTPS is allowed`
    );
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeCmsEndpointError("SSRF_BLOCKED: Embedded URL credentials are not permitted");
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname) {
    throw new UnsafeCmsEndpointError("SSRF_BLOCKED: Endpoint hostname is required");
  }

  // Explicitly block well-known cloud metadata hostnames
  if (
    hostname === "metadata.google.internal" ||
    hostname === "metadata" ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".local")
  ) {
    throw new UnsafeCmsEndpointError(`SSRF_BLOCKED: Internal/metadata hostname '${hostname}' is blocked`);
  }

  const allowLoopback = isLocalWordPressPermitted(options?.allowLocalWordPress);
  const isLoopback = isLoopbackHostOrIp(hostname);

  if (isLoopback && !allowLoopback) {
    throw new UnsafeCmsEndpointError(
      `SSRF_BLOCKED: Localhost/loopback CMS endpoint '${hostname}' is only permitted in an explicit local WordPress test environment`
    );
  }

  if (parsed.protocol === "http:" && !(isLoopback && allowLoopback)) {
    throw new UnsafeCmsEndpointError(
      `SSRF_BLOCKED: Plain HTTP is rejected for non-local CMS endpoint '${hostname}'; HTTPS is required`
    );
  }

  // Direct IP literal check
  const directIpType = net.isIP(hostname);
  if (directIpType !== 0) {
    const reason = checkIpAddressSafety(hostname, allowLoopback);
    if (reason) {
      throw new UnsafeCmsEndpointError(`SSRF_BLOCKED: ${reason} (${hostname})`);
    }
    return parsed;
  }

  // Localhost hostname check (already verified allowLoopback === true above)
  if (hostname === "localhost") {
    return parsed;
  }

  // DNS resolution check for public hostnames (fail closed if DNS resolves to any private/blocked IP)
  const lookupFn =
    options?.dnsLookup ??
    ((host: string) => dns.lookup(host, { all: true }));

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(hostname);
  } catch (err: unknown) {
    throw new UnsafeCmsEndpointError(
      `SSRF_BLOCKED: DNS resolution failed for CMS host '${hostname}': ${(err as Error).message}`
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new UnsafeCmsEndpointError(`SSRF_BLOCKED: No DNS records returned for '${hostname}'`);
  }

  for (const rec of records) {
    const reason = checkIpAddressSafety(rec.address, false);
    if (reason) {
      throw new UnsafeCmsEndpointError(
        `SSRF_BLOCKED: Host '${hostname}' resolved to blocked IP ${rec.address} (${reason})`
      );
    }
  }

  return parsed;
}

/**
 * Executes an outbound WordPress REST fetch with SSRF pre-validation and
 * manual redirect handling (`redirect: "manual"`), rejecting cross-origin or
 * unsafe redirect targets so Authorization headers never leak.
 */
export async function safeWordPressFetch(
  url: string,
  init: RequestInit,
  options?: EndpointValidationOptions & { maxRedirects?: number }
): Promise<Response> {
  const maxRedirects = options?.maxRedirects ?? 2;
  let currentUrl = await validateWordPressEndpointUrl(url, options);
  const initialOrigin = currentUrl.origin;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetch(currentUrl.toString(), {
      ...init,
      redirect: "manual",
    });

    const isRedirect = res.status >= 300 && res.status < 400;
    if (!isRedirect) {
      return res;
    }

    const location = res.headers.get("location");
    if (!location) {
      throw new UnsafeCmsEndpointError(
        `SSRF_BLOCKED: WordPress endpoint returned redirect HTTP ${res.status} without Location header`
      );
    }

    if (hop === maxRedirects) {
      throw new UnsafeCmsEndpointError(
        `SSRF_BLOCKED: WordPress endpoint exceeded maximum safe redirects (${maxRedirects})`
      );
    }

    let nextUrl: URL;
    try {
      nextUrl = new URL(location, currentUrl);
    } catch {
      throw new UnsafeCmsEndpointError(`SSRF_BLOCKED: Malformed redirect Location '${location}'`);
    }

    // Re-validate redirect target against SSRF + block cross-origin redirects with Basic Auth
    const validatedNext = await validateWordPressEndpointUrl(nextUrl.toString(), options);
    if (validatedNext.origin !== initialOrigin) {
      throw new UnsafeCmsEndpointError(
        `SSRF_BLOCKED: Cross-origin redirect from '${initialOrigin}' to '${validatedNext.origin}' rejected`
      );
    }
    if (currentUrl.protocol === "https:" && validatedNext.protocol !== "https:") {
      throw new UnsafeCmsEndpointError(
        `SSRF_BLOCKED: Protocol downgrade redirect from HTTPS to '${validatedNext.protocol}' rejected`
      );
    }

    currentUrl = validatedNext;
  }

  throw new UnsafeCmsEndpointError("SSRF_BLOCKED: Unhandled redirect loop");
}
