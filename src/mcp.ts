import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { FastsiteClient, FastsiteError } from "./api.js";
import { API_KEYS_PAGE, loadSettings } from "./config.js";
import { STACKS, fixPlan } from "./fixplan.js";
import { launchPrompt } from "./launchprompt.js";
import { PLANS, SETUP_TYPES, addSite, checkSite, launchCheck, listSites, purgeCache, siteStatus } from "./ops.js";
import { VERSION } from "./version.js";

const KEY_NOTE =
  `Needs a fast.site API key (the site owner creates one in the fast.site dashboard at ${API_KEYS_PAGE} and runs \`fastsite login\`); ` +
  "without one the tool says so.";
const DNS_NOTE =
  "fast.site cannot change DNS: the site owner makes DNS changes themselves at their domain registrar or DNS provider.";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

async function run(fn: (client: FastsiteClient) => Promise<string>): Promise<ToolResult> {
  try {
    const client = new FastsiteClient(await loadSettings());
    return { content: [{ type: "text", text: await fn(client) }] };
  } catch (err) {
    const text =
      err instanceof FastsiteError ? err.message : "Something went wrong talking to fast.site. Please try again.";
    return { content: [{ type: "text", text }], isError: true };
  }
}

export function buildServer(): McpServer {
  const server = new McpServer({ name: "fastsite", version: VERSION });
  const domainArg = z
    .string()
    .describe("The website's domain, like example.com. A full URL is accepted; https:// and www. are removed.");

  server.registerTool(
    "check_site",
    {
      title: "Check a website's speed",
      description:
        "Runs a Google PageSpeed lab scan of any public website on fast.site's hosted API and returns speed, SEO, " +
        "accessibility and best-practice scores for mobile and desktop, plus the main things slowing the page down. " +
        "No account or API key needed. Takes up to a minute. Limited to about 5 new scans per 10 minutes per network, " +
        "so do not call it repeatedly for the same site.",
      inputSchema: { url: z.string().describe("The page to scan, like https://example.com.") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ url }) => run((c) => checkSite(c, url)),
  );

  server.registerTool(
    "launch_check",
    {
      title: "Check a site is ready to launch",
      description:
        "Checks whether a public website is ready for search engines and AI assistants: secure connection (HTTPS), " +
        "content readable without JavaScript, page title, description, link preview, sitemap, robots.txt, whether AI crawlers are allowed, " +
        "a real 404 for missing pages, no 'noindex', and no exposed secret keys in the page. " +
        "It reads the site the way a crawler without JavaScript does, so a site that builds its content in the browser may show little text. " +
        "For a site hosted on Lovable: Lovable may serve verified search and AI crawlers a pre-rendered version that this check does not see, " +
        "so a readable_without_js failure there needs a second look before telling the owner it is a problem. " +
        "Returns a short report: failures and warnings first, each with a plain fix, then what passed. " +
        "No account or API key needed. Rate-limited, so do not call it repeatedly for the same site.",
      inputSchema: {
        url: z.string().describe("The site to check: a URL like https://example.com or a bare domain like example.com."),
        recheck: z
          .boolean()
          .optional()
          .describe("Results are kept for an hour. Set true only after the site was changed and republished, to run the check again."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ url, recheck }) => run((c) => launchCheck(c, url, recheck === true)),
  );

  server.registerTool(
    "fix_plan",
    {
      title: "Plan code fixes for a website",
      description:
        "Runs the speed scan and the launch check for a public URL and returns a numbered list of code changes, most important first " +
        "(exposed secret keys, then pages hidden from or unreadable by search engines, then titles, link previews and sitemap, then speed). " +
        "Each step says what is wrong, where it usually lives for the given stack, and what to change. " +
        "Pass the stack: detect it from the repository (package.json dependencies: next -> nextjs; @tanstack/react-start -> tanstack-start; " +
        "@sveltejs/kit -> sveltekit; astro -> astro; vite with react -> react-vite; plain .html files and no framework -> static-html; otherwise other). " +
        "The steps are suggestions: show them to the user and change code only with their consent. " +
        "Sends only the URL to fast.site's API, nothing from the codebase. No account or API key needed. Takes up to two minutes; " +
        "both checks are rate-limited, so do not call it repeatedly for the same site.",
      inputSchema: {
        url: z.string().describe("The site to check: a URL like https://example.com or a bare domain like example.com."),
        stack: z
          .enum(STACKS)
          .optional()
          .describe("The site's framework, detected from the repository. Default other."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ url, stack }) => run((c) => fixPlan(c, url, stack ?? "other")),
  );

  const launchUrlArg = z
    .string()
    .optional()
    .describe(
      "The site's address, like https://mysite.com or mysite.com. It replaces https://www.example.com in the first line. Leave it out to keep the placeholder.",
    );
  const LAUNCH_PROMPT_DESCRIPTION =
    "Returns a ready-made message for the site owner to paste into an AI site builder such as Lovable or Bolt, " +
    "so the builder prepares the site for launch. It covers titles, link previews, sitemap and robots.txt, real links, images, " +
    "the 404 page and exposed secret keys. When you are working in the site's code yourself, fix_plan is the better tool. " +
    "No account, API key or network call needed.";

  server.registerTool(
    "launch_prompt",
    {
      title: "Launch prompt for an AI site builder",
      description: LAUNCH_PROMPT_DESCRIPTION,
      inputSchema: { url: launchUrlArg },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ url }): ToolResult => {
      try {
        return { content: [{ type: "text", text: launchPrompt(url) }] };
      } catch (err) {
        const text = err instanceof FastsiteError ? err.message : "Could not build the launch prompt.";
        return { content: [{ type: "text", text }], isError: true };
      }
    },
  );

  server.registerPrompt(
    "launch_prompt",
    {
      title: "Launch prompt for an AI site builder",
      description:
        "A message to paste into an AI site builder such as Lovable or Bolt so it prepares the site for launch: " +
        "titles, link previews, sitemap and robots.txt, real links, images, the 404 page and exposed secret keys.",
      argsSchema: { url: launchUrlArg },
    },
    ({ url }) => {
      let text: string;
      try {
        text = launchPrompt(url);
      } catch (err) {
        throw new McpError(ErrorCode.InvalidParams, err instanceof Error ? err.message : "Invalid url.");
      }
      return {
        description: "Paste this message into the AI site builder's chat.",
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    },
  );

  server.registerTool(
    "list_sites",
    {
      title: "List fast.site sites",
      description:
        "Lists the websites in the user's fast.site account and whether each one is live, waiting for DNS, or needs attention. " +
        KEY_NOTE,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () => run((c) => listSites(c)),
  );

  server.registerTool(
    "add_site",
    {
      title: "Add a website to fast.site",
      description:
        "Adds a domain to the user's fast.site account and returns the DNS change the site owner must make to put the site behind fast.site. " +
        "The site is NOT live after this call: it goes live only after the owner changes DNS. " +
        DNS_NOTE +
        " It never charges anything or asks for a card. " +
        "FREE TRIAL: if the account can still have fast.site's free trial, the first call adds NOTHING and returns the offer instead. " +
        "Starting the trial accepts an offer for the owner, so do not decide it yourself: show the offer to the human, ask whether they want the free trial, " +
        "then call again with start_trial: true (they said yes) or no_trial: true (they said no). Never set either without the human's answer. " +
        "Without a trial (account not eligible, or no_trial) the site is connected but not sped up until a plan is paid for in the dashboard; the result says which happened. " +
        "If the domain is already in the account, it only returns the DNS steps. " +
        KEY_NOTE,
      inputSchema: {
        domain: domainArg,
        plan: z
          .enum(PLANS)
          .optional()
          .describe("Plan to note for later billing: essential, growth (default) or scale. Nothing is charged now."),
        setup: z
          .enum(SETUP_TYPES)
          .optional()
          .describe(
            "How DNS is connected: 'full' (default) moves the nameservers to fast.site; 'dns' keeps the current DNS provider and adds records.",
          ),
        start_trial: z
          .boolean()
          .default(false)
          .describe("Set true ONLY after the human said yes to the free trial offer that a previous add_site call returned."),
        no_trial: z
          .boolean()
          .default(false)
          .describe("Set true ONLY after the human said they want to add the site without the free trial."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ domain, plan, setup, start_trial, no_trial }) =>
      run(async (c) => {
        if (start_trial && no_trial) throw new FastsiteError("Set either start_trial or no_trial, not both.");
        const trial = start_trial ? true : no_trial ? false : undefined;
        return addSite(c, domain, { plan, setupType: setup, trial });
      }),
  );

  server.registerTool(
    "site_status",
    {
      title: "Check a site's DNS setup",
      description:
        "Checks whether a domain in the user's fast.site account points to fast.site yet, and says in plain words what DNS change is still missing. " +
        DNS_NOTE +
        " " +
        KEY_NOTE,
      inputSchema: { domain: domainArg },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ domain }) => run((c) => siteStatus(c, domain)),
  );

  server.registerTool(
    "purge_cache",
    {
      title: "Clear a site's fast.site cache",
      description:
        "Clears fast.site's cached copy of every page of a site in the user's account, so visitors see the latest version right after a deploy. " +
        "Safe to run; the next visits are a little slower while the cache refills. " +
        KEY_NOTE,
      inputSchema: { domain: domainArg },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ domain }) => run((c) => purgeCache(c, domain)),
  );

  return server;
}

export async function serveStdio(): Promise<void> {
  const server = buildServer();
  await server.connect(new StdioServerTransport());
}
