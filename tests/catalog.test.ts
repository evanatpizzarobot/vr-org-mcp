import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { find_vr_game, get_vr_deals, get_vr_mods, get_vr_release_dates } from "../src/tools/content.js";
import { firstSentence, headsetName } from "../src/catalog.js";
import { safeRun } from "../src/security/errors.js";
import { MAX_RESPONSE_BYTES } from "../src/security/limits.js";
import { _resetCache } from "../src/http/client.js";

// Small stand-ins for the site's three lists. The ranking itself is tested in the
// vr.org repo against the real data; both repos carry the same src/catalog.ts.
const release = (name: string, status: string, more = {}) => ({
  name, category: "game", status, date: "Spring 2027", exact_date: null, event: null, platforms: ["Quest"], price: null,
  summary: "A game.", official_url: null, url: "https://vr.org/vr-release-dates#x", last_checked: "2026-12-23", ...more,
});
const game = (name: string, headsets: string[]) => ({
  name, also_known_as: null, studio: "Studio", headsets, release: "Out now", safety_warning: null, about: "A stealth game.",
  store_pages: [], guide: null, stories: [], url: "https://vr.org/game-library#x", last_checked: "2026-12-23",
});
const LISTS: Record<string, unknown> = {
  "/api/release-dates": { last_updated: "2026-12-23", items: [release("Soon Game", "expected"), release("Smart Specs", "expected", { category: "glasses" }), release("Late Game", "expected", { exact_date: "2020-01-01" }), release("Old Game", "released")] },
  "/api/game-library": { last_updated: "2026-12-23", items: [game("Radius", ["Quest", "PC VR"]), game("Radius 2", ["PC VR"])] },
  "/api/vr-mods": { last_updated: "2026-12-21", items: [{ safety_warning: "Do your own research.", name: "Robot Game VR", game: "Robot Game", runs_on: "PC VR", difficulty: "Some setup", made_by: "Someone", summary: "A mod.", what_you_need: "The game.", good_to_know: "", version: "1.0", version_date: "2026-12-01", how_to_install: "https://vr.org/best-vr-mods#robot", url: "https://vr.org/best-vr-mods#robot", last_checked: "2026-12-21" }] },
  "/api/deals": { lastUpdated: "2026-12-23", disclosure: "d", sections: [{ id: "headsets", title: "Headsets", items: Array.from({ length: 90 }, (_, i) => ({ name: `Item ${i}`, price: "$1", description: `Good. ${"More words. ".repeat(60)}` })) }] },
};
let broken = false;

beforeEach(() => {
  broken = false;
  _resetCache();
  vi.stubGlobal("fetch", vi.fn(async (input: unknown) => {
    const body = broken ? {} : LISTS[new URL(String(input)).pathname];
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("get_vr_release_dates", () => {
  it("lists what is still to come", async () => {
    const r = await get_vr_release_dates({});
    expect(r.releases.map((x) => x.name)).toEqual(["Soon Game", "Smart Specs", "Late Game"]);
    expect(r.releases[2]).toHaveProperty("note");
  });
  it("returns a named product that is already out", async () => {
    expect((await get_vr_release_dates({ query: "old game release date" })).releases[0]?.name).toBe("Old Game");
  });
  it("filters by category and refuses an unknown one", async () => {
    expect((await get_vr_release_dates({ category: "glasses" })).count).toBe(1);
    expect(await safeRun(() => get_vr_release_dates({ category: "shoes" }))).toMatchObject({ ok: false, field: "category" });
  });
});

describe("find_vr_game", () => {
  it("does not bring the first part along", async () => {
    expect((await find_vr_game({ query: "radius 2" })).games.map((g) => g.name)).toEqual(["Radius 2"]);
  });
  it("says which headset a game is on instead of calling it missing", async () => {
    expect((await find_vr_game({ query: "radius 2", headset: "Quest 3" })).hint).toMatch(/only for PC VR/);
  });
  it("refuses an unknown headset", async () => {
    expect(await safeRun(() => find_vr_game({ headset: "toaster" }))).toMatchObject({ ok: false, field: "headset" });
    expect(headsetName("PSVR2")).toBe("PS VR2");
  });
});

describe("get_vr_mods", () => {
  it("puts the safety warning first", async () => {
    const r = await get_vr_mods({ query: "robot game vr mod" });
    expect(Object.keys(r.mods[0] ?? {})[0]).toBe("safety_warning");
  });
  it("reports a reply that is not a list instead of saying there are none", async () => {
    broken = true;
    expect(await safeRun(() => get_vr_mods({}))).toMatchObject({ ok: false, error: "upstream_error" });
  });
});

describe("get_vr_deals", () => {
  it("fits under the cap when everything is asked for", async () => {
    const r = await get_vr_deals({});
    expect(JSON.stringify(r).length).toBeLessThan(MAX_RESPONSE_BYTES);
    expect(r.sections[0]?.items[0]?.description).toBe("Good.");
    expect(r).toHaveProperty("note");
  });
  it("keeps the full notes for one section", async () => {
    expect((await get_vr_deals({ section: "headsets" })).sections[0]?.items[0]?.description).toMatch(/More words/);
  });
  it("does not stop inside a price or a web address", () => {
    expect(firstSentence("Sold by Amazon.com for $1,019.99. Then more.")).toBe("Sold by Amazon.com for $1,019.99.");
  });
});
