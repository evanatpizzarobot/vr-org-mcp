/**
 * Reads /api/pages: VR.org's guides, games, products, events and CES booths.
 *
 * search_vr_news downloads the whole list and matches the keywords here, on the
 * machine this server runs on. The query itself is never sent to VR.org.
 */
import { cleanText, vrOrgPath } from "./explainers.js";
import type { SiteDoc, SiteKind } from "./rank.js";

const KINDS: ReadonlySet<string> = new Set<SiteKind>(["guide", "game", "app", "headset", "glasses", "mod", "gear", "event", "booth"]);
// Generous next to the real list (about 800 pages, up to 36 keywords each, and
// one keyword entry of 575 characters on the CES page), tight enough that a
// corrupt response cannot take over memory. A cut keyword is a page not found.
const MAX_PAGES = 5000;
const MAX_TEXT = 4000;
const MAX_TAGS = 500;

/** The usable entries of `{ pages: [...] }`. Bad entries are dropped one by one. */
export function parsePages(raw: unknown): SiteDoc[] {
  const rows = raw !== null && typeof raw === "object" ? (raw as { pages?: unknown }).pages : null;
  if (!Array.isArray(rows)) return [];
  const out: SiteDoc[] = [];
  for (const row of rows.slice(0, MAX_PAGES)) {
    if (row === null || typeof row !== "object") continue;
    const entry = row as Record<string, unknown>;
    const title = cleanText(entry.title, MAX_TEXT);
    const href = vrOrgPath(null, entry.href);
    if (typeof entry.kind !== "string" || !KINDS.has(entry.kind) || !title || !href) continue;
    const tags = Array.isArray(entry.tags) ? entry.tags.slice(0, MAX_TAGS).flatMap((t) => cleanText(t, MAX_TEXT) ?? []) : [];
    out.push({
      kind: entry.kind as SiteKind,
      title,
      href,
      tags,
      snippet: cleanText(entry.snippet, MAX_TEXT),
      sub: cleanText(entry.sub, MAX_TEXT) ?? undefined,
    });
  }
  return out;
}
