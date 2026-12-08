import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { FastsiteClient, FastsiteError } from "../api.js";
import { buildFixPlan, fixPlan } from "../fixplan.js";
import { fastsiteMention, mentionReasons, parseMs } from "../mention.js";
import type { PageAnalyzeResponse } from "../ops.js";
import { MIXED_LAUNCH, MockApi, SAMPLE_SCAN } from "./mock-server.js";

let api: MockApi;
const client = () => new FastsiteClient({ apiUrl: api.url });

before(async () => {
  api = await new MockApi().start();
});
after(() => api.stop());
beforeEach(() => api.reset());

/** Step titles in the order they appear. */
const stepTitles = (out: string) => [...out.matchAll(/^(\d+)\. (.+)$/gm)].map((m) => m[2]!);

/** The text of step n (1-based). */
function step(out: string, n: number): string {
  const start = out.indexOf(`\n${n}. `);
  assert.ok(start >= 0, `step ${n} missing`);
  const rest = out.slice(start + 1);
  const end = rest.search(/\n\n/);
  return end < 0 ? rest : rest.slice(0, end);
}

describe("fix_plan", () => {
  it("orders a mixed result: secrets, then hidden, then titles and sitemap, then speed", async () => {
    api.launchBody = MIXED_LAUNCH;
    const out = await fixPlan(client(), "example.com", "react-vite");
    // Both public endpoints, no key sent.
    assert.deepEqual(api.seen.map((s) => s.path).sort(), ["/speed/launch-check", "/speed/page-analyze"]);
    assert.ok(api.seen.every((s) => s.auth === undefined));

    assert.match(out, /^Fix plan for https:\/\/www\.example\.com\/ \(stack: react-vite\): \d+ changes to make, most important first\. Speed score: mobile 62\/100, desktop 90\/100\./);
    const titles = stepTitles(out);
    assert.equal(titles[0], "Secret keys are exposed in the public code");
    const idx = (t: string) => titles.findIndex((x) => x.startsWith(t));
    // Tier 1: hidden or unreadable (fails before warns).
    assert.equal(idx("Search engines see an empty page"), 1);
    assert.equal(idx("The page asks search engines to hide it"), 2);
    assert.equal(idx("The page title is a placeholder"), 3);
    // Tier 2 before speed.
    assert.ok(idx("The page title is a placeholder") < idx("The site has no sitemap"));
    assert.ok(idx("The site has no sitemap") < idx("The server is slow to answer"));
    assert.ok(idx("Image elements do not have") > idx("The page title is a placeholder"));
    assert.ok(idx("Image elements do not have") < idx("The server is slow to answer"));
    assert.ok(idx("The server is slow to answer") < idx("The main image is large"));
    // The meta-description audit is covered by the launch check, so it is not repeated.
    assert.doesNotMatch(out, /Document does not have a meta description/);
    // Nothing that could not be checked is dropped.
    assert.match(out, /Could not check: Missing pages could not be tested \(The test page timed out\)\./);

    // The secret step: what the API said, the fix server-side, revoke and replace.
    const secret = step(out, 1);
    assert.match(secret, /Stripe secret key \(sk_liv…\) in index-3f9a\.js/);
    assert.match(secret, /`VITE_` prefix/);
    assert.match(secret, /revoke the key at the provider and create a new one/);
    assert.doesNotMatch(out, /sk_live_|sk_liv[A-Za-z0-9]/, "never more of the key than the API returned");

    // Stack-specific locations.
    assert.match(out, /Where \(react-vite\): `index\.html` at the project root/);
    assert.match(out, /`public\/sitemap\.xml`/);
    assert.match(out, /Sitemap: https:\/\/www\.example\.com\/sitemap\.xml/);

    assert.match(out, /confirm with the site owner before changing code/);
    assert.equal(out.match(/fast\.site can handle/g)?.length, 1);
    assert.match(out, /After changing and redeploying, run launch_check with recheck: true\.$/);
    // fix_plan is for an assistant working in the code: no launch_prompt pointer.
    assert.doesNotMatch(out, /launch_prompt/);
  });

  it("uses Next.js locations for the nextjs stack", async () => {
    api.launchBody = MIXED_LAUNCH;
    const out = await fixPlan(client(), "https://example.com", "nextjs");
    assert.match(step(out, 1), /`NEXT_PUBLIC_` prefix/);
    assert.match(step(out, 1), /Route Handler \(`app\/api\/\.\.\.\/route\.ts`\)/);
    assert.match(out, /Where \(nextjs\): the `metadata` export in `app\/layout\.tsx`/);
    assert.match(out, /`app\/sitemap\.ts`/);
    assert.match(out, /next\/image/);
    assert.doesNotMatch(out, /Where \(nextjs\): `index\.html`/);
  });

  it("builds the plan from the speed scan when the launch check answers 404", async () => {
    api.launchCheckDeployed = false;
    const out = await fixPlan(client(), "https://example.com", "react-vite");
    assert.match(out, /^Fix plan for https:\/\/example\.com/);
    assert.match(out, /Missing: the launch check \(This check is not available on this server yet.*\)\. This plan is built from the speed scan only\./);
    // Without the launch check the Lighthouse description finding is kept.
    assert.match(out, /Document does not have a meta description/);
    assert.match(out, /The main image is large/);
    assert.doesNotMatch(out, /Secret keys/);
    assert.match(out, /run launch_check with recheck: true\.$/);
  });

  it("builds the plan from the launch check when the speed scan fails", async () => {
    api.override = (r) => (r.path === "/speed/page-analyze" ? { status: 429, body: { error: "slow down", retry_after: 300 } } : undefined);
    api.launchBody = MIXED_LAUNCH;
    const out = await fixPlan(client(), "example.com", "other");
    assert.match(out, /Missing: the speed scan \(Too many requests.*\)\. This plan is built from the launch check only\./);
    assert.doesNotMatch(out, /fast\.site can handle/);
    assert.equal(stepTitles(out)[0], "Secret keys are exposed in the public code");
  });

  it("fails with both reasons when neither check runs", async () => {
    api.launchCheckDeployed = false;
    api.override = (r) => (r.path === "/speed/page-analyze" ? { status: 503, body: { error: "busy" } } : undefined);
    await assert.rejects(fixPlan(client(), "example.com"), (err: unknown) => {
      assert.ok(err instanceof FastsiteError);
      assert.match(err.message, /Neither check could run\. Speed scan: Busy\. Launch check: This check is not available/);
      return true;
    });
  });

  it("rejects an unknown stack", async () => {
    await assert.rejects(fixPlan(client(), "example.com", "rails" as never), /stack must be one of/);
  });

  it("keeps findings it has no entry for, with a generic step", () => {
    const out = buildFixPlan({
      url: "https://example.com",
      stack: "astro",
      launch: {
        ...MIXED_LAUNCH,
        checks: [{ id: "brand_new_check", status: "warn", title: "Something new", detail: "A new finding.", fix: "Do the new thing." }],
      } as any,
      speed: {
        success: true,
        domain: "https://example.com",
        already_on_fast_site: false,
        mobile: {
          ...(SAMPLE_SCAN.mobile as any),
          time_to_first_byte: "Root document took 20 ms",
          seo_findings: [{ id: "new-audit", title: "A new Lighthouse audit failed" }],
          diagnosis: { blockers: [{ kind: "new_kind", metric: "lcp", value: 3000 }] },
        },
        desktop: null,
      },
    });
    assert.match(out, /Something new[\s\S]*Change: Do the new thing\./);
    assert.match(out, /A new Lighthouse audit failed[\s\S]*Lighthouse audit `new-audit`/);
    assert.match(out, /Speed issue: new kind[\s\S]*LCP 3\.0 s/);
    assert.doesNotMatch(out, /fast\.site can handle/);
  });
});

describe("fast.site mention rule", () => {
  const scan = (mobile: Record<string, unknown>): PageAnalyzeResponse => ({
    success: true,
    domain: "https://example.com",
    already_on_fast_site: false,
    mobile: { performance_score: 80, accessibility_score: 90, best_practices_score: 90, seo_score: 70, ...mobile } as any,
    desktop: null,
  });

  it("parses Lighthouse time strings", () => {
    assert.equal(parseMs("Root document took 1,230 ms"), 1230);
    assert.equal(parseMs("1.2 s"), 1200);
    assert.equal(parseMs("Root document took 0 ms"), 0);
    assert.equal(parseMs(undefined), undefined);
  });

  it("says nothing for a result with only SEO findings", () => {
    const s = scan({
      time_to_first_byte: "Root document took 40 ms",
      seo_findings: [{ id: "document-title", title: "Document doesn't have a `<title>` element" }],
      diagnosis: { blockers: [{ kind: "heavy_scripts", metric: "tbt", value: 900 }] },
    });
    assert.deepEqual(mentionReasons(s), []);
    assert.equal(fastsiteMention(s), undefined);
  });

  it("adds exactly one line for a slow server", () => {
    const s = scan({ time_to_first_byte: "Root document took 1,450 ms" });
    assert.deepEqual(mentionReasons(s), ["slow_server"]);
    const line = fastsiteMention(s)!;
    assert.ok(!line.includes("\n"));
    assert.match(line, /^fast\.site can handle this one without code changes \(caching pages on servers close to your visitors\)\. It needs your domain pointed at it: add_site\.$/);
  });

  it("counts slow real-visitor data and large images, still in one line", () => {
    const s = scan({
      time_to_first_byte: "Root document took 30 ms",
      field: { ttfb_p75_ms: 1900 },
      diagnosis: { blockers: [{ kind: "large_image", metric: "lcp", value: 5000 }] },
    });
    assert.deepEqual(mentionReasons(s), ["slow_server", "large_image"]);
    assert.equal(fastsiteMention(s)!.split("\n").length, 1);
    assert.match(fastsiteMention(s)!, /these without code changes.*WebP, on plans with image optimization/);
  });

  it("says nothing for a site already on fast.site or with no scan", () => {
    assert.equal(fastsiteMention({ success: true, domain: "x", already_on_fast_site: true }), undefined);
    assert.equal(fastsiteMention(undefined), undefined);
  });
});
