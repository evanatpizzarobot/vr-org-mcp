import { searchSite, type SiteDoc } from "./rank.js";
import { queryTerms, searchDocs } from "./search.js";

// search_vr_news reads headlines, so a question about a thing we keep a page
// for ("himax", "photonics west") came back empty although the answer is on
// vr.org. This adds the pages about it: guides, games, mods, products, events
// and CES booths. An assistant may cite whatever stands here, so a page counts
// only by its name and its own keywords, never because its summary mentions the
// words ("quest 3s price" is not a question about a game that costs $19.99).
// Test: npx --yes tsx src/lib/mcp/pages.test.ts
//
// Pure and dependency-free on purpose: the npm server (vr-org-mcp, src/pages.ts)
// carries the same file. Change them together.

const BASE = "https://vr.org";
const MAX_PAGES = 5;

// What someone wants to know about a thing, not part of its name. A page named
// for the whole question still wins: "steam frame price" has its own.
const ASKED = new Set(
  "price cost buy stock shipping delivery sale deal discount review rating spec specification release date launch dates full early access 1.0".split(" ").flatMap((w) => queryTerms(w)),
);

// Often part of a name ("best pc headset"), so dropped only when nothing else fits.
const PLATFORM = new Set(["pc", "steam"]);

// Their second line is a few words: a studio, what a booth shows, where an event is.
export const SHORT_LINE = new Set<SiteDoc["kind"]>(["event", "booth"]);

export interface PageHit {
  kind: string;
  title: string;
  detail: string | null;
  url: string;
}

const plain = (title: string): string => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const byTitle = (docs: readonly SiteDoc[], query: string): SiteDoc[] => {
  const found = searchDocs(docs.map((doc) => ({ title: doc.title, doc })), query);
  return found.match === "all_terms" ? found.items.map((t) => t.doc) : [];
};

const byKeywords = (docs: readonly SiteDoc[], query: string): SiteDoc[] => {
  const found = searchDocs(
    docs.map((doc) => ({ title: doc.title, tags: doc.tags, snippet: SHORT_LINE.has(doc.kind) ? doc.snippet : undefined, doc })),
    query,
  );
  return found.match === "all_terms" ? found.items.map((t) => t.doc) : [];
};

export function pagesFor(docs: readonly SiteDoc[], query: string): PageHit[] {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  const own = docs.filter((d) => d.kind !== "article" && d.kind !== "news");
  // "psvr2 price" is about the PSVR2, so its name comes before a game's keywords.
  const about = terms.filter((t) => !ASKED.has(t)).join(" ");
  const bare = terms.filter((t) => !ASKED.has(t) && !PLATFORM.has(t)).join(" ");
  let asked = query;
  let fit: SiteDoc[] = [];
  for (const [find, words] of [[byTitle, query], [byTitle, about], [byKeywords, query], [byKeywords, about], [byTitle, bare]] as const) {
    if (!words) continue;
    fit = find(own, words);
    asked = words;
    if (fit.length > 0) break;
  }
  if (fit.length === 0) return [];
  const seen = new Set<string>();
  return searchSite(fit, asked, MAX_PAGES * 2)
    .filter((r) => !seen.has(plain(r.title)) && seen.add(plain(r.title)))
    .slice(0, MAX_PAGES)
    .map((r) => ({ kind: r.kind, title: r.title, detail: r.sub ?? null, url: `${BASE}${r.href}` }));
}

/** The search answer with its pages ahead of the headlines, or the answer as it was when no page fits. */
export function addPages<T extends { articles: readonly unknown[] }>(result: T, pages: PageHit[]) {
  if (pages.length === 0) return result;
  const { articles, ...head } = result;
  return {
    ...head,
    ...(articles.length === 0 ? { hint: "No headline matched, but these VR.org pages do. Link the page you use." } : {}),
    pages,
    articles,
  };
}
