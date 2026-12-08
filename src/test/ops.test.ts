import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { FastsiteClient, FastsiteError } from "../api.js";
import { LAUNCH_CHECK_UNAVAILABLE, addSite, checkSite, launchCheck, listSites, normalizeDomain, purgeCache, siteStatus } from "../ops.js";
import { LAUNCH_PROMPT_POINTER } from "../launchprompt.js";
import { GOOD_KEY, MockApi, SAMPLE_LAUNCH } from "./mock-server.js";

let api: MockApi;
const client = (apiKey: string | null = GOOD_KEY) => new FastsiteClient({ apiKey: apiKey ?? undefined, apiUrl: api.url });

before(async () => {
  api = await new MockApi().start();
});
after(() => api.stop());
beforeEach(() => api.reset());

const calls = () => api.seen.map((s) => `${s.method} ${s.path}`);

async function rejectsWith(p: Promise<unknown>, re: RegExp) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof FastsiteError, "expected a FastsiteError");
    assert.match(err.message, re);
    return true;
  });
}

describe("normalizeDomain", () => {
  it("strips scheme, www, path and case", () => {
    assert.equal(normalizeDomain("https://WWW.MySite.com/about?x=1"), "mysite.com");
    assert.equal(normalizeDomain("shop.mysite.co.uk"), "shop.mysite.co.uk");
  });
  it("rejects things that are not domains", () => {
    assert.throws(() => normalizeDomain("not a domain"), FastsiteError);
    assert.throws(() => normalizeDomain("localhost"), FastsiteError);
  });
});

describe("check_site", () => {
  it("calls the public scan without a key and summarises it", async () => {
    const out = await checkSite(client(null), "https://example.com");
    const req = api.seen[0]!;
    assert.equal(req.path, "/speed/page-analyze");
    assert.equal(req.query.url, "https://example.com");
    assert.equal(req.auth, undefined, "public scan must not send the key");
    assert.match(out, /Mobile: speed 62\/100 \(needs work\), SEO 82\/100/);
    assert.match(out, /Desktop: speed 90\/100 \(good\)/);
    assert.match(out, /main image is large.*LCP 4\.8 s.*hero\.png/);
    assert.match(out, /meta description/);
    assert.match(out, /server answers in 900 ms,/);
    assert.doesNotMatch(out, /Estimate only|91\/100/, "no projected score");
    assert.equal(out.match(/fast\.site can handle/g)?.length, 1, "one fast.site line for a slow server and a large image");
    assert.doesNotMatch(out, /base64/);
  });

  it("explains a 429 with the wait time", async () => {
    api.override = () => ({
      status: 429,
      body: { error: "Too many speed tests from this IP. Please wait.", retry_after: 412 },
      headers: { "Retry-After": "412" },
    });
    await rejectsWith(checkSite(client(), "example.com"), /Too many requests.*about 7 minutes/);
  });

  it("says when the site is already on fast.site", async () => {
    api.override = () => ({ status: 200, body: { success: true, domain: "live.com", already_on_fast_site: true } });
    assert.match(await checkSite(client(), "live.com"), /already on fast\.site/);
  });
});

describe("auth", () => {
  it("tells the user to connect an account when no key is set, without calling the API", async () => {
    await rejectsWith(listSites(client(null)), /No fast\.site account is connected\. Run `fastsite login`.*connect_account/);
    await rejectsWith(addSite(client(null), "new.com"), /No fast\.site account is connected/);
    assert.equal(api.seen.length, 0);
  });

  it("maps 401 to a plain sentence", async () => {
    await rejectsWith(listSites(client("fst_wrongwrongwrongwrongwrongwrong")), /did not accept your API key/);
  });

  it("maps a 403 permission error", async () => {
    api.override = () => ({ status: 403, body: { error: "permission required", permission: "cache.manage" } });
    await rejectsWith(purgeCache(client(), "mysite.com"), /not allowed to do this \(cache\.manage\)/);
  });

  it("sends the key as a bearer token", async () => {
    await listSites(client());
    assert.equal(api.seen[0]!.auth, `Bearer ${GOOD_KEY}`);
  });
});

describe("list_sites", () => {
  it("lists sites with plain status", async () => {
    const out = await listSites(client());
    assert.match(out, /mysite\.com: waiting for DNS to point to fast\.site/);
    assert.match(out, /live\.com: live on fast\.site; online without fast\.site caching until payment/);
  });
  it("handles an empty account", async () => {
    api.domains = [];
    assert.match(await listSites(client()), /no sites yet/);
  });
});

describe("add_site", () => {
  it("not eligible: checks, creates without a trial, and says so honestly", async () => {
    const out = await addSite(client(), "https://www.newsite.com/");
    assert.deepEqual(calls(), [
      "POST /domains/check-domain",
      "GET /subscriptions/trials",
      "POST /domains/create",
      "GET /domains/setup-instructions",
    ]);
    assert.deepEqual(api.seen[0]!.body, { domain: "newsite.com" });
    assert.deepEqual(api.seen[2]!.body, { domain: "newsite.com", plan: "growth", billing_interval: "monthly" });
    assert.equal(api.seen[3]!.query.domain, "newsite.com");
    assert.match(out, /It is NOT live yet/);
    assert.match(out, /at Namecheap/);
    assert.match(out, /ada\.ns\.fast\.site/);
    assert.match(out, /only the site owner can/);
    assert.match(out, /No trial \(this account is not eligible.*\): the site will be connected but not sped up until a plan is paid for in the dashboard/);
    assert.match(out, /No payment was taken/);
    assert.doesNotMatch(out, /trial started|trial reserved/i);
    assert.doesNotMatch(out, /now live|is live on fast\.site/i);
  });

  it("trials switched off on the server: falls back to the plain add", async () => {
    api.trialsEnabled = false;
    const out = await addSite(client(), "newsite.com", { trial: true });
    assert.ok(calls().includes("POST /domains/create"));
    assert.ok(!calls().includes("POST /subscriptions/trials"));
    assert.match(out, /No trial \(the free trial could not be started: fast\.site is not offering free trials right now\)/);
  });

  it("eligible without an answer: adds nothing and asks for confirmation", async () => {
    api.trialEligible = true;
    const out = await addSite(client(), "newsite.com");
    assert.deepEqual(calls(), ["POST /domains/check-domain", "GET /subscriptions/trials"]);
    assert.ok(!api.seen.some((s) => s.method !== "GET" && s.path !== "/domains/check-domain"), "nothing may be created");
    assert.equal(api.domains.length, 2);
    assert.match(out, /^Nothing was added yet/);
    assert.match(out, /free 7-day trial for newsite\.com: no card needed/);
    assert.match(out, /Ask the site owner/);
    assert.match(out, /start_trial: true/);
    assert.match(out, /no_trial: true/);
    assert.match(out, /--trial/);
  });

  it("eligible + start_trial: starts the trial instead of the plain create", async () => {
    api.trialEligible = true;
    api.override = (r) =>
      r.path === "/domains/check-domain"
        ? {
            status: 200,
            body: {
              id: "00000000-0000-0000-0000-000000000000",
              domain: "newsite.com",
              records: [],
              detected_ip: "203.0.113.20",
              status: "detected",
              registrar: "GoDaddy",
              platform_detected: { platform: "static-spa", confidence: 80 },
            },
          }
        : undefined;
    const out = await addSite(client(), "newsite.com", { trial: true });
    assert.deepEqual(calls(), [
      "POST /domains/check-domain",
      "GET /subscriptions/trials",
      "POST /subscriptions/trials",
      "GET /domains/setup-instructions",
    ]);
    assert.deepEqual(api.seen[2]!.body, {
      pending_domain: "newsite.com",
      plan: "growth",
      billing_interval: "monthly",
      platform: "static-spa",
    });
    assert.ok(!calls().includes("POST /domains/create"));
    assert.match(out, /Added newsite\.com .*NOT live yet/);
    // The API returns a pending trial with no dates, so no end date is claimed.
    assert.match(out, /Free trial reserved, no card needed\. Its 7 days start when the site goes live/);
    assert.doesNotMatch(out, /ends on/);
    assert.doesNotMatch(out, /No trial/);
    assert.match(out, /at GoDaddy/);
  });

  it("states the end date only when the API gives one", async () => {
    api.trialEligible = true;
    api.override = (r) =>
      r.method === "POST" && r.path === "/subscriptions/trials"
        ? {
            status: 200,
            body: {
              trial: {
                id: "t1", domain_id: "d1", domain_name: "newsite.com", plan: "growth", status: "active",
                starts_at: "2026-12-07T10:00:00Z", ends_at: "2026-12-14T10:00:00Z", cache_status: "enabled", can_manage: true,
              },
            },
          }
        : r.path === "/domains/setup-instructions"
          ? { status: 200, body: { domain: "newsite.com", setup_type: "full", nameserver1: "a.ns", nameserver2: "b.ns", instructions: "" } }
          : undefined;
    const out = await addSite(client(), "newsite.com", { trial: true });
    assert.match(out, /7-day free trial started, no card needed, ends on 2026-12-14/);
  });

  it("eligible + start_trial with --setup dns switches the setup type after the trial", async () => {
    api.trialEligible = true;
    await addSite(client(), "newsite.com", { trial: true, setupType: "dns" });
    assert.ok(calls().includes("PATCH /domains/55555555-5555-4555-8555-555555555555/setup-type"));
    assert.deepEqual(api.seen.find((s) => s.method === "PATCH")!.body, { setup_type: "dns" });
  });

  it("eligible + no_trial: plain add, and says no trial was started", async () => {
    api.trialEligible = true;
    const out = await addSite(client(), "newsite.com", { trial: false });
    assert.ok(calls().includes("POST /domains/create"));
    assert.ok(!calls().includes("POST /subscriptions/trials"));
    assert.match(out, /No trial \(not started, as the owner chose\): the site will be connected but not sped up/);
  });

  it("a refused trial adds nothing and offers the no-trial path", async () => {
    api.trialEligible = true;
    api.override = (r) =>
      r.method === "POST" && r.path === "/subscriptions/trials"
        ? { status: 409, body: { error: "TRIAL_ALREADY_USED", code: "TRIAL_ALREADY_USED" } }
        : undefined;
    const out = await addSite(client(), "newsite.com", { trial: true });
    assert.match(out, /could not be started: this account has already used its free trial\. Nothing was added/);
    assert.match(out, /no_trial: true/);
    assert.ok(!calls().includes("POST /domains/create"));
  });

  it("passes plan and setup type through", async () => {
    await addSite(client(), "other.com", { plan: "scale", setupType: "dns" });
    assert.deepEqual(api.seen[2]!.body, { domain: "other.com", plan: "scale", billing_interval: "monthly", setup_type: "dns" });
  });

  it("does not create again when the domain already exists", async () => {
    const out = await addSite(client(), "mysite.com");
    assert.deepEqual(calls(), ["POST /domains/check-domain", "GET /domains/setup-instructions"]);
    assert.match(out, /already in your fast\.site account/);
    assert.match(out, /bob\.ns\.fast\.site/);
  });

  it("surfaces a validation error from the API", async () => {
    api.override = (r) =>
      r.path === "/domains/create" ? { status: 400, body: { error: "This domain is hosted on Shopify.", code: "SHOPIFY_CONFLICT" } } : undefined;
    await rejectsWith(addSite(client(), "shop.com"), /hosted on Shopify/);
  });
});

describe("launch_check", () => {
  it("calls the public endpoint and lists failures, warnings, then passes", async () => {
    const out = await launchCheck(client(null), "example.com");
    const req = api.seen[0]!;
    assert.equal(req.path, "/speed/launch-check");
    assert.equal(req.query.url, "example.com");
    assert.equal(req.auth, undefined, "public check must not send the key");
    const lines = out.split("\n");
    assert.equal(lines[0], "Launch check for https://www.example.com/: 1 to fix, 2 to look at, 7 fine, 1 could not be checked.");
    const fail = out.indexOf("Must fix:");
    const warn = out.indexOf("Worth fixing:");
    const passed = out.indexOf("Passed:");
    assert.ok(fail > 0 && warn > fail && passed > warn, "failures, then warnings, then passes");
    assert.match(out, /- Search engines see an empty page\. Without JavaScript the page has almost no text\.\n  Fix: Pre-render your pages/);
    assert.match(out, /- The description is short\. .*\n  Fix: Write a description/);
    assert.match(out, /Could not check:\n- Missing pages could not be tested/);
    assert.match(out, /Passed: The site uses a secure connection; The page has a title; .*No secret keys are visible in the page\.\n/);
    assert.doesNotMatch(out.slice(passed), /Fix:/);
  });

  it("ends with one launch_prompt pointer when there is something to fix", async () => {
    const out = await launchCheck(client(null), "example.com");
    assert.ok(out.endsWith("\n\n" + LAUNCH_PROMPT_POINTER));
    assert.equal(out.split("launch_prompt").length, 2, "exactly one pointer line");
    assert.doesNotMatch(out, /fast\.site can handle/, "the fast.site mention rule is separate");

    api.launchBody = {
      ...SAMPLE_LAUNCH,
      summary: { pass: 1, warn: 1, fail: 0, unknown: 0 },
      checks: SAMPLE_LAUNCH.checks.slice(0, 2).map((c, i) => ({ ...c, status: i === 0 ? "pass" : "warn" })),
    };
    assert.ok((await launchCheck(client(null), "example.com", true)).endsWith(LAUNCH_PROMPT_POINTER), "a warning alone is enough");
  });

  it("has no pointer when nothing needs fixing", async () => {
    api.launchBody = {
      ...SAMPLE_LAUNCH,
      summary: { pass: 10, warn: 0, fail: 0, unknown: 1 },
      checks: SAMPLE_LAUNCH.checks.map((c) => (c.status === "unknown" ? c : { ...c, status: "pass" })),
    };
    const out = await launchCheck(client(null), "example.com");
    assert.match(out, /: 0 to fix, 0 to look at, 10 fine, 1 could not be checked\./);
    assert.doesNotMatch(out, /launch_prompt|Lovable|Bolt/);
  });

  it("says the check is not on this server yet when the route is missing", async () => {
    api.launchCheckDeployed = false;
    await rejectsWith(launchCheck(client(null), "https://example.com"), /not available on this server yet/);
    assert.match(LAUNCH_CHECK_UNAVAILABLE, /^This check is not available on this server yet/);
  });

  it("explains a 429 with the wait time", async () => {
    api.override = (r) =>
      r.path === "/speed/launch-check"
        ? { status: 429, body: { error: "Too many checks from this IP. Please wait.", retry_after: 30 }, headers: { "Retry-After": "30" } }
        : undefined;
    await rejectsWith(launchCheck(client(null), "example.com"), /Too many requests.*about 30 seconds/);
  });

  it("passes a 400 invalid-URL message through", async () => {
    api.override = (r) =>
      r.path === "/speed/launch-check" ? { status: 400, body: { error: "url must be a public website address" } } : undefined;
    await rejectsWith(launchCheck(client(null), "http://10.0.0.1"), /Url must be a public website address\./);
  });
});

describe("site_status", () => {
  it("explains what is missing for a pending domain", async () => {
    const out = await siteStatus(client(), "mysite.com");
    assert.match(out, /Not yet/);
    assert.match(out, /still dns1\.registrar-servers\.com, dns2\.registrar-servers\.com \(Namecheap\)/);
    assert.match(out, /change them at Namecheap to: ada\.ns\.fast\.site, bob\.ns\.fast\.site/);
  });
  it("reports a live domain and its billing state", async () => {
    const out = await siteStatus(client(), "live.com");
    assert.match(out, /Yes: DNS for live\.com points to fast\.site/);
    assert.match(out, /without fast\.site caching/);
  });
  it("says when the domain is not in the account", async () => {
    assert.match(await siteStatus(client(), "unknown.com"), /not in your fast\.site account/);
  });
});

describe("purge_cache", () => {
  it("purges a domain", async () => {
    const out = await purgeCache(client(), "live.com");
    assert.deepEqual(api.seen[0]!.body, { domain_name: "live.com" });
    assert.match(out, /Cleared the fast\.site cache for live\.com/);
  });
  it("says there is nothing to clear for a site that is not live yet", async () => {
    assert.match(await purgeCache(client(), "mysite.com"), /Nothing to clear: mysite\.com is not live on fast\.site yet/);
  });
  it("says when the domain is not in the account", async () => {
    assert.match(await purgeCache(client(), "unknown.com"), /unknown\.com is not in your fast\.site account/);
  });
  it("maps a foreign domain to a plain sentence", async () => {
    await rejectsWith(purgeCache(client(), "someoneelse.com"), /not in your fast\.site account/);
  });
});

describe("network", () => {
  it("explains an unreachable API", async () => {
    const c = new FastsiteClient({ apiKey: GOOD_KEY, apiUrl: "http://127.0.0.1:1" });
    await rejectsWith(listSites(c), /Could not reach fast\.site/);
  });
});
