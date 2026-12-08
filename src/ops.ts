// The operations shared by the CLI and the MCP server. Each returns
// plain text for a person (or an AI agent relaying to one) to read, and
// throws FastsiteError with a plain sentence when something goes wrong.

import { FastsiteClient, FastsiteError, NO_KEY_MESSAGE } from "./api.js";
import { LAUNCH_PROMPT_POINTER } from "./launchprompt.js";
import { fastsiteMention } from "./mention.js";

// ---- Response shapes of the fast.site API ----

export interface Blocker {
  kind: string;
  metric: string;
  value: number;
  sources?: string[];
}
export interface FieldData {
  ttfb_p75_ms?: number | null;
  lcp_p75_ms?: number | null;
}
export interface DeviceResult {
  performance_score: number;
  accessibility_score: number;
  best_practices_score: number;
  seo_score: number;
  first_contentful_paint?: string;
  largest_contentful_paint?: string;
  total_blocking_time?: string;
  cumulative_layout_shift?: string;
  time_to_first_byte?: string;
  seo_findings?: { id: string; title: string }[];
  diagnosis?: { blockers?: Blocker[] } | null;
  field?: FieldData | null;
  origin_field?: FieldData | null;
  is_cdn_cached?: boolean;
}
export interface PageAnalyzeResponse {
  success: boolean;
  domain: string;
  already_on_fast_site: boolean;
  current_score?: number;
  desktop?: DeviceResult | null;
  mobile?: DeviceResult | null;
}

export interface DomainSummary {
  id: string;
  domain_name: string;
  status: string;
  setup_type: string;
  nameserver1?: string;
  nameserver2?: string;
  is_cached?: boolean;
  cache_status?: string;
  dns_misconfigured_since?: string | null;
  billing?: { state: string; days_remaining?: number } | null;
}
export interface AllDomainsResponse {
  domains: DomainSummary[];
}

export interface CheckDomainResponse {
  id: string;
  domain: string;
  detected_ip: string;
  status: string;
  nameservers?: string[] | null;
  registrar?: string;
  platform_detected?: { platform: string; confidence: number } | null;
}

export interface FreeTrial {
  id: string;
  domain_id: string;
  domain_name: string;
  plan: string;
  status: string; // pending | active | expired | converted
  starts_at: string | null;
  ends_at: string | null;
  cache_status: string;
  can_manage: boolean;
}
export interface TrialsListResponse {
  trials: FreeTrial[];
  eligible: boolean;
  trial_days: number;
}
export interface TrialResponse {
  trial: FreeTrial;
}

// GET /speed/launch-check
export type LaunchStatus = "pass" | "warn" | "fail" | "unknown";
export interface LaunchCheckItem {
  id: string;
  status: LaunchStatus;
  title: string;
  detail: string;
  fix: string;
}
export interface LaunchCheckResponse {
  success: boolean;
  url: string;
  final_url: string;
  checked_at: string;
  cached: boolean;
  summary: { pass: number; warn: number; fail: number; unknown: number };
  checks: LaunchCheckItem[];
}

export interface SetupInstructionsResponse {
  domain: string;
  setup_type: string;
  nameserver1?: string;
  nameserver2?: string;
  cname_target?: string;
  verification_txt?: string;
  instructions: string;
  records?: { type: string; name: string; value: string }[];
}

export interface VerifyDomainResponse {
  domain: string;
  setup_type: string;
  verified: boolean;
  txt_verified?: boolean;
  a_record_verified?: boolean;
  cname_verified?: boolean;
  aaaa_conflict?: boolean;
  www_verified?: boolean;
  cloudflare_proxy?: boolean;
  origin_hidden?: boolean;
  ns_verified?: boolean;
  speed_boost_off?: boolean;
  expected_ns?: string[];
  actual_ns?: string[];
  message: string;
}

export interface VerifyNSResponse {
  verified: boolean;
  expected_ns: string[];
  actual_ns: string[] | null;
  registrar: string;
  message: string;
}

export interface PurgeResponse {
  status: string;
  results?: { region: string; status: string }[] | null;
}

export const PLANS = ["essential", "growth", "scale"] as const;
export type Plan = (typeof PLANS)[number];
export const SETUP_TYPES = ["full", "dns"] as const;
export type SetupType = (typeof SETUP_TYPES)[number];

// ---- Helpers ----

/** Same normalisation the API applies (scheme and leading "www." removed), plus path and case. */
export function normalizeDomain(input: string): string {
  let d = input.trim().toLowerCase();
  d = d.replace(/^https?:\/\//, "");
  d = d.replace(/[/?#].*$/, "");
  d = d.replace(/:\d+$/, "");
  d = d.replace(/^www\./, "");
  d = d.replace(/\.$/, "");
  if (!/^(?=.{1,253}$)([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(d)) {
    throw new FastsiteError(`"${input}" does not look like a domain name. Use a name like example.com.`);
  }
  return d;
}

export const BLOCKERS: Record<string, string> = {
  popup: "A popup or modal is the biggest thing on screen when the page loads",
  cookie_banner: "The cookie or consent banner is the biggest thing drawn on load",
  late_render: "The main content arrives but is drawn late (slider, animation or script)",
  late_discovery: "The main image is requested late (CSS background, script or lazy-loading)",
  large_image: "The main image is large and slow to download",
  heavy_scripts: "Scripts keep the browser busy",
  layout_shift: "Content moves around while the page loads",
  render_blocking: "Stylesheets or scripts from other sites hold up the first paint",
};

function blockerLine(b: Blocker): string {
  const what = BLOCKERS[b.kind] ?? b.kind.replace(/_/g, " ");
  const metric = b.metric?.toUpperCase();
  const value = b.metric === "cls" ? (b.value / 1000).toFixed(2) : `${(b.value / 1000).toFixed(1)} s`;
  const sources = b.sources?.length ? ` Cause: ${b.sources.slice(0, 3).join(", ")}.` : "";
  return `- ${what} (${metric} ${value}).${sources}`;
}

function rating(score: number): string {
  if (score >= 90) return "good";
  if (score >= 50) return "needs work";
  return "poor";
}

function deviceBlock(label: string, r: DeviceResult): string[] {
  const lines = [
    `${label}: speed ${r.performance_score}/100 (${rating(r.performance_score)}), SEO ${r.seo_score}/100, accessibility ${r.accessibility_score}/100, best practices ${r.best_practices_score}/100`,
  ];
  const metrics = [
    r.largest_contentful_paint && `main content shows at ${r.largest_contentful_paint}`,
    r.first_contentful_paint && `first paint ${r.first_contentful_paint}`,
    r.time_to_first_byte && `server answers in ${r.time_to_first_byte.replace(/^root document took\s*/i, "")}`,
    r.total_blocking_time && `blocking time ${r.total_blocking_time}`,
    r.cumulative_layout_shift && `layout shift ${r.cumulative_layout_shift}`,
  ].filter(Boolean);
  if (metrics.length) lines.push(`  ${metrics.join(", ")}`);
  return lines;
}

// ---- Operations ----

/** GET /speed/page-analyze: the public speed scan, raw. */
export async function fetchSpeedScan(client: FastsiteClient, url: string): Promise<PageAnalyzeResponse> {
  const target = url.trim();
  if (!target) throw new FastsiteError("Give a website address to check, like https://example.com.");
  return client.request<PageAnalyzeResponse>("/speed/page-analyze", {
    query: { url: target },
    auth: false,
    timeoutMs: 120_000,
  });
}

export async function checkSite(client: FastsiteClient, url: string): Promise<string> {
  const target = url.trim();
  const res = await fetchSpeedScan(client, target);
  if (res.already_on_fast_site) {
    return `${target} is already on fast.site, so the public scan does not run for it. Use site_status to see its setup.`;
  }
  const lines: string[] = [`Speed check for ${res.domain} (Google PageSpeed lab test, run by fast.site):`];
  if (res.mobile) lines.push(...deviceBlock("Mobile", res.mobile));
  if (res.desktop) lines.push(...deviceBlock("Desktop", res.desktop));

  const primary = res.mobile ?? res.desktop;
  const blockers = primary?.diagnosis?.blockers ?? [];
  if (blockers.length) {
    lines.push("", "What holds the score down" + (res.mobile ? " (mobile)" : "") + ":");
    lines.push(...blockers.slice(0, 5).map(blockerLine));
  }
  const findings = primary?.seo_findings ?? [];
  if (findings.length) {
    lines.push("", "Findability (SEO) issues:");
    lines.push(...findings.slice(0, 5).map((f) => `- ${f.title}`));
    if (findings.length > 5) lines.push(`- and ${findings.length - 5} more`);
  }
  const mention = fastsiteMention(res);
  if (mention) lines.push("", mention);
  return lines.join("\n");
}

function describeDomain(d: DomainSummary): string {
  const parts: string[] = [];
  switch (d.status) {
    case "active":
      parts.push("live on fast.site");
      break;
    case "pending":
      parts.push(d.dns_misconfigured_since ? "DNS no longer points to fast.site" : "waiting for DNS to point to fast.site");
      break;
    case "moved":
      parts.push("DNS was moved away from fast.site");
      break;
    case "suspended":
      parts.push("suspended");
      break;
    default:
      parts.push(d.status || "unknown status");
  }
  const billing = d.billing?.state;
  if (billing === "degraded" || billing === "grace") {
    parts.push("online without fast.site caching until payment is set up in the dashboard");
  } else if (billing === "stopped") {
    parts.push("not served: payment is needed in the dashboard");
  } else if (d.status === "active" && d.cache_status === "proxy_off") {
    parts.push("caching is switched off");
  }
  return `${d.domain_name}: ${parts.join("; ")}`;
}

export async function listSites(client: FastsiteClient): Promise<string> {
  const res = await client.request<AllDomainsResponse>("/domains/all");
  const domains = res?.domains ?? [];
  if (!domains.length) return "Your fast.site account has no sites yet. Add one with add_site (CLI: fastsite add <domain>).";
  return [`Your fast.site sites (${domains.length}):`, ...domains.map((d) => "- " + describeDomain(d))].join("\n");
}

function setupSteps(s: SetupInstructionsResponse, registrar?: string): string[] {
  const where = registrar ? `at ${registrar} (where the domain's DNS is managed today)` : "at the registrar or DNS provider where the domain's DNS is managed";
  if (s.setup_type === "dns" && s.records?.length) {
    return [
      `The site owner must add these DNS records ${where}:`,
      ...s.records.map((r) => `- ${r.type} record on ${r.name}: ${r.value}`),
      `Then delete any other A or AAAA records on ${s.domain} and www. On Cloudflare, set them to "DNS only" (grey cloud).`,
    ];
  }
  if (s.nameserver1 && s.nameserver2) {
    return [
      `The site owner must change the domain's nameservers ${where} to:`,
      `- ${s.nameserver1}`,
      `- ${s.nameserver2}`,
      "Remove any other nameservers. fast.site copied the domain's existing DNS records (including email records) when it was added.",
    ];
  }
  return [s.instructions];
}

export interface AddOptions {
  plan?: Plan;
  setupType?: SetupType;
  /**
   * The site owner's answer to the free-trial offer: true = start it,
   * false = add without it, undefined = not asked yet. On an eligible account
   * an undefined answer adds nothing and returns the question instead.
   */
  trial?: boolean;
}

/** Platforms POST /subscriptions/trials accepts. */
const TRIAL_PLATFORMS = new Set(["wordpress", "shopify", "static-spa", "laravel", "shopware", "magento", "drupal", "unknown"]);

/** Refusals that mean "this account or domain cannot have a trial", as the dashboard groups them. */
const TRIAL_REFUSALS: Record<string, string> = {
  TRIAL_ALREADY_USED: "this account has already used its free trial",
  TRIAL_NOT_ELIGIBLE: "this account is not eligible for a free trial",
  TRIAL_DISABLED: "fast.site is not offering free trials right now",
  DOMAIN_ALREADY_PAID: "this domain was paid for before, so it cannot have a free trial",
};

function noTrialLine(why: string): string {
  return `No trial (${why}): the site will be connected but not sped up until a plan is paid for in the dashboard. No payment was taken.`;
}

type TrialOffer =
  | { kind: "eligible"; days: number }
  | { kind: "none"; reason: string };

/** Asks the API whether this account may start a free trial (GET /subscriptions/trials). */
async function trialOffer(client: FastsiteClient): Promise<TrialOffer> {
  try {
    const res = await client.request<TrialsListResponse>("/subscriptions/trials");
    if (res?.eligible === true && typeof res.trial_days === "number" && res.trial_days > 0) {
      return { kind: "eligible", days: res.trial_days };
    }
    return { kind: "none", reason: "this account is not eligible for a free trial (it has had a trial or a paid plan before)" };
  } catch (err) {
    if (!(err instanceof FastsiteError)) throw err;
    if (err.code === "TRIAL_DISABLED" || err.status === 404) {
      return { kind: "none", reason: TRIAL_REFUSALS.TRIAL_DISABLED! };
    }
    if (err.status === 401) throw err;
    return { kind: "none", reason: `fast.site could not say whether a free trial is available (${err.message.replace(/\.$/, "")})` };
  }
}

function trialStartedLine(t: FreeTrial, days: number): string {
  if (t.status === "active" && t.ends_at) {
    return `${days}-day free trial started, no card needed, ends on ${t.ends_at.slice(0, 10)} (UTC).`;
  }
  // POST /subscriptions/trials returns a "pending" trial with no dates: the
  // clock starts only once DNS, the certificate and the origin are ready.
  return (
    `Free trial reserved, no card needed. Its ${days} days start when the site goes live on fast.site (after the DNS change below); ` +
    "fast.site sets the end date then. Nothing is charged when it ends unless a plan is chosen in the dashboard."
  );
}

export async function addSite(client: FastsiteClient, input: string, opts: AddOptions = {}): Promise<string> {
  const domain = normalizeDomain(input);
  if (!client.hasKey) throw new FastsiteError(NO_KEY_MESSAGE);
  const plan: Plan = opts.plan ?? "growth";
  const lines: string[] = [];

  let preview: CheckDomainResponse | undefined;
  let alreadyInAccount = false;
  try {
    preview = await client.request<CheckDomainResponse>("/domains/check-domain", {
      method: "POST",
      body: { domain },
      timeoutMs: 90_000,
    });
  } catch (err) {
    if (err instanceof FastsiteError && err.code === "DOMAIN_ALREADY_EXISTS") alreadyInAccount = true;
    else throw err;
  }

  if (alreadyInAccount) {
    lines.push(`${domain} is already in your fast.site account, so nothing new was created.`);
  } else {
    const offer = await trialOffer(client);
    let trial: FreeTrial | undefined;
    let billingLine: string;

    if (offer.kind === "eligible" && opts.trial === undefined) {
      // Starting a trial accepts an offer on the owner's behalf: ask first.
      return [
        `Nothing was added yet. This fast.site account can start a free ${offer.days}-day trial for ${domain}: no card needed, and the site is sped up during the trial.`,
        `The ${offer.days} days start when the site goes live on fast.site (after the owner changes DNS). When the trial ends, caching stops unless a plan is chosen and paid for in the dashboard; the site itself stays online.`,
        "",
        "Ask the site owner which they want, then call add_site again with:",
        `- start_trial: true to add ${domain} and start the free trial (CLI: fastsite add ${domain} --trial)`,
        `- no_trial: true to add ${domain} without the trial; it is then connected but not sped up until a plan is paid for (CLI: fastsite add ${domain} --no-trial)`,
      ].join("\n");
    }

    if (offer.kind === "eligible" && opts.trial === true) {
      const body: Record<string, unknown> = { pending_domain: domain, plan, billing_interval: "monthly" };
      const platform = preview?.platform_detected?.platform;
      if (platform && TRIAL_PLATFORMS.has(platform)) body.platform = platform;
      try {
        trial = (
          await client.request<TrialResponse>("/subscriptions/trials", { method: "POST", body, timeoutMs: 90_000 })
        ).trial;
      } catch (err) {
        const reason = err instanceof FastsiteError && err.code ? TRIAL_REFUSALS[err.code] : undefined;
        if (!reason) throw err;
        // The API rolls back the domain row it created for a refused trial.
        return [
          `The free trial could not be started: ${reason}. Nothing was added.`,
          `To add ${domain} without a trial, call add_site again with no_trial: true (CLI: fastsite add ${domain} --no-trial).`,
        ].join("\n");
      }
      if (!trial?.domain_id) throw new FastsiteError("fast.site answered the free-trial request in an unexpected way. Check the dashboard before trying again.");
      if (opts.setupType && opts.setupType !== "full") {
        // The trial call has no setup_type field; the dashboard switches it afterwards.
        await client.request(`/domains/${encodeURIComponent(trial.domain_id)}/setup-type`, {
          method: "PATCH",
          body: { setup_type: opts.setupType },
        });
      }
      lines.push(`Added ${domain} to your fast.site account (plan: ${trial.plan || plan}). It is NOT live yet.`);
      billingLine = trialStartedLine(trial, offer.days);
    } else {
      const body: Record<string, unknown> = { domain, plan, billing_interval: "monthly" };
      if (opts.setupType) body.setup_type = opts.setupType;
      const created = await client.request<CheckDomainResponse>("/domains/create", {
        method: "POST",
        body,
        timeoutMs: 90_000,
      });
      if (created.status === "active") {
        return `${domain} is already live on fast.site. Nothing to change.`;
      }
      lines.push(`Added ${domain} to your fast.site account (plan picked: ${plan}). It is NOT live yet.`);
      billingLine = noTrialLine(
        offer.kind === "eligible"
          ? "not started, as the owner chose"
          : opts.trial === true
            ? `the free trial could not be started: ${offer.reason}`
            : offer.reason,
      );
    }
    lines.push(billingLine);
    if (!preview?.detected_ip) {
      lines.push(
        `Note: fast.site found no server address for ${domain}. Make sure the site is published and connected to this domain at your host (for example Lovable, Bolt or Vercel) first.`,
      );
    }
  }

  const steps = await client.request<SetupInstructionsResponse>("/domains/setup-instructions", { query: { domain } });
  lines.push("", ...setupSteps(steps, preview?.registrar));
  lines.push(
    "",
    "fast.site cannot make this DNS change; only the site owner can, at their registrar. Changes usually take minutes, sometimes up to 24-48 hours.",
    `Check progress with site_status (CLI: fastsite status ${domain}).`,
  );
  return lines.join("\n");
}

export async function siteStatus(client: FastsiteClient, input: string): Promise<string> {
  const domain = normalizeDomain(input);
  const all = await client.request<AllDomainsResponse>("/domains/all");
  const site = (all?.domains ?? []).find((d) => d.domain_name === domain);
  if (!site) {
    return `${domain} is not in your fast.site account. Add it with add_site (CLI: fastsite add ${domain}).`;
  }

  const v = await client.request<VerifyDomainResponse>("/domains/verify", { query: { domain }, timeoutMs: 60_000 });
  const lines: string[] = [];

  if (v.verified) {
    lines.push(`Yes: DNS for ${domain} points to fast.site.`);
    const billing = site.billing?.state;
    if (billing === "degraded" || billing === "grace") {
      lines.push("The site is online without fast.site caching until payment is set up in the fast.site dashboard.");
    } else if (billing === "stopped") {
      lines.push("fast.site has stopped serving it until payment is set up in the dashboard.");
    } else if (v.speed_boost_off) {
      lines.push("Caching (Speed Boost) is switched off for it in the dashboard, so it is not sped up yet.");
    } else {
      lines.push("fast.site is serving it.");
    }
    return lines.join("\n");
  }

  lines.push(`Not yet: DNS for ${domain} does not point to fast.site.`);
  if (v.setup_type === "dns") {
    const missing: string[] = [];
    if (!v.txt_verified) missing.push("the TXT verification record");
    if (!v.cname_verified && !v.a_record_verified) missing.push(`the CNAME (or ALIAS) record on ${domain}`);
    if (v.aaaa_conflict) missing.push(`removing the AAAA (IPv6) records on ${domain}`);
    if (v.cloudflare_proxy) missing.push('turning off the Cloudflare proxy ("DNS only", grey cloud)');
    if (missing.length) lines.push(`Still missing: ${missing.join("; ")}.`);
    if (v.message) lines.push(`fast.site says: ${v.message}`);
    try {
      const steps = await client.request<SetupInstructionsResponse>("/domains/setup-instructions", { query: { domain } });
      lines.push("", ...setupSteps(steps));
    } catch {
      // The status answer above is still useful without the steps.
    }
  } else {
    let registrar = "";
    let actual = v.actual_ns ?? [];
    try {
      const ns = await client.request<VerifyNSResponse>("/domains/verify-ns", { query: { domain } });
      registrar = ns.registrar;
      actual = ns.actual_ns ?? actual;
    } catch {
      // verify already gave the nameservers; the provider name is a nicety.
    }
    const expected = (v.expected_ns ?? [site.nameserver1, site.nameserver2]).filter(Boolean) as string[];
    lines.push(
      actual.length
        ? `Its nameservers are still ${actual.join(", ")}${registrar ? ` (${registrar})` : ""}.`
        : "No nameservers were found for it yet.",
    );
    if (expected.length) {
      lines.push(
        `The site owner must change them${registrar ? ` at ${registrar}` : " at their registrar"} to: ${expected.join(", ")}.`,
      );
    }
  }
  lines.push("DNS changes can take up to 24-48 hours to show. Run site_status again later to check.");
  return lines.join("\n");
}

export async function purgeCache(client: FastsiteClient, input: string): Promise<string> {
  const domain = normalizeDomain(input);
  let res: PurgeResponse;
  try {
    res = await client.request<PurgeResponse>("/vcs/my/cache/purge-domain", {
      method: "POST",
      body: { domain_name: domain },
      timeoutMs: 60_000,
    });
  } catch (err) {
    // The API answers a purge with a server error for a site that is not live
    // yet, and for a domain it does not know. Say what is true instead.
    if (!(err instanceof FastsiteError) || (err.status ?? 0) < 500) throw err;
    const all = await client.request<AllDomainsResponse>("/domains/all").catch(() => null);
    if (!all) throw err;
    const site = (all.domains ?? []).find((d) => d.domain_name === domain);
    if (!site) return `${domain} is not in your fast.site account. Add it with add_site (CLI: fastsite add ${domain}).`;
    if (site.status === "active") throw err;
    return `Nothing to clear: ${domain} is not live on fast.site yet, so there is no cached copy. Check with site_status (CLI: fastsite status ${domain}).`;
  }
  const results = res?.results ?? [];
  const failed = results.filter((r) => r.status !== "ok" && r.status !== "success");
  switch (res?.status) {
    case "completed":
      return `Cleared the fast.site cache for ${domain}. Visitors get fresh pages from now on.`;
    case "partial":
      return `Cleared the fast.site cache for ${domain} in most regions, but not in: ${failed.map((r) => r.region).join(", ") || "some regions"}. Run it again in a minute.`;
    default:
      return `fast.site could not clear the cache for ${domain} right now. Please try again in a minute.`;
  }
}

export const LAUNCH_CHECK_UNAVAILABLE =
  "This check is not available on this server yet. fast.site has not switched on the launch check here; try again later, or use check_site for a speed scan meanwhile.";

function launchLine(c: LaunchCheckItem): string {
  const detail = c.detail?.trim() ? ` ${c.detail.trim()}` : "";
  const fix = c.fix?.trim() ? `\n  Fix: ${c.fix.trim()}` : "";
  return `- ${c.title.trim().replace(/[.!?]$/, "")}.${detail}${fix}`;
}

/** GET /speed/launch-check, raw. A 404 means the endpoint is not deployed on this server. */
export async function fetchLaunchCheck(client: FastsiteClient, url: string, recheck = false): Promise<LaunchCheckResponse> {
  const target = url.trim();
  if (!target) throw new FastsiteError("Give a website address to check, like https://example.com.");
  try {
    return await client.request<LaunchCheckResponse>("/speed/launch-check", {
      // Results are kept for an hour; refresh=1 asks for a new run after the owner changed the site.
      query: recheck ? { url: target, refresh: "1" } : { url: target },
      auth: false,
      timeoutMs: 120_000,
    });
  } catch (err) {
    if (err instanceof FastsiteError && err.status === 404) throw new FastsiteError(LAUNCH_CHECK_UNAVAILABLE, 404, err.code);
    throw err;
  }
}

export async function launchCheck(client: FastsiteClient, url: string, recheck = false): Promise<string> {
  const target = url.trim();
  const res = await fetchLaunchCheck(client, target, recheck);
  const checks = res?.checks ?? [];
  const s = res?.summary ?? { pass: 0, warn: 0, fail: 0, unknown: 0 };
  const site = res?.final_url || res?.url || target;
  const counts = [`${s.fail} to fix`, `${s.warn} to look at`, `${s.pass} fine`];
  if (s.unknown) counts.push(`${s.unknown} could not be checked`);
  const lines = [`Launch check for ${site}: ${counts.join(", ")}.`];
  if (res?.cached && res.checked_at) lines.push(`(Saved result from ${res.checked_at}; fast.site reuses recent results.)`);

  const by = (st: LaunchStatus) => checks.filter((c) => c.status === st);
  const fails = by("fail");
  const warns = by("warn");
  const unknown = by("unknown");
  const passed = by("pass");
  if (fails.length) lines.push("", "Must fix:", ...fails.map(launchLine));
  if (warns.length) lines.push("", "Worth fixing:", ...warns.map(launchLine));
  if (unknown.length) lines.push("", "Could not check:", ...unknown.map(launchLine));
  if (passed.length) lines.push("", `Passed: ${passed.map((c) => c.title.replace(/\.$/, "")).join("; ")}.`);
  // One pointer line, only when there is something to fix. Separate from the fast.site mention rule.
  if (fails.length || warns.length) lines.push("", LAUNCH_PROMPT_POINTER);
  return lines.join("\n");
}
