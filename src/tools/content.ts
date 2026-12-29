/**
 * VR.org content tools. Every tool is read-only and composes VR.org's public
 * JSON API (https://vr.org/api/*) into a single agent-friendly call. No keys,
 * no writes, no payments.
 */

import { BASE_URL, absoluteUrl } from "../config.js";
import { cached, fetchJson, rateLimit, TTL } from "../http/client.js";
import { safeDealLinks, untagHtml } from "../affiliate.js";
import {
  clampLimit,
  optionalCategory,
  optionalString,
  requireSlug,
  requireString,
  ValidationError,
} from "../security/validate.js";
import { UpstreamError } from "../security/errors.js";
import { sanitizeReflectedValue } from "../security/sanitize.js";
import {
  PROVENANCE,
  RELAYED_CONTENT_NOTICE,
  hasThirdParty,
  provenanceOf,
} from "../provenance.js";
import { EXPLAINERS, findExplainer, parseExplainers, type Explainer } from "../explainers.js";
import { matchHeadset } from "../match.js";
import { selectEvents } from "../events.js";
import { searchDocs, type SearchOutcome } from "../search.js";
import { addPages, pagesFor } from "../pages.js";
import { parsePages } from "../page-list.js";
import type { SiteDoc } from "../rank.js";
import {
  DEALS_SHORT_NOTE,
  headsetName,
  pacificToday,
  selectGames,
  selectMods,
  selectReleases,
  shortDeals,
  type GameRow,
  type ModRow,
  type ReleaseRow,
} from "../catalog.js";
import {
  formatNewsIndex,
  formatOriginalsIndex,
  formatEventsList,
  formatGuidesDoc,
  formatArticle,
} from "../resources.js";

const HOMEPAGE = "https://vr.org";

interface RawArticle {
  id?: string;
  source?: string;
  sourceName?: string;
  title?: string;
  snippet?: string;
  link?: string;
  slug?: string;
  author?: string;
  authorRole?: string;
  pubDate?: string;
  publishDate?: string;
  category?: string;
  tags?: string[];
}

function mapFeedArticle(a: RawArticle) {
  const source = a.sourceName ?? a.source ?? null;
  const url = absoluteUrl(a.link);
  return {
    title: a.title ?? null,
    source,
    url,
    author: a.author ?? null,
    published: a.pubDate ?? null,
    category: a.category ?? null,
    tags: Array.isArray(a.tags) ? a.tags : [],
    snippet: a.snippet ?? null,
    // Title and snippet on a third-party item are relayed text VR.org did not
    // write. See src/provenance.ts for why this label is here.
    provenance: provenanceOf(source, url),
  };
}

function mapOriginal(a: RawArticle) {
  const slug = a.slug ?? a.id ?? "";
  return {
    title: a.title ?? null,
    slug,
    url: slug ? `${BASE_URL}/articles/${slug}` : null,
    author: a.author ?? null,
    authorRole: a.authorRole ?? null,
    published: a.publishDate ?? a.pubDate ?? null,
    category: a.category ?? null,
    tags: Array.isArray(a.tags) ? a.tags : [],
    snippet: a.snippet ?? null,
    // Originals are always VR.org's own work. Stated rather than implied so the
    // two provenance values form one vocabulary a client can rely on.
    provenance: PROVENANCE.EDITORIAL,
  };
}

const PAGES_KEY = "pages";
const NO_PAGES: SiteDoc[] = [];

/**
 * VR.org's own pages, for search_vr_news to match on this machine: the list is
 * downloaded whole and the query is never sent. Empty when it cannot be read,
 * and then the search answers with headlines alone, as it did before 0.7.0.
 * This never throws.
 */
async function loadPages(): Promise<SiteDoc[]> {
  try {
    return await cached(PAGES_KEY, TTL.PAGES, async () => {
      const list = parsePages(await fetchJson("/api/pages"));
      if (list.length === 0) throw new Error("no usable pages");
      return list;
    });
  } catch {
    // Remember the miss for a while, as loadExplainers does.
    return cached(PAGES_KEY, TTL.PAGES_RETRY, async () => NO_PAGES);
  }
}

/** search_vr_news: live VR/AR/XR headlines, optionally filtered + text-matched. */
export async function search_vr_news(args: {
  query?: unknown;
  category?: unknown;
  limit?: unknown;
}) {
  const query = optionalString(args.query, "query", 200);
  const category = optionalCategory(args.category);
  const limit = clampLimit(args.limit, 20, 50);
  await rateLimit("search_vr_news");

  const [feed, pages] = await Promise.all([
    cached(`feed:${category ?? "all"}`, TTL.FEED, () =>
      fetchJson("/api/feed", { category: category ?? "all", limit: 200 }),
    ),
    query ? loadPages() : NO_PAGES,
  ]);
  const data = feed as { articles?: RawArticle[]; meta?: { lastUpdated?: string } };

  let articles = Array.isArray(data?.articles) ? data.articles : [];
  // Word-level match, headline hits first, newest first inside each group. A
  // query made only of filler ("latest vr news") filters nothing. With no query
  // at all the feed keeps the order the site served it in. See src/search.ts.
  let found: SearchOutcome<RawArticle> | null = null;
  if (query) {
    found = searchDocs(
      articles.map((a) => ({
        ...a,
        source: a.sourceName ?? a.source,
        published: a.pubDate ?? a.publishDate,
      })),
      query,
    );
    articles = found.items;
  }

  const items = articles.slice(0, limit).map(mapFeedArticle);
  const result = {
    ok: true as const,
    query: query ? sanitizeReflectedValue(query) : null,
    category: category ?? "all",
    count: items.length,
    // The search fields appear only when a query was sent, so a no-query call
    // keeps the response shape it has always had.
    ...(found
      ? {
          total_matches: articles.length,
          match: found.match,
          terms: found.terms,
          ...(found.match === "partial"
            ? { hint: "No headline matched every term. These match at least half of them." }
            : {}),
          ...(found.match === "none"
            ? { hint: "Nothing matched. Try fewer or broader keywords, or omit the query for the latest headlines." }
            : {}),
        }
      : {}),
    last_updated: data?.meta?.lastUpdated ?? null,
    articles: items,
    // Only attached when the payload actually carries relayed text, so the
    // notice stays a signal instead of boilerplate on every response.
    ...(hasThirdParty(items) ? { content_notice: RELAYED_CONTENT_NOTICE } : {}),
    source: HOMEPAGE,
  };
  return query ? addPages(result, pagesFor(pages, query)) : result;
}

/** get_vr_trending: trending VR/AR/XR topics across the feed. */
export async function get_vr_trending() {
  await rateLimit("get_vr_trending");
  const data = (await cached("trending", TTL.TRENDING, () =>
    fetchJson("/api/trending"),
  )) as { topics?: unknown[]; updatedAt?: string };
  const topics = Array.isArray(data?.topics) ? data.topics : [];
  return {
    ok: true as const,
    updated_at: data?.updatedAt ?? null,
    topics,
    // Trending terms are extracted from third-party headline text, so the whole
    // list inherits that provenance rather than being marked per item.
    provenance: PROVENANCE.THIRD_PARTY,
    ...(topics.length > 0 ? { content_notice: RELAYED_CONTENT_NOTICE } : {}),
    source: HOMEPAGE,
  };
}

/** list_vr_originals: VR.org's own editorial articles (summaries). */
export async function list_vr_originals(args: { category?: unknown; limit?: unknown }) {
  const category = optionalCategory(args.category);
  const limit = clampLimit(args.limit, 15, 50);
  await rateLimit("list_vr_originals");

  const data = (await cached(`originals:${category ?? "all"}`, TTL.ARTICLES, () =>
    fetchJson("/api/articles", { category }),
  )) as { articles?: RawArticle[] };

  const all = Array.isArray(data?.articles) ? data.articles : [];
  const items = all.slice(0, limit).map(mapOriginal);
  return {
    ok: true as const,
    category: category ?? "all",
    count: items.length,
    total: all.length,
    articles: items,
    source: HOMEPAGE,
  };
}

/** get_vr_article: full content (metadata + body HTML) for one original by slug. */
export async function get_vr_article(args: { slug?: unknown }) {
  const slug = requireSlug(args.slug);
  await rateLimit("get_vr_article");

  let data: { article?: RawArticle & { body?: string; updatedDate?: string | null } };
  try {
    data = (await cached(`article:${slug}`, TTL.ARTICLES, () =>
      fetchJson("/api/articles", { slug }),
    )) as { article?: RawArticle & { body?: string; updatedDate?: string | null } };
  } catch (err) {
    if (err instanceof UpstreamError && err.status === 404) {
      return {
        ok: false as const,
        error: "article_not_found",
        slug,
        hint: "Call list_vr_originals to see available slugs.",
      };
    }
    throw err;
  }

  const match = data?.article;
  if (!match) {
    return {
      ok: false as const,
      error: "article_not_found",
      slug,
      hint: "Call list_vr_originals to see available slugs.",
    };
  }
  return {
    ok: true as const,
    // `updated` carries updatedDate, which is set when a correction is applied.
    // The remote endpoint already returned it.
    // No tracked affiliate link leaves vr.org through MCP: see ../affiliate.ts.
    article: {
      ...mapOriginal(match),
      updated: match.updatedDate ?? null,
      body_html: match.body == null ? null : untagHtml(match.body, `${BASE_URL}/articles/${slug}`),
    },
    source: HOMEPAGE,
  };
}

/** get_vr_events: upcoming VR/AR/XR industry events from VR.org's calendar. */
export async function get_vr_events(args: { limit?: unknown; include_past?: unknown }) {
  const limit = clampLimit(args.limit, 10, 50);
  const includePast = args.include_past === true || args.include_past === "true";
  await rateLimit("get_vr_events");

  const data = (await cached("events", TTL.EVENTS, () =>
    fetchJson("/api/events"),
  )) as { events?: unknown };

  const today = new Date().toISOString().slice(0, 10);
  const { items, total } = selectEvents(data?.events, { today, includePast, limit });
  return {
    ok: true as const,
    count: items.length,
    total,
    include_past: includePast,
    events: items,
    source: `${BASE_URL}/events`,
  };
}

interface DealItem {
  name?: string;
  price?: string;
  description?: string;
  badge?: string;
  links?: Record<string, { url?: string; label?: string }>;
}
interface DealSection {
  id?: string;
  title?: string;
  description?: string;
  items?: DealItem[];
}

function mapDealItem(it: DealItem) {
  // Tracked links (our Amazon tag) become the deal's card on vr.org/deals.
  const links = it.links
    ? Object.entries(safeDealLinks(it.name ?? "", it.links, BASE_URL)).map(([k, v]) => ({
        retailer: v?.label ?? k,
        url: v?.url ?? null,
      }))
    : [];
  return {
    name: it.name ?? null,
    price: it.price ?? null,
    badge: it.badge ?? null,
    description: it.description ?? null,
    links,
  };
}

/** get_vr_deals: current VR.org-curated product picks and prices. */
export async function get_vr_deals(args: { section?: unknown }) {
  const section = optionalString(args.section, "section", 60);
  await rateLimit("get_vr_deals");

  const data = (await cached("deals", TTL.DEALS, () => fetchJson("/api/deals"))) as {
    lastUpdated?: string;
    disclosure?: string;
    sections?: DealSection[];
  };

  let sections = Array.isArray(data?.sections) ? data.sections : [];
  if (section) {
    const s = section.toLowerCase();
    sections = sections.filter(
      (sec) =>
        (sec.id ?? "").toLowerCase() === s ||
        (sec.title ?? "").toLowerCase().includes(s),
    );
  }

  const full = sections.map((sec) => ({
    id: sec.id ?? null,
    title: sec.title ?? null,
    description: sec.description ?? null,
    items: Array.isArray(sec.items) ? sec.items.map(mapDealItem) : [],
  }));
  return {
    ok: true as const,
    last_updated: data?.lastUpdated ?? null,
    disclosure: data?.disclosure ?? null,
    ...(section ? {} : { note: DEALS_SHORT_NOTE }),
    sections: section ? full : shortDeals(full),
    source: `${BASE_URL}/deals`,
  };
}

/** compare_vr_headsets: side-by-side of two headsets from the deals catalog. */
export async function compare_vr_headsets(args: { a?: unknown; b?: unknown }) {
  const a = requireString(args.a, "a", 80);
  const b = requireString(args.b, "b", 80);
  await rateLimit("compare_vr_headsets");

  const data = (await cached("deals", TTL.DEALS, () => fetchJson("/api/deals"))) as {
    sections?: DealSection[];
  };
  const sections = Array.isArray(data?.sections) ? data.sections : [];
  const headsetItems = sections
    .filter((s) => (s.id ?? "").toLowerCase().includes("headset") ||
      (s.title ?? "").toLowerCase().includes("headset"))
    .flatMap((s) => (Array.isArray(s.items) ? s.items : []));
  const pool = headsetItems.length > 0 ? headsetItems : sections.flatMap((s) => s.items ?? []);

  const names = pool.map((it) => it.name ?? "");
  const idxA = matchHeadset(names, a);
  const idxB = matchHeadset(names, b);
  const hitA = idxA === null ? null : pool[idxA];
  const hitB = idxB === null ? null : pool[idxB];
  if (!hitA || !hitB) {
    return {
      ok: false as const,
      error: "headset_not_found",
      missing: [!hitA ? sanitizeReflectedValue(a) : null, !hitB ? sanitizeReflectedValue(b) : null].filter(Boolean),
      available: pool.map((it) => it.name).filter(Boolean),
      hint: "Use one of the available names (partial match is allowed).",
    };
  }
  return {
    ok: true as const,
    comparison: [mapDealItem(hitA), mapDealItem(hitB)],
    note: "Prices and picks are VR.org's editorial selections from /deals.",
    related_guide: `${BASE_URL}/best-vr-headsets`,
    source: `${BASE_URL}/deals`,
  };
}

interface CatalogReply {
  last_updated: string | null;
  items: unknown[];
}

/** One of the three lists VR.org serves for these tools, or an error when the reply is not a list. */
async function catalog(name: "release-dates" | "game-library" | "vr-mods"): Promise<CatalogReply> {
  const data = (await cached(name, TTL.CATALOG, () => fetchJson(`/api/${name}`))) as { last_updated?: unknown; items?: unknown };
  if (!Array.isArray(data?.items)) throw new UpstreamError(502, `/api/${name}`);
  return { last_updated: typeof data.last_updated === "string" ? data.last_updated : null, items: data.items };
}

const RELEASE_CATEGORIES = ["headset", "glasses", "game", "accessory"];

/** get_vr_release_dates: the release tracker, soonest first. */
export async function get_vr_release_dates(args: { query?: unknown; category?: unknown; include_released?: unknown; limit?: unknown }) {
  const query = optionalString(args.query, "query", 200) ?? "";
  // "headsets" and "headset" both work.
  const category = (optionalString(args.category, "category", 50) ?? "").toLowerCase().replace(/^(headset|game)s$/, "$1").replace(/^accessories$/, "accessory");
  if (category && category !== "all" && !RELEASE_CATEGORIES.includes(category)) throw new ValidationError("category", "unknown-category");
  const limit = clampLimit(args.limit, 10, 20);
  await rateLimit("get_vr_release_dates");
  const { last_updated, items } = await catalog("release-dates");
  return {
    ok: true as const,
    query: query ? sanitizeReflectedValue(query) : null,
    last_updated,
    ...selectReleases(items as ReleaseRow[], {
      query,
      category: category && category !== "all" ? category : null,
      includeReleased: args.include_released === true || args.include_released === "true",
      limit,
      today: pacificToday(Date.now()),
    }),
    source: `${BASE_URL}/vr-release-dates`,
  };
}

/** find_vr_game: one game, or the games on one headset, from the game library. */
export async function find_vr_game(args: { query?: unknown; headset?: unknown; limit?: unknown }) {
  const query = optionalString(args.query, "query", 200) ?? "";
  const wanted = optionalString(args.headset, "headset", 50) ?? "";
  const headset = wanted ? headsetName(wanted) : null;
  if (wanted && !headset) throw new ValidationError("headset", "unknown-headset");
  const limit = clampLimit(args.limit, 10, 30);
  await rateLimit("find_vr_game");
  const { last_updated, items } = await catalog("game-library");
  return {
    ok: true as const,
    query: query ? sanitizeReflectedValue(query) : null,
    headset,
    last_updated,
    ...selectGames(items as GameRow[], { query, headset, limit }),
    source: `${BASE_URL}/game-library`,
  };
}

/** get_vr_mods: the fan-made mods VR.org lists, each with its safety warning first. */
export async function get_vr_mods(args: { query?: unknown; limit?: unknown }) {
  const query = optionalString(args.query, "query", 200) ?? "";
  const limit = clampLimit(args.limit, 12, 20);
  await rateLimit("get_vr_mods");
  const { last_updated, items } = await catalog("vr-mods");
  return {
    ok: true as const,
    query: query ? sanitizeReflectedValue(query) : null,
    last_updated,
    ...selectMods(items as ModRow[], { query, limit }),
    source: `${BASE_URL}/best-vr-mods`,
  };
}

async function topList(key: string) {
  const data = (await cached("top-lists", TTL.TOP_LISTS, () =>
    fetchJson("/api/top-lists"),
  )) as { lists?: Record<string, unknown> };
  const lists = (data?.lists ?? {}) as Record<string, unknown>;
  return lists[key] ?? null;
}

/** get_top_vr_games: VR.org's current top VR games list. */
export async function get_top_vr_games() {
  await rateLimit("get_top_vr_games");
  const list = await topList("top-vr-games-2026");
  return {
    ok: true as const,
    list: list ?? { title: "Top VR Games 2026", items: [] },
    guide: `${BASE_URL}/best-vr-games-2026`,
    source: HOMEPAGE,
  };
}

/** get_top_vr_apps: VR.org's current top VR apps and utilities list. */
export async function get_top_vr_apps() {
  await rateLimit("get_top_vr_apps");
  const list = await topList("top-vr-apps");
  return {
    ok: true as const,
    list: list ?? { title: "Top VR Apps & Utilities", items: [] },
    guide: `${BASE_URL}/best-vr-apps`,
    source: HOMEPAGE,
  };
}

/** list_vr_sources: the news sources VR.org aggregates, with article counts. */
export async function list_vr_sources() {
  await rateLimit("list_vr_sources");
  const data = (await cached("sources", TTL.SOURCES, () =>
    fetchJson("/api/sources"),
  )) as { sources?: Record<string, unknown>; meta?: unknown };
  const sources = data?.sources ?? {};
  return {
    ok: true as const,
    count: Object.keys(sources).length,
    sources,
    meta: data?.meta ?? null,
    source: HOMEPAGE,
  };
}

// Explainers, shared by vr_explain and the vrorg://guides resource.

const EXPLAINERS_KEY = "explainers";
const NO_EXPLAINERS: Explainer[] = [];

/**
 * The explainer list behind vr_explain and vrorg://guides. Fetched from
 * /api/explainers the way deals and events are, so a pillar-page refresh on the
 * site shows up here without a package release, then validated entry by entry
 * (see parseExplainers). When the fetch fails or nothing in it is usable, the
 * built-in list answers instead. This never throws.
 */
export async function loadExplainers(): Promise<Explainer[]> {
  try {
    const list = await cached(EXPLAINERS_KEY, TTL.EXPLAINERS, async () => {
      const parsed = parseExplainers(await fetchJson("/api/explainers"));
      if (parsed.length === 0) throw new Error("no usable explainers");
      return parsed;
    });
    if (list.length > 0) return list;
  } catch {
    // cached() stores nothing when its loader throws, so remember the miss for
    // a short while. Without this, every call during an outage would wait out
    // its own request timeout before reaching the built-in list.
    await cached(EXPLAINERS_KEY, TTL.EXPLAINERS_RETRY, async () => NO_EXPLAINERS);
  }
  return EXPLAINERS;
}

// ---------- resource content (read by the MCP resources registered in index.ts) ----------

/** vrorg://news/latest : markdown index of the latest aggregated headlines. */
export async function resource_news_latest(): Promise<string> {
  // Same request as search_vr_news under the same cache key. This used to fetch
  // limit 25 under "feed:all", so a resource read left keyword search covering
  // only 25 items until the cache expired.
  const data = (await cached("feed:all", TTL.FEED, () =>
    fetchJson("/api/feed", { category: "all", limit: 200 }),
  )) as { articles?: RawArticle[] };
  const items = (Array.isArray(data?.articles) ? data.articles : []).slice(0, 25).map(mapFeedArticle);
  return formatNewsIndex(items);
}

/** vrorg://originals/latest : markdown index of the latest VR.org originals. */
export async function resource_originals_latest(): Promise<string> {
  const data = (await cached("originals:all", TTL.ARTICLES, () =>
    fetchJson("/api/articles", {}),
  )) as { articles?: RawArticle[] };
  const items = (Array.isArray(data?.articles) ? data.articles : []).slice(0, 25).map(mapOriginal);
  return formatOriginalsIndex(items);
}

/** vrorg://events/upcoming : markdown list of upcoming VR/AR/XR events. */
export async function resource_events_upcoming(): Promise<string> {
  const data = (await cached("events", TTL.EVENTS, () => fetchJson("/api/events"))) as {
    events?: unknown;
  };
  const today = new Date().toISOString().slice(0, 10);
  const { items } = selectEvents(data?.events, { today, includePast: false, limit: 25 });
  return formatEventsList(items);
}

/** vrorg://guides : VR.org's canonical pillar-guide answers in one doc. */
export async function resource_guides(): Promise<string> {
  const explainers = await loadExplainers();
  return formatGuidesDoc(
    explainers.map((e) => ({ title: e.title, summary: e.summary, url: `${BASE_URL}${e.path}` })),
  );
}

/** vrorg://article/{slug} : full HTML body of one original by slug. */
export async function resource_article(slug: string): Promise<string> {
  const notFound = `<p>Article "${sanitizeReflectedValue(slug)}" was not found. List available articles via the vrorg://originals/latest resource.</p>`;
  let res: Awaited<ReturnType<typeof get_vr_article>>;
  try {
    res = await get_vr_article({ slug });
  } catch (err) {
    // A malformed slug can never resolve, so answer "not found" rather than
    // letting index.ts report it as a transient "retry shortly" failure.
    if (err instanceof ValidationError) return notFound;
    throw err;
  }
  if (!res.ok || !res.article) return notFound;
  const a = res.article;
  return formatArticle({
    title: a.title,
    author: a.author,
    published: a.published,
    url: a.url,
    body_html: a.body_html,
  });
}

/** Latest originals as {slug,title} for the article resource template's list. */
export async function resource_article_list(): Promise<Array<{ slug: string; title: string | null }>> {
  const data = (await cached("originals:all", TTL.ARTICLES, () =>
    fetchJson("/api/articles", {}),
  )) as { articles?: RawArticle[] };
  const all = Array.isArray(data?.articles) ? data.articles : [];
  return all
    .slice(0, 30)
    .map((a) => ({ slug: a.slug ?? a.id ?? "", title: a.title ?? null }))
    .filter((x) => x.slug.length > 0);
}

/** vr_explain: a canonical VR.org answer + pillar link for a topic. */
export async function vr_explain(args: { topic?: unknown }) {
  const topic = requireString(args.topic, "topic", 120);
  await rateLimit("vr_explain");
  const explainers = await loadExplainers();
  const hit = findExplainer(topic, explainers);
  if (!hit) {
    return {
      ok: false as const,
      error: "no_explainer",
      topic: sanitizeReflectedValue(topic),
      available_topics: explainers.map((e) => e.title),
      hint: "Try 'what is vr', 'best headset', 'steam frame', or 'ar glasses'.",
    };
  }
  return {
    ok: true as const,
    topic: sanitizeReflectedValue(topic),
    title: hit.title,
    summary: hit.summary,
    url: `${BASE_URL}${hit.path}`,
    source: HOMEPAGE,
  };
}
