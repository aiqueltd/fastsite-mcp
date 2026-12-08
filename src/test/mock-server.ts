// A local stand-in for the fast.site API on 127.0.0.1. Response bodies copy the
// shapes the real API returns, so the client is tested against them.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

/** A stand-in browser: a script that records the address it was asked to open. */
export function fakeBrowser(dir: string): { path: string; opened: () => string[] } {
  const path = join(dir, "open-browser.sh");
  const log = join(dir, "opened.txt");
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\n`);
  chmodSync(path, 0o755);
  return { path, opened: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []) };
}

export const GOOD_KEY = "fst_testkeytestkeytestkeytestkeytestkey123";

export interface Seen {
  method: string;
  path: string;
  query: Record<string, string>;
  auth?: string;
  body?: any;
}

type Reply = { status: number; body: unknown; headers?: Record<string, string> };
type Handler = (req: Seen) => Reply | undefined;

export const SAMPLE_SCAN = {
  success: true,
  domain: "https://example.com",
  already_on_fast_site: false,
  current_score: 62,
  anon_id: "00000000-0000-4000-8000-000000000000",
  mobile: {
    performance_score: 62,
    accessibility_score: 88,
    best_practices_score: 96,
    seo_score: 82,
    first_contentful_paint: "2.1 s",
    largest_contentful_paint: "4.8 s",
    total_blocking_time: "310 ms",
    cumulative_layout_shift: "0.02",
    speed_index: "3.9 s",
    time_to_first_byte: "Root document took 900 ms",
    time_to_last_byte: "1.2 s",
    seo_findings: [
      { id: "meta-description", title: "Document does not have a meta description" },
      { id: "image-alt", title: "Image elements do not have `[alt]` attributes" },
    ],
    diagnosis: {
      blockers: [{ kind: "large_image", metric: "lcp", value: 4800, sources: ["hero.png"] }],
      screenshot: "data:image/jpeg;base64,AAAA",
      viewport_width: 412,
    },
    projected_score: 91,
    projected_estimate: true,
    is_cdn_cached: false,
  },
  desktop: {
    performance_score: 90,
    accessibility_score: 88,
    best_practices_score: 96,
    seo_score: 82,
    largest_contentful_paint: "1.2 s",
    projected_score: 98,
    projected_estimate: true,
    is_cdn_cached: false,
  },
};

export const PENDING_DOMAIN = {
  id: "11111111-1111-4111-8111-111111111111",
  domain_name: "mysite.com",
  record_type: "A",
  ip: "203.0.113.10",
  origin_hidden: false,
  scheme: "https",
  nameserver1: "ada.ns.fast.site",
  nameserver2: "bob.ns.fast.site",
  status: "pending",
  proxy_only: false,
  setup_type: "full",
  ssl_mode: "full",
  regions: ["eu"],
  dns_misconfigured_since: null,
  intended_plan: "growth",
  intended_billing_interval: "monthly",
  is_cached: false,
  cache_status: "pending",
};

export const ACTIVE_DOMAIN = {
  ...PENDING_DOMAIN,
  id: "22222222-2222-4222-8222-222222222222",
  domain_name: "live.com",
  status: "active",
  is_cached: true,
  cache_status: "cached",
  billing: { state: "degraded", unpaid_since: "2026-12-01T00:00:00Z", next_state: "stopped", days_remaining: 24 },
};

export const SAMPLE_LAUNCH = {
  success: true,
  url: "https://example.com/",
  final_url: "https://www.example.com/",
  checked_at: "2026-12-07T15:00:00Z",
  cached: false,
  summary: { pass: 7, warn: 2, fail: 1, unknown: 1 },
  checks: [
    { id: "https", status: "pass", title: "The site uses a secure connection", detail: "Pages load over HTTPS.", fix: "" },
    {
      id: "readable_without_js",
      status: "fail",
      title: "Search engines see an empty page",
      detail: "Without JavaScript the page has almost no text.",
      fix: "Pre-render your pages or turn on server-side rendering in your builder.",
    },
    { id: "title", status: "pass", title: "The page has a title", detail: "Found a title.", fix: "" },
    {
      id: "description",
      status: "warn",
      title: "The description is short",
      detail: "The meta description has 40 characters.",
      fix: "Write a description of 120 to 160 characters.",
    },
    {
      id: "link_preview",
      status: "warn",
      title: "Links shared on social media have no picture",
      detail: "No og:image tag was found.",
      fix: "Add an og:image tag with a 1200x630 picture.",
    },
    { id: "sitemap", status: "pass", title: "A sitemap was found", detail: "sitemap.xml lists 12 pages.", fix: "" },
    { id: "robots", status: "pass", title: "robots.txt lets search engines in", detail: "Nothing important is blocked.", fix: "" },
    { id: "ai_crawlers_allowed", status: "pass", title: "AI assistants may read the site", detail: "GPTBot and ClaudeBot are allowed.", fix: "" },
    {
      id: "not_found_status",
      status: "unknown",
      title: "Missing pages could not be tested",
      detail: "The test page timed out.",
      fix: "Run the check again later.",
    },
    { id: "noindex", status: "pass", title: "Search engines may list the site", detail: "No noindex tag.", fix: "" },
    { id: "exposed_secrets", status: "pass", title: "No secret keys are visible in the page", detail: "None found.", fix: "" },
  ],
};

/** A launch check with a leaked key, a noindex page and the usual gaps. */
export const MIXED_LAUNCH = {
  ...SAMPLE_LAUNCH,
  summary: { pass: 4, warn: 3, fail: 3, unknown: 1 },
  checks: SAMPLE_LAUNCH.checks.map((c) => {
    switch (c.id) {
      case "title":
        return { id: "title", status: "fail", title: "The page title is a placeholder", detail: 'The homepage title is "Vite + React", a default from a starter template.', fix: "Give the homepage a <title> that names your product." };
      case "noindex":
        return { id: "noindex", status: "fail", title: "The page asks search engines to hide it", detail: "The homepage has a noindex instruction in a robots meta tag, so Google and others will not list it.", fix: "Remove the noindex instruction before launch." };
      case "exposed_secrets":
        return {
          id: "exposed_secrets",
          status: "fail",
          title: "Secret keys are exposed in the public code",
          detail: "Anyone can read these from your site: Stripe secret key (sk_liv\u2026) in index-3f9a.js.",
          fix: "Revoke these keys now, create new ones, and use them only on a server.",
        };
      case "sitemap":
        return { id: "sitemap", status: "warn", title: "The site has no sitemap", detail: "We found no sitemap at /sitemap.xml or in robots.txt.", fix: "Publish a sitemap.xml." };
      default:
        return c;
    }
  }),
};

/** How the mock's browser sign-in ends after `pollsBeforeDecision` pending polls. */
export type CliAuthOutcome = "approve" | "deny" | "expire" | "never";

export class CliAuthState {
  outcome: CliAuthOutcome = "approve";
  pollsBeforeDecision = 1;
  expiresIn = 600;
  interval = 1;
  /** Replaces verification_url in the start answer (to test URL checks). */
  verificationUrl?: string;
  starts = 0;
  polls = 0;
  deviceCode = "";
  userCode = "WXYZ-2345";
  pickedUp = false;
}

export class MockApi {
  readonly seen: Seen[] = [];
  private server: Server;
  url = "";
  /** Per-test overrides, consulted before the default routes. */
  override?: Handler;
  domains: any[] = [PENDING_DOMAIN, ACTIVE_DOMAIN];
  /** Whether the server offers free trials at all. */
  trialsEnabled = true;
  /** Whether the account may still start a trial (GET /subscriptions/trials "eligible"). */
  trialEligible = false;
  trials: any[] = [];
  launchCheckDeployed = true;
  launchBody: unknown = SAMPLE_LAUNCH;
  scanBody: unknown = SAMPLE_SCAN;
  cliAuth = new CliAuthState();

  reset() {
    this.cliAuth = new CliAuthState();
    this.launchBody = SAMPLE_LAUNCH;
    this.scanBody = SAMPLE_SCAN;
    this.seen.length = 0;
    this.override = undefined;
    this.domains = [PENDING_DOMAIN, ACTIVE_DOMAIN];
    this.trialsEnabled = true;
    this.trialEligible = false;
    this.trials = [];
    this.launchCheckDeployed = true;
  }

  constructor() {
    this.server = createServer((req, res) => void this.handle(req, res));
  }

  async start(): Promise<this> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  stop(): Promise<void> {
    return new Promise((r) => {
      this.server.close(() => r());
      this.server.closeAllConnections();
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const u = new URL(req.url ?? "/", "http://x");
    let raw = "";
    for await (const c of req) raw += c;
    const seen: Seen = {
      method: req.method ?? "GET",
      path: u.pathname,
      query: Object.fromEntries(u.searchParams),
      auth: req.headers.authorization,
      body: raw ? JSON.parse(raw) : undefined,
    };
    this.seen.push(seen);
    const reply = this.override?.(seen) ?? this.route(seen);
    res.writeHead(reply.status, { "Content-Type": "application/json", ...reply.headers });
    res.end(JSON.stringify(reply.body));
  }

  // The real API's /cli-auth shapes (internal/handlers/cli_auth_handler.go).
  private cliAuthStart(r: Seen): Reply {
    const a = this.cliAuth;
    if (!r.body?.client_name) return { status: 400, body: { error: "client_name is required", code: "CLI_AUTH_INVALID_REQUEST" } };
    a.starts++;
    a.polls = 0;
    a.pickedUp = false;
    a.deviceCode = `device-code-${a.starts}-abcdefghijklmnopqrstuvwxyz0123456789`;
    return {
      status: 200,
      body: {
        device_code: a.deviceCode,
        user_code: a.userCode,
        verification_url: a.verificationUrl ?? `${this.url}/dashboard/connect-cli?code=${a.userCode}`,
        expires_in: a.expiresIn,
        interval: a.interval,
      },
    };
  }

  private cliAuthToken(r: Seen): Reply {
    const a = this.cliAuth;
    const gone = { status: 410, body: { error: "The sign-in request expired or was already used. Start again.", code: "CLI_AUTH_EXPIRED" } };
    if (!r.body?.device_code) return { status: 400, body: { error: "device_code is required" } };
    if (r.body.device_code !== a.deviceCode || a.pickedUp) return gone;
    a.polls++;
    if (a.polls <= a.pollsBeforeDecision || a.outcome === "never") return { status: 202, body: { status: "pending" } };
    a.pickedUp = true;
    switch (a.outcome) {
      case "approve":
        return { status: 200, body: { status: "approved", api_key: GOOD_KEY } };
      case "deny":
        return { status: 403, body: { status: "denied", error: "The sign-in was denied in the dashboard.", code: "CLI_AUTH_DENIED" } };
      default:
        return gone;
    }
  }

  private route(r: Seen): Reply {
    if (r.path === "/speed/page-analyze") {
      if (!r.query.url) return { status: 400, body: { error: "url query parameter is required" } };
      return { status: 200, body: this.scanBody };
    }
    if (r.path === "/speed/launch-check") {
      // The router's plain 404 for a route that is not deployed.
      if (!this.launchCheckDeployed) return { status: 404, body: "404 page not found" };
      if (!r.query.url) return { status: 400, body: { error: "url query parameter is required" } };
      return { status: 200, body: this.launchBody };
    }
    if (r.method === "POST" && r.path === "/cli-auth/start") return this.cliAuthStart(r);
    if (r.method === "POST" && r.path === "/cli-auth/token") return this.cliAuthToken(r);
    // Everything else needs an API key.
    if (!r.auth) return { status: 401, body: { error: "missing authorization token" } };
    if (r.auth !== `Bearer ${GOOD_KEY}`) return { status: 401, body: { error: "invalid token" } };

    const domainQ = r.query.domain;
    const find = (name?: string) => this.domains.find((d) => d.domain_name === name);
    switch (`${r.method} ${r.path}`) {
      case "GET /domains/all":
        return { status: 200, body: { domains: this.domains } };
      case "POST /domains/check-domain":
        if (find(r.body?.domain))
          return {
            status: 409,
            body: { error: `domain ${r.body.domain} already exists in your account`, code: "DOMAIN_ALREADY_EXISTS" },
          };
        return {
          status: 200,
          body: {
            id: "00000000-0000-0000-0000-000000000000",
            domain: r.body.domain,
            records: [],
            detected_ip: "203.0.113.20",
            scheme: "https",
            regions: ["global"],
            status: "detected",
            nameservers: ["dns1.registrar-servers.com", "dns2.registrar-servers.com"],
            registrar: "Namecheap",
          },
        };
      case "POST /domains/create": {
        if (!r.body?.plan) return { status: 400, body: { error: "plan is required" } };
        const d = { ...PENDING_DOMAIN, id: "33333333-3333-4333-8333-333333333333", domain_name: r.body.domain };
        this.domains.push(d);
        return {
          status: 200,
          body: { id: d.id, domain: d.domain_name, records: [], detected_ip: d.ip, regions: d.regions, status: "pending" },
        };
      }
      case "GET /subscriptions/trials":
        if (!this.trialsEnabled) return { status: 404, body: { error: "TRIAL_DISABLED", code: "TRIAL_DISABLED" } };
        return { status: 200, body: { trials: this.trials, eligible: this.trialEligible, trial_days: 7 } };
      case "POST /subscriptions/trials": {
        if (!this.trialsEnabled) return { status: 404, body: { error: "TRIAL_DISABLED", code: "TRIAL_DISABLED" } };
        const b = r.body ?? {};
        if (!["essential", "growth", "scale"].includes(b.plan) || !["monthly", "yearly"].includes(b.billing_interval))
          return { status: 400, body: { error: "Key: 'CreateTrialRequest.Plan' Error:Field validation for 'Plan' failed on the 'required' tag" } };
        if (Boolean(b.pending_domain) === Boolean(b.domain_id))
          return { status: 400, body: { error: "provide exactly one of pending_domain or domain_id", code: "TRIAL_AMBIGUOUS_TARGET" } };
        if (!this.trialEligible) return { status: 409, body: { error: "TRIAL_ALREADY_USED", code: "TRIAL_ALREADY_USED" } };
        const d = { ...PENDING_DOMAIN, id: "55555555-5555-4555-8555-555555555555", domain_name: b.pending_domain, intended_plan: b.plan };
        this.domains.push(d);
        this.trialEligible = false;
        const trial = {
          id: "66666666-6666-4666-8666-666666666666",
          domain_id: d.id,
          domain_name: d.domain_name,
          plan: b.plan,
          status: "pending",
          starts_at: null,
          ends_at: null,
          cache_status: "pending",
          can_manage: true,
          scheduled_plan: null,
          usage: null,
          next_reminder_at: null,
        };
        this.trials.push(trial);
        return { status: 200, body: { trial } };
      }
      case "GET /domains/setup-instructions": {
        const d = find(domainQ);
        if (!d) return { status: 404, body: { error: `domain '${domainQ}' not found` } };
        return {
          status: 200,
          body: {
            domain: d.domain_name,
            setup_type: "full",
            nameserver1: d.nameserver1,
            nameserver2: d.nameserver2,
            instructions: `Please update your domain ${d.domain_name} nameservers to:\n1) ${d.nameserver1}\n2) ${d.nameserver2}`,
          },
        };
      }
      case "GET /domains/verify": {
        const d = find(domainQ);
        if (!d) return { status: 404, body: { error: `domain '${domainQ}' not found` } };
        const ok = d.status === "active";
        return {
          status: 200,
          body: {
            domain: d.domain_name,
            setup_type: "full",
            verified: ok,
            ns_verified: ok,
            expected_ns: [d.nameserver1, d.nameserver2],
            actual_ns: ok ? [d.nameserver1, d.nameserver2] : ["dns1.registrar-servers.com", "dns2.registrar-servers.com"],
            message: ok ? "Nameservers verified successfully! Domain is active." : "Nameservers NOT updated. Please update them.",
          },
        };
      }
      case "GET /domains/verify-ns": {
        const d = find(domainQ);
        if (!d) return { status: 404, body: { error: `Domain '${domainQ}' not found` } };
        return {
          status: 200,
          body: {
            domain: d.domain_name,
            verified: false,
            expected_ns: [d.nameserver1, d.nameserver2],
            actual_ns: ["dns1.registrar-servers.com", "dns2.registrar-servers.com"],
            registrar: "Namecheap",
            message: "Nameservers NOT updated. Please update them.",
          },
        };
      }
      case "POST /vcs/my/cache/purge-domain": {
        if (r.body?.domain_name === "someoneelse.com") return { status: 403, body: { error: "domain does not belong to you" } };
        if (find(r.body?.domain_name)?.status !== "active") return { status: 500, body: { error: "purge operation failed" } };
        return {
          status: 200,
          body: {
            id: "44444444-4444-4444-8444-444444444444",
            status: "completed",
            type: "domain",
            results: [{ region: "eu", status: "ok" }],
            purged_at: "2026-12-07T12:00:00Z",
          },
        };
      }
    }
    const setupType = /^\/domains\/([^/]+)\/setup-type$/.exec(r.path);
    if (r.method === "PATCH" && setupType) {
      const d = this.domains.find((x) => x.id === decodeURIComponent(setupType[1]!));
      if (!d) return { status: 404, body: { error: "domain not found" } };
      if (!["full", "dns"].includes(r.body?.setup_type)) return { status: 400, body: { error: "invalid setup_type" } };
      d.setup_type = r.body.setup_type;
      return { status: 200, body: { message: "setup type updated successfully" } };
    }
    return { status: 404, body: { error: "not found" } };
  }
}
