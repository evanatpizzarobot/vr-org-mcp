import { describe, it, expect } from "vitest";
import { dealCardUrl, isTrackedUrl, safeDealLinks, untagAmazonUrl, untagHtml } from "../src/affiliate.js";

// Same cases as the hosted endpoint's src/lib/mcp/affiliate.test.ts (vr.org repo).
const TAG = "vrorg00-20";
const tagged = `https://www.amazon.com/dp/B0CD1JTBSC?tag=${TAG}`;

describe("affiliate links never leave vr.org through MCP", () => {
  it("knows a tagged link from a plain one", () => {
    expect(isTrackedUrl(tagged)).toBe(true);
    expect(isTrackedUrl("https://www.amazon.com/dp/B0CD1JTBSC")).toBe(false);
    expect(isTrackedUrl("https://www.amazon.com/dp/B0CD1JTBSC?th=1")).toBe(false);
    expect(isTrackedUrl("https://amzn.to/abc123")).toBe(true);
    expect(isTrackedUrl("https://rayneo.pxf.io/c/1/2/3?u=x")).toBe(true);
    expect(isTrackedUrl("https://www.meta.com/quest/quest-3/")).toBe(false);
    expect(isTrackedUrl("not a url")).toBe(false);
  });

  it("untags an Amazon page and leaves other sites alone", () => {
    expect(untagAmazonUrl(tagged)).toBe("https://www.amazon.com/dp/B0CD1JTBSC");
    expect(untagAmazonUrl(`https://www.amazon.com/dp/X?th=1&tag=${TAG}&ascsubtag=a`)).toBe("https://www.amazon.com/dp/X?th=1");
    expect(untagAmazonUrl("https://www.meta.com/?tag=keep")).toBe("https://www.meta.com/?tag=keep");
  });

  it("strips the tag from article HTML", () => {
    const html = `<p><a href="${tagged}&amp;th=1" rel="nofollow sponsored noopener">Amazon</a> and <a href='https://amzn.to/x'>short</a> and <a href="https://www.meta.com/">Meta</a></p>`;
    const out = untagHtml(html, "https://vr.org/articles/s");
    expect(out).not.toContain(TAG);
    expect(out).toContain(`href="https://www.amazon.com/dp/B0CD1JTBSC?th=1"`);
    expect(out).toContain(`href='https://vr.org/articles/s'`);
    expect(out).toContain(`href="https://www.meta.com/"`);
  });

  it("sends a deal's Amazon link to its vr.org/deals card", () => {
    const links = safeDealLinks("Meta Quest 3 (512GB)", {
      amazon: { url: tagged, label: "Amazon" },
      direct: { url: "https://www.meta.com/quest/quest-3/", label: "Meta" },
    });
    expect(links.amazon.url).toBe("https://vr.org/deals#deal-meta-quest-3-512gb");
    expect(links.amazon.label).toBe("Amazon, through VR.org");
    expect(links.direct.url).toBe("https://www.meta.com/quest/quest-3/");
    expect(dealCardUrl("Bigscreen Beyond 2e")).toBe("https://vr.org/deals#deal-bigscreen-beyond-2e");
  });
});
