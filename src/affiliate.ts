// No tagged affiliate links leave vr.org through MCP or the JSON APIs MCP reads.
//
// Amazon's Associates rules allow our tagged links only on our own site, and an
// MCP answer is shown inside someone else's app (ChatGPT, Claude, Cursor). So:
//   - a deal's Amazon link becomes that deal's card on vr.org/deals, where the
//     tagged button and the disclosure live (the reader still lands one click
//     from Amazon, and the click happens on our site);
//   - an Amazon link inside an article body keeps the product but loses the tag;
//   - maker tracking links (impact.com hosts) are never in the data files, but
//     if one ever arrives it is swapped for the deal card the same way.
// Pure and dependency-free. The hosted endpoint (vr.org repo,
// src/lib/mcp/affiliate.ts) carries the same logic; change both together.

const AMAZON_HOST = /(^|\.)amazon\.(com|ca|co\.uk|de|fr|it|es|nl|se|pl|com\.au|com\.mx|com\.br|co\.jp|in|sg|ae|sa|com\.tr|com\.be|eg)$|(^|\.)amzn\.(to|com|eu|asia)$/i;
const MAKER_TRACKING_HOST = /(^|\.)(pxf\.io|sjv\.io|ojrq\.net)$/i;
const AMAZON_TRACKING_PARAMS = ["tag", "ascsubtag", "linkcode", "linkid", "creativeasin", "camp", "creative"];

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

export function isAmazonUrl(url: string): boolean {
  const host = hostOf(url);
  return host !== null && AMAZON_HOST.test(host);
}

/** A link that would earn VR.org a commission if shown off our site. */
export function isTrackedUrl(url: string): boolean {
  const host = hostOf(url);
  if (host === null) return false;
  if (MAKER_TRACKING_HOST.test(host)) return true;
  if (!AMAZON_HOST.test(host)) return false;
  if (/^amzn\./i.test(host)) return true; // short links always carry the tag
  const params = new URL(url).searchParams;
  return [...params.keys()].some((k) => AMAZON_TRACKING_PARAMS.includes(k.toLowerCase()));
}

/** The same Amazon page without our tag. Anything else comes back unchanged. */
export function untagAmazonUrl(url: string): string {
  if (!isAmazonUrl(url) || /^https?:\/\/amzn\./i.test(url)) return url;
  const u = new URL(url);
  for (const key of [...u.searchParams.keys()]) {
    if (AMAZON_TRACKING_PARAMS.includes(key.toLowerCase())) u.searchParams.delete(key);
  }
  return u.toString();
}

function decodeAmp(s: string): string {
  return s.replace(/&amp;/g, "&");
}

/**
 * Article HTML with every Amazon link untagged. A short amzn link, which
 * cannot be untagged, and any maker tracking link lose their href and point at
 * the article instead, so no tracked link survives.
 */
export function untagHtml(html: string, articleUrl: string): string {
  return html.replace(/href=(["'])([^"']*)\1/gi, (whole, q: string, raw: string) => {
    const url = decodeAmp(raw);
    if (!isTrackedUrl(url)) return whole;
    const host = hostOf(url) ?? "";
    const safe = AMAZON_HOST.test(host) && !/^amzn\./i.test(host) ? untagAmazonUrl(url) : articleUrl;
    return `href=${q}${safe.replace(/&/g, "&amp;")}${q}`;
  });
}

// Same as dealAnchor in the vr.org repo (src/lib/search/site-search.ts), which sets each card's
// id on /deals. The site test src/lib/mcp/affiliate.test.ts checks the anchors;
// this copy must match it.
function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function dealCardUrl(name: string, base = "https://vr.org"): string {
  return `${base}/deals#deal-${fold(name).replace(/ /g, "-")}`;
}

export interface DealLinkLike {
  url?: string;
  label?: string;
  [key: string]: unknown;
}

/**
 * One deal's links, safe to hand to another app: a tracked link is replaced by
 * the deal's card on vr.org/deals, labeled so the reader knows where it goes.
 */
export function safeDealLinks<T extends DealLinkLike>(
  name: string,
  links: Record<string, T | undefined> | undefined,
  base = "https://vr.org",
): Record<string, T> {
  const out: Record<string, T> = {};
  if (!links) return out;
  for (const [key, link] of Object.entries(links)) {
    if (!link) continue;
    if (typeof link.url === "string" && isTrackedUrl(link.url)) {
      const store = link.label ?? key;
      out[key] = { ...link, url: dealCardUrl(name, base), label: `${store}, through VR.org` };
    } else {
      out[key] = link;
    }
  }
  return out;
}
