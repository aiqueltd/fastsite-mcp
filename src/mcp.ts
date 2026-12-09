import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { FastsiteClient, FastsiteError, NO_KEY_CODE } from "./api.js";
import { loadSettings, saveApiKey } from "./config.js";
import { type SignIn, openBrowser, startSignIn, waitForApproval } from "./connect.js";
import { STACKS, fixPlan } from "./fixplan.js";
import { launchPrompt } from "./launchprompt.js";
import { PLANS, SETUP_TYPES, addSite, checkSite, launchCheck, listSites, purgeCache, siteStatus } from "./ops.js";
import { VERSION } from "./version.js";

const KEY_NOTE =
  "Needs the user's fast.site account to be connected (the connect_account tool, or `fastsite login` on the command line); " +
  "without it the tool says so.";
const DNS_NOTE =
  "fast.site cannot change DNS: the site owner makes DNS changes themselves at their domain registrar or DNS provider.";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

// The browser sign-in this server is waiting on, if any. One at a time: a
// second connect_account call reports this one instead of starting another.
let pendingSignIn: SignIn | undefined;
// How the last sign-in ended, when it did not connect; told once.
let lastSignInProblem: string | undefined;

function pendingText(s: SignIn): string {
  const minutes = Math.max(1, Math.round((s.expiresAt - Date.now()) / 60_000));
  return (
    `A sign-in is waiting for the user's approval. Show the user this link and code:\n\n` +
    `Link: ${s.verificationUrl}\nCode: ${s.userCode}\n\n` +
    "Nothing is connected until the user opens the link, checks that the page shows the same code, and approves it in the browser. " +
    `The link expires in about ${minutes} minute${minutes === 1 ? "" : "s"}.`
  );
}

function noKeyText(): string {
  if (pendingSignIn && Date.now() < pendingSignIn.expiresAt) {
    return "No fast.site account is connected yet. " + pendingText(pendingSignIn);
  }
  const problem = lastSignInProblem ? lastSignInProblem + " " : "";
  lastSignInProblem = undefined;
  return (
    problem +
    "No fast.site account is connected. Call the connect_account tool to sign in through the browser " +
    "(on the command line: `fastsite login`), or set FASTSITE_API_KEY."
  );
}

async function run(fn: (client: FastsiteClient) => Promise<string>): Promise<ToolResult> {
  try {
    const client = new FastsiteClient(await loadSettings());
    return { content: [{ type: "text", text: await fn(client) }] };
  } catch (err) {
    const text =
      err instanceof FastsiteError
        ? err.code === NO_KEY_CODE
          ? noKeyText()
          : err.message
        : "Something went wrong talking to fast.site. Please try again.";
    return { content: [{ type: "text", text }], isError: true };
  }
}

async function connectAccount(reconnect: boolean): Promise<string> {
  if (pendingSignIn && Date.now() < pendingSignIn.expiresAt) {
    return "A sign-in was already started; no new one was made. " + pendingText(pendingSignIn);
  }
  const settings = await loadSettings();
  if (process.env.FASTSITE_API_KEY?.trim()) {
    return (
      "This server uses the API key in the FASTSITE_API_KEY environment variable, so a browser sign-in would not change anything. " +
      "To use a different account, the user changes or removes FASTSITE_API_KEY in the MCP server settings."
    );
  }
  if (settings.apiKey && !reconnect) {
    return (
      "A fast.site account is already connected (a saved API key). The account tools use it. " +
      "If it stopped working or the user wants another account, call connect_account again with reconnect: true."
    );
  }

  const client = new FastsiteClient({ apiUrl: settings.apiUrl });
  const signIn = await startSignIn(client, settings.apiUrl);
  pendingSignIn = signIn;
  lastSignInProblem = undefined;
  const opened = await openBrowser(signIn.verificationUrl);

  // Wait in the background; account tools keep saying "not connected" until
  // the key is saved. The key goes only to the config file, never into a reply.
  void waitForApproval(client, signIn, { keepAlive: false })
    .then(async (key) => {
      await saveApiKey(key);
    })
    .catch((err: unknown) => {
      lastSignInProblem =
        err instanceof FastsiteError ? err.message : "The sign-in did not finish.";
    })
    .finally(() => {
      if (pendingSignIn === signIn) pendingSignIn = undefined;
    });

  return (
    (opened
      ? "Opened the fast.site sign-in page in the user's browser. "
      : "Could not open a browser on this machine, so the user needs to open the link themselves (any device works). ") +
    pendingText(signIn) +
    " After the user approves, the account tools (list_sites, add_site, site_status, purge_cache) work; call one to check."
  );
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

  // Prompts. Clients that list MCP prompts show them as slash commands
  // (Claude Code: /mcp__fastsite__check and so on). Each one is a short
  // request that names the tool to use; the names follow the CLI commands.
  const said = (v: string | undefined): string | undefined => {
    const t = (v ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    return t === "" ? undefined : t;
  };
  const SITE = "this project's live site (if the project does not show its public address, ask me for it in one line)";
  const DOMAIN_ASK = "If I have not named a domain, list my sites and ask me which one.";
  const urlPromptArg = z.string().optional().describe("The site's address, like https://mysite.com or mysite.com.");
  const domainPromptArg = z.string().optional().describe("The site's domain, like mysite.com.");
  const userMessage = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] });

  server.registerPrompt(
    "check",
    {
      title: "Speed check",
      description: "Speed, SEO and accessibility scores for a website, and what slows it down. No account needed.",
      argsSchema: { url: urlPromptArg },
    },
    ({ url }) =>
      userMessage(
        `Check the speed of ${said(url) ?? SITE} with the fastsite check_site tool. ` +
          "Give me the scores and the three changes that would help most, in plain words.",
      ),
  );

  server.registerPrompt(
    "launch_check",
    {
      title: "Launch check",
      description: "Is the site ready for search engines and AI assistants? Failures first, each with a fix. No account needed.",
      argsSchema: { url: urlPromptArg },
    },
    ({ url }) =>
      userMessage(
        `Run the fastsite launch_check tool on ${said(url) ?? SITE}. ` +
          "Show me what failed and what to do about each point, then what passed in one line.",
      ),
  );

  server.registerPrompt(
    "fix_plan",
    {
      title: "Fix plan",
      description: "Both checks, turned into an ordered list of code changes for this project. No account needed.",
      argsSchema: { url: urlPromptArg },
    },
    ({ url }) =>
      userMessage(
        `Make a fix plan for ${said(url) ?? SITE} with the fastsite fix_plan tool. ` +
          "Detect the stack from this project first. Show me the plan and wait for my go-ahead before you change any file.",
      ),
  );

  server.registerPrompt(
    "launch_prompt",
    {
      title: "Launch prompt for an AI site builder",
      description:
        "A message to copy into an AI site builder such as Lovable or Bolt so it prepares the site for launch. " +
        "It is shown for you to copy, not carried out here.",
      argsSchema: { url: launchUrlArg },
    },
    ({ url }) => {
      let text: string;
      try {
        text = launchPrompt(url);
      } catch (err) {
        throw new McpError(ErrorCode.InvalidParams, err instanceof Error ? err.message : "Invalid url.");
      }
      const filled = said(url) !== undefined;
      return userMessage(
        "Show me the message below in one code block, word for word, so I can copy it into my AI site builder (Lovable, Bolt or similar). " +
          "Do not carry it out yourself, do not change any file and do not ask me anything. " +
          (filled
            ? ""
            : "Its first line holds the placeholder address https://www.example.com: after the code block, tell me in one line to replace it with my own address. ") +
          "\n\n" +
          text,
      );
    },
  );

  server.registerPrompt(
    "login",
    {
      title: "Connect your fast.site account",
      description: "Sign in to fast.site through the browser so the account commands work.",
    },
    () =>
      userMessage(
        "Connect my fast.site account with the fastsite connect_account tool. Show me the link and the code it returns.",
      ),
  );

  server.registerPrompt(
    "sites",
    { title: "Your sites", description: "The sites in your fast.site account and whether each one is live." },
    () => userMessage("List my fast.site sites with the fastsite list_sites tool."),
  );

  server.registerPrompt(
    "add",
    {
      title: "Add a site",
      description: "Add a domain to your fast.site account and get the DNS change to make.",
      argsSchema: { domain: domainPromptArg },
    },
    ({ domain }) =>
      userMessage(
        (said(domain)
          ? `Add ${said(domain)} to my fast.site account with the fastsite add_site tool. `
          : "I want to add a site to my fast.site account with the fastsite add_site tool. Ask me for the domain in one line first. ") +
          "If it answers with a free trial offer, show me the offer and ask before you choose. Then show me the DNS change I need to make.",
      ),
  );

  server.registerPrompt(
    "status",
    {
      title: "Site status",
      description: "Does the domain point to fast.site yet, and what is still missing?",
      argsSchema: { domain: domainPromptArg },
    },
    ({ domain }) =>
      userMessage(
        said(domain)
          ? `Check ${said(domain)} with the fastsite site_status tool and tell me what is still missing, if anything.`
          : `Check a site of mine with the fastsite site_status tool and tell me what is still missing, if anything. ${DOMAIN_ASK}`,
      ),
  );

  server.registerPrompt(
    "purge",
    {
      title: "Clear the cache",
      description: "Clear fast.site's cached copy of a site so visitors see the latest version.",
      argsSchema: { domain: domainPromptArg },
    },
    ({ domain }) =>
      userMessage(
        said(domain)
          ? `Clear the fast.site cache for ${said(domain)} with the fastsite purge_cache tool.`
          : `Clear the fast.site cache for a site of mine with the fastsite purge_cache tool. ${DOMAIN_ASK}`,
      ),
  );

  server.registerTool(
    "connect_account",
    {
      title: "Connect a fast.site account",
      description:
        "Connects this server to the user's fast.site account through a browser sign-in, so the account tools can be used. " +
        "It opens the fast.site dashboard in the user's browser when it can and returns a link and a short code. " +
        "Show the link and the code to the user: nothing is connected until the user approves the request in the browser while signed in to fast.site. " +
        "Then the server finishes the connection on its own (within 10 minutes) and saves the key on this machine; it never returns the key. " +
        "Only call it when the user wants to use their fast.site account.",
      inputSchema: {
        reconnect: z
          .boolean()
          .default(false)
          .describe("Set true to sign in again even though an account is already connected, for example when the saved key stopped working."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ reconnect }) => run(() => connectAccount(reconnect)),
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
