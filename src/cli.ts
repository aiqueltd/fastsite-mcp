#!/usr/bin/env node
import { FastsiteClient, FastsiteError } from "./api.js";
import { API_KEYS_PAGE, loadSettings, looksLikeApiKey, saveApiKey } from "./config.js";
import { STACKS, type Stack, fixPlan } from "./fixplan.js";
import { launchPrompt } from "./launchprompt.js";
import { PLANS, SETUP_TYPES, type Plan, type SetupType, addSite, checkSite, launchCheck, listSites, purgeCache, siteStatus } from "./ops.js";
import { VERSION } from "./version.js";

const HELP = `fastsite ${VERSION} - website speed and launch checks, and fast.site account tools

Usage:
  fastsite check <url>          Speed and SEO scan of any website (no key needed)
  fastsite launch-check <url>   Is the site ready for search engines and AI crawlers? (no key needed)
      --recheck                       Run again instead of reusing a result from the last hour
  fastsite fix-plan <url>       Both checks, turned into an ordered list of code changes (no key needed)
      --stack <name>                  ${STACKS.join("|")} (default other)
  fastsite launch-prompt [url]  A message to paste into an AI site builder (Lovable, Bolt) to prepare
                                the site for launch (no key needed, works offline)
  fastsite login [api-key]      Save your API key (or pipe it in: fastsite login < key.txt)
  fastsite sites                List the sites in your account
  fastsite add <domain>         Add a site and show the DNS change to make
      --plan essential|growth|scale   Plan to note for later billing (default growth; nothing is charged)
      --setup full|dns                full = move nameservers (default); dns = keep your DNS provider
      --trial                         Start the free trial if the account can have one (no card needed)
      --no-trial                      Add the site without the free trial
                                      Without either, an account that can have a trial is asked first
                                      and nothing is added.
  fastsite status <domain>      Does the domain point to fast.site yet? What is missing?
  fastsite purge <domain>       Clear the fast.site cache for a site
  fastsite mcp                  Run as an MCP server over stdio (for Claude Code, Cursor, ...)

Create an API key in the fast.site dashboard: ${API_KEYS_PAGE}
Environment: FASTSITE_API_KEY overrides the saved key; FASTSITE_API_URL overrides https://api.fast.site.`;

// Flags that never take a value, so `--trial mysite.com` keeps the domain positional.
const BOOLEAN_FLAGS = new Set(["trial", "no-trial", "recheck", "help", "version"]);

function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string> } {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const [name, inline] = a.slice(2).split("=", 2) as [string, string | undefined];
      if (inline !== undefined) flags[name] = inline;
      else if (BOOLEAN_FLAGS.has(name)) flags[name] = "true";
      else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) flags[name] = argv[++i]!;
      else flags[name] = "true";
    } else if (a === "-h") {
      flags.help = "true";
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function need(value: string | undefined, what: string): string {
  if (!value) throw new FastsiteError(`Missing ${what}. Run \`fastsite --help\` for usage.`);
  return value;
}

async function readSecretFromStdin(): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  // Interactive: read without echoing the key to the screen.
  process.stderr.write("Paste your fast.site API key (it will not be shown), then press Enter: ");
  return new Promise((resolve, reject) => {
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const done = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stderr.write("\n");
      if (err) reject(err);
      else resolve(value.trim());
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done();
        if (ch === "\u0003") return done(new FastsiteError("Cancelled."));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function login(keyArg: string | undefined): Promise<string> {
  const key = (keyArg ?? (await readSecretFromStdin())).trim();
  if (!looksLikeApiKey(key)) {
    throw new FastsiteError(
      `That does not look like a fast.site API key (they start with "fst_"). Create one at ${API_KEYS_PAGE}.`,
    );
  }
  const path = await saveApiKey(key);
  const lines = [`Saved your API key to ${path} (only you can read it).`];
  if (process.env.FASTSITE_API_KEY) lines.push("Note: FASTSITE_API_KEY is set in your environment and is used instead of the saved key.");
  const settings = await loadSettings();
  try {
    await new FastsiteClient({ ...settings, apiKey: key }).request("/domains/all");
    lines.push("fast.site accepted the key.");
  } catch (err) {
    lines.push(err instanceof FastsiteError ? `Warning: ${err.message}` : "Warning: could not check the key with fast.site.");
  }
  return lines.join("\n");
}

async function main(argv: string[]): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  const [cmd, arg] = positional;
  if (flags.version) {
    console.log(VERSION);
    return 0;
  }
  if (!cmd || flags.help || cmd === "help") {
    console.log(HELP);
    return 0;
  }
  if (cmd === "mcp") {
    const { serveStdio } = await import("./mcp.js");
    await serveStdio();
    return -1; // keep running until stdin closes
  }

  if (cmd === "launch-prompt") {
    console.log(launchPrompt(arg));
    return 0;
  }

  const client = new FastsiteClient(await loadSettings());
  let out: string;
  switch (cmd) {
    case "check":
      out = await checkSite(client, need(arg, "the website address to check"));
      break;
    case "launch-check":
      out = await launchCheck(client, need(arg, "the website address to check"), Boolean(flags.recheck));
      break;
    case "fix-plan": {
      const stack = (flags.stack ?? "other") as Stack;
      if (!STACKS.includes(stack)) throw new FastsiteError(`--stack must be one of: ${STACKS.join(", ")}.`);
      out = await fixPlan(client, need(arg, "the website address to check"), stack);
      break;
    }
    case "login":
      out = await login(arg);
      break;
    case "sites":
    case "list":
      out = await listSites(client);
      break;
    case "add": {
      const plan = flags.plan as Plan | undefined;
      if (plan && !PLANS.includes(plan)) throw new FastsiteError(`--plan must be one of: ${PLANS.join(", ")}.`);
      const setupType = flags.setup as SetupType | undefined;
      if (setupType && !SETUP_TYPES.includes(setupType)) throw new FastsiteError(`--setup must be one of: ${SETUP_TYPES.join(", ")}.`);
      if (flags.trial && flags["no-trial"]) throw new FastsiteError("Use either --trial or --no-trial, not both.");
      const trial = flags.trial ? true : flags["no-trial"] ? false : undefined;
      out = await addSite(client, need(arg, "the domain to add"), { plan, setupType, trial });
      break;
    }
    case "status":
      out = await siteStatus(client, need(arg, "the domain to check"));
      break;
    case "purge":
      out = await purgeCache(client, need(arg, "the domain to purge"));
      break;
    default:
      throw new FastsiteError(`Unknown command "${cmd}". Run \`fastsite --help\` to see the commands.`);
  }
  console.log(out);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err: unknown) => {
    console.error(err instanceof FastsiteError ? err.message : `Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
