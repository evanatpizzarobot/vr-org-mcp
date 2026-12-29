// How our own search puts results in order. Pure and dependency-free on purpose:
// the npm server (vr-org-mcp, src/rank.ts) carries the same file, so a page the
// hosted MCP server returns first is first there too. Change them together.
import { queryTerms, searchDocs, type SearchDoc } from "./search.js";

export type SiteKind = "guide" | "game" | "app" | "headset" | "glasses" | "mod" | "gear" | "event" | "booth" | "article" | "news";

export interface SiteDoc extends SearchDoc {
  kind: SiteKind;
  title: string;
  href: string;
  sub?: string;
  external?: boolean;
}

export interface SiteResult {
  kind: SiteKind;
  title: string;
  href: string;
  sub?: string;
  external?: boolean;
}

const KIND_WEIGHT: Record<SiteKind, number> = {
  guide: 5,
  game: 4,
  app: 4,
  headset: 4,
  glasses: 4,
  mod: 4,
  gear: 4,
  event: 3,
  booth: 3,
  article: 2,
  news: 1,
};

// "ces booths" fits every exhibitor. A few are enough next to the page that lists them all.
const MAX_BOOTHS = 4;

export function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const yearsIn = (text: string): string[] => text.match(/\b20[2-3]\d\b/g) ?? [];

export function searchSite(docs: readonly SiteDoc[], query: string, limit: number): SiteResult[] {
  if (queryTerms(query).length === 0) return [];
  const found = searchDocs(docs, query);
  if (found.match === "none") return [];

  // A second pass over titles alone says which results carry every term in
  // the headline, using exactly the same matcher.
  const titlesOnly = docs.map((doc) => ({ title: doc.title, doc }));
  const byTitle = searchDocs(titlesOnly, query);
  const titleHits = new Set<SiteDoc>(byTitle.match === "all_terms" ? byTitle.items.map((t) => t.doc) : []);

  // Undated pages (guides, products) have no newest-first order to keep, so
  // the one whose title says least beyond the query wins: "Valve Steam Frame"
  // over "Steam Frame vs Quest 3". Articles and news keep date order.
  const closeness = (doc: SiteDoc) => (doc.published ? 0 : fold(doc.title).length);

  // The shared matcher drops years, so "best vr games 2027" reaches it as
  // "games". Put the page titled for the year asked about ahead of the undated
  // one, and that ahead of a page for some other year.
  const asked = yearsIn(query);
  const yearFit = (doc: SiteDoc) => {
    if (asked.length === 0) return 0;
    const own = yearsIn(doc.title);
    return own.length === 0 ? 0 : own.some((y) => asked.includes(y)) ? 1 : -1;
  };

  const ranked = found.items
    .map((doc, order) => ({ doc, order, title: titleHits.has(doc) ? 1 : 0 }))
    .sort(
      (a, b) =>
        b.title - a.title ||
        KIND_WEIGHT[b.doc.kind] - KIND_WEIGHT[a.doc.kind] ||
        yearFit(b.doc) - yearFit(a.doc) ||
        closeness(a.doc) - closeness(b.doc) ||
        a.order - b.order,
    );

  const seen = new Set<string>();
  const out: SiteResult[] = [];
  let booths = 0;
  for (const { doc } of ranked) {
    const sameThing = `${doc.kind}|${fold(doc.title)}`;
    if (seen.has(doc.href) || seen.has(sameThing)) continue;
    if (doc.kind === "booth" && ++booths > MAX_BOOTHS) continue;
    seen.add(doc.href);
    seen.add(sameThing);
    out.push({ kind: doc.kind, title: doc.title, href: doc.href, sub: doc.sub, external: doc.external });
    if (out.length >= limit) break;
  }
  return out;
}
