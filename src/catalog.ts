// Lookups over three VR.org lists: the release tracker, the game library and the
// VR mods page. They answer get_vr_release_dates, find_vr_game and get_vr_mods.
//
// Pure on purpose. The site and the npm package (vr-org-mcp, src/catalog.ts)
// carry the same file apart from the import line below, so both answer alike.
// Change them together: mcp/catalog.test.ts compares them.

import { searchDocs } from "./search.js";

export interface ReleaseRow {
  name: string;
  /** headset, glasses, game or accessory */
  category: string;
  /** confirmed, expected, rumored or released */
  status: string;
  /** The date in words, as precise as the source is and no more. */
  date: string;
  /** YYYY-MM-DD, only when the maker gave an exact day. */
  exact_date: string | null;
  /** Set when that day is an event and not the day it goes on sale. */
  event: string | null;
  platforms: string[];
  price: string | null;
  summary: string;
  official_url: string | null;
  url: string;
  last_checked: string;
}

export interface GameRow {
  name: string;
  also_known_as: string | null;
  studio: string;
  headsets: string[];
  release: string;
  /** Set only for a flat game that needs a fan-made mod. */
  safety_warning: string | null;
  about: string | null;
  store_pages: { store: string; url: string }[];
  guide: string | null;
  stories: { title: string; date: string; url: string }[];
  url: string;
  last_checked: string;
}

export interface ModRow {
  /** First, so nobody reads how to get a mod before the warning. */
  safety_warning: string;
  name: string;
  game: string | null;
  runs_on: string;
  difficulty: string;
  made_by: string;
  summary: string;
  what_you_need: string;
  good_to_know: string;
  version: string | null;
  version_date: string | null;
  /** Our page with the steps. It opens with the warning and links to the official download. */
  how_to_install: string;
  url: string;
  last_checked: string;
}

export type CatalogMatch = "all" | "name" | "all_terms" | "partial" | "description" | "none";

function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

interface Pickable {
  /** Everything this can be called. */
  names: string[];
  /** Short facts a question may mention, such as its headsets. A question that is one of them lists every row that has it. */
  facts: string[];
  /** Its description, searched last. */
  text: string;
}

/**
 * The rows a question is about, best first. A name typed in full wins alone,
 * so "Into the Radius 2" never brings its first part along. Otherwise every
 * word has to appear in the name or the facts, failing that at least half of
 * them in the name, and failing that every word in the description. `filler`
 * is what every row has in common ("mod").
 */
export function pick<T>(rows: readonly T[], query: string, read: (row: T) => Pickable, filler: readonly string[]): { rows: T[]; match: CatalogMatch } {
  const skip = new Set(filler);
  const whole = fold(query);
  if (!whole) return { rows: [...rows], match: "all" };

  const words = whole.split(" ").filter((w) => !skip.has(w)).join(" ");
  for (const phrase of new Set([whole, words])) {
    if (phrase.length < 2) continue;
    const rank = (row: T) =>
      Math.min(...read(row).names.map((n) => {
        const name = fold(n);
        return name === phrase ? 0 : name.startsWith(`${phrase} `) ? 1 : ` ${name} `.includes(` ${phrase} `) ? 2 : 3;
      }));
    // Nothing but filler ("mod") is a name only when it is the whole name.
    const worst = words ? 2 : 0;
    const hits = rows.map((row) => ({ row, r: rank(row) })).filter((h) => h.r <= worst).sort((x, y) => x.r - y.r).map((h) => h.row);
    const fact = rows.filter((row) => !hits.includes(row) && read(row).facts.some((f) => fold(f) === phrase));
    if (hits.length > 0) return { rows: [...hits, ...fact], match: "name" };
    if (fact.length > 0) return { rows: fact, match: "all_terms" };
  }
  if (!words) return { rows: [...rows], match: "all" };

  const docs = rows.map((row) => ({ row, title: read(row).names.join(" "), snippet: read(row).facts.join(" ") }));
  const full = searchDocs(docs, words);
  if (full.match === "latest") return { rows: [...rows], match: "all" };
  if (full.match === "all_terms") return { rows: full.items.map((d) => d.row), match: "all_terms" };
  const close = searchDocs(docs.map(({ row, title }) => ({ row, title })), words);
  if (close.items.length > 0) return { rows: close.items.map((d) => d.row), match: "partial" };
  const told = searchDocs(rows.map((row) => ({ row, title: "", snippet: read(row).text })), words);
  return told.match === "all_terms" ? { rows: told.items.map((d) => d.row), match: "description" } : { rows: [], match: "none" };
}

/** What to tell an assistant about a match that is not exact. */
const LOOSE: Partial<Record<CatalogMatch, string>> = {
  partial: "No name matched every word. These are the closest.",
  description: "No name matched. These mention it in their description.",
};

/** Today's date in Los Angeles, which is the day the tracker goes by. */
export function pacificToday(nowMs: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(nowMs);
}

const RELEASE_FILLER = "release released releases date dates coming upcoming launch launches launching out soon when is the does come will a an of for".split(" ");

/** `rows` come in the tracker's own order: what is next first, then what is out, newest first. */
export function selectReleases(rows: readonly ReleaseRow[], args: { query: string; category: string | null; includeReleased: boolean; limit: number; today: string }) {
  const inCategory = args.category ? rows.filter((r) => r.category === args.category) : rows;
  const found = pick(inCategory, args.query, (r) => ({ names: [r.name], facts: [r.category, `${r.category}s`, ...r.platforms], text: r.summary }), RELEASE_FILLER);
  // Someone who names a product wants it even when it is out already.
  const named = found.match === "name" || found.match === "partial";
  const upcoming = found.rows.filter((r) => r.status !== "released");
  const list = args.includeReleased || named || (found.rows.length > 0 && upcoming.length === 0) ? found.rows : upcoming;
  const items = list.slice(0, args.limit).map((r) => ({
    ...r,
    ...(r.status !== "released" && r.exact_date !== null && r.exact_date < args.today
      ? { note: "This date has passed, and VR.org has not confirmed that it came out." }
      : {}),
  }));
  const hint =
    list.length === 0
      ? "Not in VR.org's release tracker. That does not mean it has no date. Try fewer words, include_released, or search_vr_news."
      : (LOOSE[found.match] ?? null);
  return { count: items.length, total: list.length, match: found.match, ...(hint ? { hint } : {}), releases: items };
}

const GAME_FILLER = "game games vr is the on play can i a an of for does".split(" ");
const HEADSETS: [RegExp, string][] = [
  [/^(meta |oculus )?quest( ?(2|3|3s|pro))?$/, "Quest"],
  [/^(ps ?vr ?2|playstation( vr ?2?)?|ps5)$/, "PS VR2"],
  [/^(pc ?vr|pc|steam ?vr|steam|steam frame)$/, "PC VR"],
];

/** The library's name for a headset, or null when it is none of the three. */
export function headsetName(input: string): string | null {
  const asked = fold(input);
  return HEADSETS.find(([rx]) => rx.test(asked))?.[1] ?? null;
}

export function selectGames(rows: readonly GameRow[], args: { query: string; headset: string | null; limit: number }) {
  const read = (g: GameRow) => ({ names: g.also_known_as ? [g.name, g.also_known_as] : [g.name], facts: [g.studio, ...g.headsets], text: g.about ?? "" });
  const onHeadset = args.headset ? rows.filter((g) => g.headsets.includes(args.headset as string)) : rows;
  let found = pick(onHeadset, args.query, read, GAME_FILLER);
  let other: GameRow | undefined;
  if (args.headset && found.match !== "name" && found.match !== "all") {
    // The game itself, on other headsets, beats a similar name on this one.
    const anywhere = pick(rows, args.query, read, GAME_FILLER);
    if (anywhere.match === "name") {
      found = anywhere;
      other = anywhere.rows[0];
    }
  }
  const items = found.rows.slice(0, args.limit);
  const hint = other
    ? `VR.org's library lists ${other.name} only for ${other.headsets.join(", ")}, not for ${args.headset}.`
    : found.match === "none"
      ? "Not in VR.org's game library, which lists games VR.org has covered or that players rate well. The game may still exist. Try get_vr_release_dates or search_vr_news."
      : (LOOSE[found.match] ?? null);
  return { count: items.length, total: found.rows.length, match: found.match, ...(hint ? { hint } : {}), games: items };
}

const MOD_FILLER = "mod mods modded modding vr game games is the a an of for in on play can i with fan made port emulator".split(" ");

export function selectMods(rows: readonly ModRow[], args: { query: string; limit: number }) {
  const found = pick(rows, args.query, (m) => ({ names: m.game ? [m.name, m.game] : [m.name], facts: [...m.runs_on.split(", "), m.made_by, m.difficulty], text: m.summary }), MOD_FILLER);
  const items = found.rows.slice(0, args.limit);
  const hint =
    found.match === "none"
      ? "VR.org lists no VR mod for that. VR.org only lists mods it has checked, so treat a mod from anywhere else with care."
      : (LOOSE[found.match] ?? null);
  return { count: items.length, total: found.rows.length, match: found.match, ...(hint ? { hint } : {}), mods: items };
}

/** The first sentence of a longer text. */
export function firstSentence(text: string): string {
  return /^[\s\S]+?[.!?](?=\s+[\p{Lu}\p{N}"$]|$)/u.exec(text.trim())?.[0] ?? text;
}

/**
 * All deals at once would pass the 50 KB limit, and the assistant would get
 * nothing. So the whole list carries one sentence per product, and one section
 * carries the full notes.
 */
export const DEALS_SHORT_NOTE = "One sentence per product. Ask for one section, such as headsets or accessories, for the full notes.";

export function shortDeals<T extends { items: { description: string | null }[] }>(sections: T[]): T[] {
  return sections.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, description: i.description ? firstSentence(i.description) : i.description })) }));
}
