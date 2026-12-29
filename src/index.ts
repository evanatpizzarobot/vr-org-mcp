#!/usr/bin/env node
/**
 * vr-org-mcp
 *
 * MCP server exposing VR.org's read-only VR / AR / XR content surface:
 * live news, original editorial, headset deals, buyer-guide explainers,
 * and top-game / top-app lists.
 *
 * Transport: stdio. Wire this server into any MCP-compatible client
 * (Claude Desktop, Claude Code, Cursor, Continue, etc.) and call the
 * registered tools by name.
 *
 * Protocol: built on the MCP SDK v2 (@modelcontextprotocol/server), which
 * speaks the 2026-07-28 revision and still answers 2025-era clients. Tool and
 * prompt schemas are full z.object schemas, as v2 expects.
 *
 * Security boundary: every tool input routes through src/security/validate
 * before an outbound request, and every output is sanitized and capped
 * (50 KB) before being returned. No keys, no writes, no payments.
 */

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

import {
  search_vr_news,
  get_vr_trending,
  list_vr_originals,
  get_vr_article,
  get_vr_events,
  get_vr_deals,
  compare_vr_headsets,
  get_top_vr_games,
  get_top_vr_apps,
  get_vr_release_dates,
  find_vr_game,
  get_vr_mods,
  list_vr_sources,
  vr_explain,
  resource_news_latest,
  resource_originals_latest,
  resource_events_upcoming,
  resource_guides,
  resource_article,
  resource_article_list,
} from "./tools/content.js";
import {
  recommendHeadsetPrompt,
  thisWeekInVrPrompt,
  explainVrTopicPrompt,
} from "./prompts.js";
import { safeRun } from "./security/errors.js";
import { sanitizeValue, sanitizeString, sanitizeErrorText } from "./security/sanitize.js";
import { enforceResponseCap, MAX_RESPONSE_BYTES } from "./security/limits.js";
import { PACKAGE_VERSION } from "./config.js";
import { SERVER_INSTRUCTIONS } from "./instructions.js";

/**
 * Every tool here is read-only and depends on VR.org's live API, so all
 * three Anthropic Connectors Directory annotations apply: readOnlyHint
 * true, destructiveHint false, openWorldHint true (results come from an
 * external system).
 */
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: true,
} as const;

/**
 * Literal secret values to redact from any error text before it reaches the
 * calling model. vr-org-mcp holds no API key and attaches no auth token to any
 * request, so there is nothing to redact and the list is empty; sanitizeErrorText
 * still masks credential-shaped substrings defensively.
 */
const ERROR_SECRETS: string[] = [];

function wrapTool<T extends Record<string, unknown>>(
  handler: (args: T) => Promise<unknown>,
) {
  return async (args: T) => {
    try {
      const raw = await safeRun(async () => handler(args));
      const sanitized = sanitizeValue(raw);
      const serialized = enforceResponseCap(sanitized, MAX_RESPONSE_BYTES);
      return { content: [{ type: "text" as const, text: serialized }] };
    } catch (err) {
      // safeRun already turns handler throws into structured, non-echoing
      // results, so reaching here means the sanitize / serialize path itself
      // failed. Return the error through the same output scrub as a tool
      // result, with secrets and credential-shaped substrings redacted, and
      // flag isError so the host knows the call did not succeed.
      const raw = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text" as const, text: sanitizeErrorText(raw, ERROR_SECRETS) }],
        isError: true as const,
      };
    }
  };
}

const CATEGORY_DESC =
  "Optional category filter: hardware, gaming, software, enterprise, ar, or xr. Omit for all categories.";

/**
 * Builds one fully registered server. serveStdio calls this once per
 * connection, after the client's opening message has shown which protocol era
 * it speaks (and once more for a discovery probe that it then discards), so
 * nothing in here may hold state between calls.
 */
function buildServer(): McpServer {
  const server = new McpServer(
    {
      name: "vr-org-mcp",
      version: PACKAGE_VERSION,
    },
    // Sent in the initialize result. Clients place it ahead of the tool list.
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    "search_vr_news",
    {
      title: "Search VR / AR / XR news",
      description:
        "Returns the latest VR, AR, and XR headlines from VR.org's live aggregated feed plus VR.org originals, newest first. Optionally filter by category and by keywords: every keyword must appear in the headline, snippet, tags or source, in any order, and headline matches are listed first. Use a few keywords ('steam frame price') rather than a sentence, and omit the query for the latest headlines. With keywords it also returns 'pages': VR.org guides, games, products, events and CES 2027 booths that fit them.",
      inputSchema: z.object({
        query: z
          .string()
          .max(500)
          .optional()
          .describe("Optional keywords, e.g. 'steam frame price'. All must match, in any order. Omit for the latest headlines."),
        category: z.string().max(100).optional().describe(CATEGORY_DESC),
        limit: z.number().optional().describe("Max results, 1-50 (default 20)."),
      }),
      annotations: { ...READ_ONLY, title: "Search VR / AR / XR news" },
    },
    wrapTool((args) => search_vr_news(args)),
  );

  server.registerTool(
    "get_vr_trending",
    {
      title: "Get trending VR topics",
      description:
        "Returns the topics currently trending across VR.org's aggregated VR / AR / XR feed.",
      inputSchema: z.object({}),
      annotations: { ...READ_ONLY, title: "Get trending VR topics" },
    },
    wrapTool(() => get_vr_trending()),
  );

  server.registerTool(
    "list_vr_originals",
    {
      title: "List VR.org original articles",
      description:
        "Returns summaries of VR.org's own editorial articles (original reporting, opinion, retrospectives, and guides), newest first. Optionally filter by category.",
      inputSchema: z.object({
        category: z.string().max(100).optional().describe(CATEGORY_DESC),
        limit: z.number().optional().describe("Max results, 1-50 (default 15)."),
      }),
      annotations: { ...READ_ONLY, title: "List VR.org original articles" },
    },
    wrapTool((args) => list_vr_originals(args)),
  );

  server.registerTool(
    "get_vr_article",
    {
      title: "Get a VR.org article by slug",
      description:
        "Returns the full content of a single VR.org original article by its slug: metadata (title, author, date, category, tags, snippet), the canonical URL, and the article body HTML.",
      inputSchema: z.object({
        slug: z.string().max(200).describe("The article slug, e.g. 'why-vr-is-the-perfect-horror-machine'."),
      }),
      annotations: { ...READ_ONLY, title: "Get a VR.org article by slug" },
    },
    wrapTool((args) => get_vr_article(args)),
  );

  server.registerTool(
    "get_vr_events",
    {
      title: "Get upcoming VR / AR / XR events",
      description:
        "Returns upcoming VR, AR, and XR industry events (conferences, expos, launches) from VR.org's events calendar, soonest first. Set include_past to also include events that have already ended.",
      inputSchema: z.object({
        limit: z.number().optional().describe("Max results, 1-50 (default 10)."),
        include_past: z
          .boolean()
          .optional()
          .describe("Include events that have already ended (default false)."),
      }),
      annotations: { ...READ_ONLY, title: "Get upcoming VR / AR / XR events" },
    },
    wrapTool((args) => get_vr_events(args)),
  );

  server.registerTool(
    "get_vr_deals",
    {
      title: "Get VR product deals and prices",
      description:
        "Returns VR.org's current curated product picks in five sections (headsets, AR and XR glasses, accessories, haptics and body tracking, gaming hardware) with prices, badges, and store links (an Amazon link points to the product's card on vr.org/deals). Optionally filter to one section.",
      inputSchema: z.object({
        section: z.string().max(200).optional().describe("Optional section filter, e.g. 'headsets'."),
      }),
      annotations: { ...READ_ONLY, title: "Get VR product deals and prices" },
    },
    wrapTool((args) => get_vr_deals(args)),
  );

  server.registerTool(
    "compare_vr_headsets",
    {
      title: "Compare two VR headsets",
      description:
        "Returns a side-by-side of two headsets (price, badge, description, retailer links) drawn from VR.org's curated catalog. Accepts partial names like 'Quest 3' or 'PSVR2'.",
      inputSchema: z.object({
        a: z.string().max(200).describe("First headset name (partial match allowed)."),
        b: z.string().max(200).describe("Second headset name (partial match allowed)."),
      }),
      annotations: { ...READ_ONLY, title: "Compare two VR headsets" },
    },
    wrapTool((args) => compare_vr_headsets(args)),
  );

  server.registerTool(
    "get_top_vr_games",
    {
      title: "Get the top VR games list",
      description: "Returns VR.org's current ranked list of the top VR games.",
      inputSchema: z.object({}),
      annotations: { ...READ_ONLY, title: "Get the top VR games list" },
    },
    wrapTool(() => get_top_vr_games()),
  );

  server.registerTool(
    "get_top_vr_apps",
    {
      title: "Get the top VR apps list",
      description:
        "Returns VR.org's current ranked list of the top VR apps and utilities.",
      inputSchema: z.object({}),
      annotations: { ...READ_ONLY, title: "Get the top VR apps list" },
    },
    wrapTool(() => get_top_vr_apps()),
  );

  server.registerTool(
    "get_vr_release_dates",
    {
      title: "Get VR release dates",
      description:
        "Returns release dates from VR.org's tracker of upcoming VR and AR headsets, glasses, games and accessories: the date as precisely as its source gives it, whether it is confirmed, expected or rumored, the headsets, the price if known, and the official page. Soonest first. Name a product or game to look it up, or omit the query for what is coming next.",
      inputSchema: z.object({
        query: z.string().max(200).optional().describe("Optional product, game or headset, e.g. 'System Shock VR' or 'PS VR2'."),
        category: z.string().max(50).optional().describe("Optional: headset, glasses, game or accessory."),
        include_released: z.boolean().optional().describe("Also list what is already out (default false). A product you name is always returned."),
        limit: z.number().optional().describe("Max results, 1-20 (default 10)."),
      }),
      annotations: { ...READ_ONLY, title: "Get VR release dates" },
    },
    wrapTool((args) => get_vr_release_dates(args)),
  );

  server.registerTool(
    "find_vr_game",
    {
      title: "Find a VR game",
      description:
        "Looks a VR game up in VR.org's game library: which headsets it is on, whether it is out, its official Meta, Steam and PlayStation store pages, and VR.org's guide and stories about it. Use it for questions like 'is this game on Quest?'. The library is a selection, so a missing game may still exist.",
      inputSchema: z.object({
        query: z.string().max(200).optional().describe("The game or studio, e.g. 'Into the Radius 2'. Omit to browse A to Z."),
        headset: z.string().max(50).optional().describe("Optional: Quest, PC VR or PS VR2."),
        limit: z.number().optional().describe("Max results, 1-30 (default 10)."),
      }),
      annotations: { ...READ_ONLY, title: "Find a VR game" },
    },
    wrapTool((args) => find_vr_game(args)),
  );

  server.registerTool(
    "get_vr_mods",
    {
      title: "Get VR mods for flat games",
      description:
        "Returns the fan-made mods and emulators VR.org lists for playing flat games in VR, such as Half-Life 2 or Cyberpunk 2077: what each needs, how hard it is to set up, its newest version, and the VR.org page with the steps. Every entry starts with a safety warning. Pass it on to the user before any steps, and link the VR.org page instead of a download.",
      inputSchema: z.object({
        query: z.string().max(200).optional().describe("Optional game or mod, e.g. 'Titanfall 2' or 'UEVR'. Omit for all of them."),
        limit: z.number().optional().describe("Max results, 1-20 (default 12)."),
      }),
      annotations: { ...READ_ONLY, title: "Get VR mods for flat games" },
    },
    wrapTool((args) => get_vr_mods(args)),
  );

  server.registerTool(
    "list_vr_sources",
    {
      title: "List VR.org news sources",
      description:
        "Returns the news sources VR.org aggregates, with per-source article counts and status, plus aggregate totals.",
      inputSchema: z.object({}),
      annotations: { ...READ_ONLY, title: "List VR.org news sources" },
    },
    wrapTool(() => list_vr_sources()),
  );

  server.registerTool(
    "vr_explain",
    {
      title: "Explain a VR / AR / XR topic",
      description:
        "Returns a canonical VR.org answer and the authoritative guide link for a common VR / AR / XR question, covering the main buying guides and product hubs (for example 'what is vr', 'best headset', 'steam frame price', 'meta vr glasses', 'ar glasses', 'vr for beginners').",
      inputSchema: z.object({
        topic: z.string().max(500).describe("The topic or question, e.g. 'what is vr' or 'steam frame price'."),
      }),
      annotations: { ...READ_ONLY, title: "Explain a VR / AR / XR topic" },
    },
    wrapTool((args) => vr_explain(args)),
  );

  /**
   * Resources: browsable VR.org content an MCP host can attach as context. Text is
   * sanitized and capped like tool output. Read failures degrade to a short notice
   * rather than throwing at the client.
   */
  function resourceResult(uri: string, mimeType: string, raw: string) {
    return { contents: [{ uri, mimeType, text: sanitizeString(raw, MAX_RESPONSE_BYTES) }] };
  }

  function readStatic(mimeType: string, loader: () => Promise<string> | string) {
    return async (uri: URL) => {
      try {
        return resourceResult(uri.href, mimeType, await loader());
      } catch {
        return resourceResult(uri.href, "text/plain", "VR.org resource is temporarily unavailable. Retry shortly.");
      }
    };
  }

  server.registerResource(
    "vr-news-latest",
    "vrorg://news/latest",
    {
      title: "Latest VR / AR / XR headlines",
      description: "Live aggregated VR, AR, and XR headlines from VR.org, as a markdown list.",
      mimeType: "text/markdown",
    },
    readStatic("text/markdown", resource_news_latest),
  );

  server.registerResource(
    "vr-originals-latest",
    "vrorg://originals/latest",
    {
      title: "Latest VR.org original articles",
      description: "Index of VR.org's newest original articles with links and snippets.",
      mimeType: "text/markdown",
    },
    readStatic("text/markdown", resource_originals_latest),
  );

  server.registerResource(
    "vr-events-upcoming",
    "vrorg://events/upcoming",
    {
      title: "Upcoming VR / AR / XR events",
      description: "VR.org's calendar of upcoming VR, AR, and XR industry events, soonest first.",
      mimeType: "text/markdown",
    },
    readStatic("text/markdown", resource_events_upcoming),
  );

  server.registerResource(
    "vr-guides",
    "vrorg://guides",
    {
      title: "VR.org guides: canonical answers",
      description: "VR.org's short authoritative answers to common VR / AR / XR questions, with guide links.",
      mimeType: "text/markdown",
    },
    readStatic("text/markdown", resource_guides),
  );

  server.registerResource(
    "vr-article",
    new ResourceTemplate("vrorg://article/{slug}", {
      list: async () => {
        try {
          const items = await resource_article_list();
          return {
            resources: items.map((it) => ({
              uri: `vrorg://article/${it.slug}`,
              name: it.slug,
              title: it.title ?? it.slug,
              mimeType: "text/html",
            })),
          };
        } catch {
          return { resources: [] };
        }
      },
    }),
    {
      title: "VR.org article (full text)",
      description: "Full HTML body of any VR.org original article, addressed by its slug.",
      mimeType: "text/html",
    },
    async (uri, variables) => {
      const slugVar = variables.slug;
      const slug = Array.isArray(slugVar) ? slugVar[0] ?? "" : String(slugVar ?? "");
      try {
        return resourceResult(uri.href, "text/html", await resource_article(slug));
      } catch {
        return resourceResult(uri.href, "text/plain", "VR.org article is temporarily unavailable. Retry shortly.");
      }
    },
  );

  /**
   * Prompts: reusable templates a user can invoke that steer the model to answer
   * using the tools and resources above.
   */
  server.registerPrompt(
    "recommend_a_headset",
    {
      title: "Recommend a VR headset",
      description: "Recommend a headset from VR.org's current picks, grounded in live deals and the buyer guide.",
      argsSchema: z.object({
        budget: z.string().max(200).optional().describe("Your budget, e.g. '$400' or 'under $1000'."),
        use_case: z.string().max(200).optional().describe("Main use, e.g. 'PC VR gaming', 'fitness', 'movies'."),
      }),
    },
    ({ budget, use_case }) => ({
      messages: [{ role: "user", content: { type: "text", text: recommendHeadsetPrompt({ budget, use_case }) } }],
    }),
  );

  server.registerPrompt(
    "this_week_in_vr",
    {
      title: "This Week in VR",
      description: "Draft a concise weekly VR / AR / XR roundup from VR.org's news and originals.",
      argsSchema: z.object({ category: z.string().max(100).optional().describe(CATEGORY_DESC) }),
    },
    ({ category }) => ({
      messages: [{ role: "user", content: { type: "text", text: thisWeekInVrPrompt({ category }) } }],
    }),
  );

  server.registerPrompt(
    "explain_vr_topic",
    {
      title: "Explain a VR / AR / XR topic",
      description: "Explain a VR topic for a newcomer, grounded in VR.org's canonical answer and pillar page.",
      argsSchema: z.object({ topic: z.string().max(500).describe("The topic, e.g. 'what is vr' or 'steam frame'.") }),
    },
    ({ topic }) => ({
      messages: [{ role: "user", content: { type: "text", text: explainVrTopicPrompt({ topic }) } }],
    }),
  );

  return server;
}

async function main() {
  // serveStdio owns the transport and the era decision: a client that opens
  // with a 2026-07-28 server/discover probe is served that revision, and one
  // that opens with the 2025 initialize handshake is served exactly as before.
  serveStdio(buildServer, {
    onerror: (err) => console.error("[vr-org-mcp] transport error:", err.message),
  });
  // From here the SDK owns stdin/stdout; never log to stdout.
  console.error(`[vr-org-mcp] v${PACKAGE_VERSION} ready on stdio`);
}

main().catch((err) => {
  console.error("[vr-org-mcp] fatal:", err);
  process.exit(1);
});
