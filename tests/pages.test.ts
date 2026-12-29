import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { search_vr_news } from "../src/tools/content.js";
import { parsePages } from "../src/page-list.js";
import { _resetCache } from "../src/http/client.js";

// Small stand-ins. The matching itself is tested in the vr.org repo against the
// real pages; both repos carry the same src/pages.ts and src/rank.ts.
const PAGES = [
  { kind: "guide", title: "Steam Frame Price", href: "/steam-frame-price", tags: ["steam frame price"], sub: "What it costs" },
  { kind: "guide", title: "CES 2027: VR, AR and Smart Glasses", href: "/ces-2027", tags: ["ces 2027"], sub: "January 6 to 9" },
  { kind: "booth", title: "HIMAX at CES 2027", href: "/ces-2027#booth-himax", tags: ["himax"], snippet: "Displays for glasses", sub: "Booth 1" },
  { kind: "game", title: "SUPERHOT VR", href: "/superhot-vr", tags: ["superhot"], sub: "Out now" },
];
const FEED = {
  articles: [{ title: "Steam Frame price drops", link: "https://uploadvr.com/x", source: "uploadvr", sourceName: "UploadVR", pubDate: "2026-10-04T00:00:00Z", category: "hardware", tags: [], snippet: "Less money." }],
  meta: { lastUpdated: "2026-10-04T01:00:00Z" },
};
let pages: () => Response;
let asked: string[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  _resetCache();
  asked = [];
  pages = () => json({ pages: PAGES, count: PAGES.length });
  vi.stubGlobal("fetch", vi.fn(async (input: unknown) => {
    asked.push(String(input));
    return new URL(String(input)).pathname === "/api/pages" ? pages() : json(FEED);
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("search_vr_news: VR.org pages next to the headlines", () => {
  it("puts the page about the thing ahead of the headlines", async () => {
    const res = (await search_vr_news({ query: "steam frame price" })) as Record<string, unknown> & { pages: { url: string; kind: string; detail: string | null }[] };
    expect(res.pages[0]).toEqual({ kind: "guide", title: "Steam Frame Price", detail: "What it costs", url: "https://vr.org/steam-frame-price" });
    expect(Object.keys(res).indexOf("pages")).toBeLessThan(Object.keys(res).indexOf("articles"));
    expect(res.count).toBe(1);
    expect(res.hint).toBeUndefined();
  });

  it("answers with a page when no headline fits, and says so", async () => {
    const res = (await search_vr_news({ query: "himax" })) as Record<string, unknown> & { pages: { url: string }[] };
    expect(res.pages.map((p) => p.url)).toEqual(["https://vr.org/ces-2027#booth-himax"]);
    expect(res.count).toBe(0);
    expect(String(res.hint)).toMatch(/these VR\.org pages do/);
  });

  it("never sends the query to VR.org", async () => {
    await search_vr_news({ query: "himax secretword" });
    expect(asked.map((u) => new URL(u).pathname).sort()).toEqual(["/api/feed", "/api/pages"]);
    expect(asked.join(" ")).not.toMatch(/himax|secretword/i);
    expect(new URL(asked.find((u) => u.includes("/api/pages"))!).search).toBe("");
  });

  it("does not fetch the list without a query, and answers as before", async () => {
    const res = await search_vr_news({ limit: 1 });
    expect(asked.some((u) => u.includes("/api/pages"))).toBe(false);
    expect("pages" in res).toBe(false);
  });

  it("still answers with headlines when the list cannot be read, and does not ask again at once", async () => {
    pages = () => json({ error: "down" }, 502);
    const res = await search_vr_news({ query: "steam frame price" });
    expect(res.count).toBe(1);
    expect("pages" in res).toBe(false);
    await search_vr_news({ query: "himax" });
    expect(asked.filter((u) => u.includes("/api/pages"))).toHaveLength(1);
  });
});

describe("parsePages", () => {
  it("drops entries that are broken or lead away from vr.org", () => {
    const good = PAGES[0];
    const list = parsePages({
      pages: [good, null, "x", { ...good, kind: "news" }, { ...good, title: "" }, { ...good, href: "https://evil.example/x" }, { ...good, href: "//evil.example/x" }, { ...good, href: 5 }, { ...good, tags: "steam", sub: 3 }],
    });
    expect(list.map((p) => p.href)).toEqual(["/steam-frame-price", "/steam-frame-price"]);
    expect(list[1]).toMatchObject({ tags: [], sub: undefined });
  });

  it("keeps every keyword, also a long list written as one entry", () => {
    const words = Array.from({ length: 100 }, (_, i) => `word${i}`);
    const tags = [...words, words.join(" ")];
    expect(parsePages({ pages: [{ ...PAGES[1], tags }] })[0]?.tags).toEqual(tags);
  });

  it("reads nothing out of anything else", () => {
    for (const raw of [null, undefined, "x", [], { pages: {} }, {}]) expect(parsePages(raw)).toEqual([]);
  });
});
