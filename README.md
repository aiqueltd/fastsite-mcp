# fastsite

An MCP server and command-line tool that checks a website's speed and launch readiness and turns the findings into a list of code changes your AI coding assistant (Claude Code, Cursor) can make. With a [fast.site](https://fast.site) account it can also add your site to fast.site, check its DNS setup and clear its cache.

## Tools

### No account needed

| Tool           | CLI                                   | What it does                                                                                                                                                                                                                                       |
| -------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check_site`   | `fastsite check <url>`                | Google PageSpeed lab scan: speed, SEO, accessibility and best-practice scores for mobile and desktop, and what holds the speed score down.                                                                                                          |
| `launch_check` | `fastsite launch-check <url>`         | Reads the site the way a crawler without JavaScript does: HTTPS, text readable without JavaScript, title, description, link preview, sitemap, robots.txt, AI crawlers allowed, a real 404 for missing pages, no `noindex`, no secret keys in the page. |
| `fix_plan`     | `fastsite fix-plan <url> [--stack s]` | Runs both checks and returns numbered code changes, most important first, with the files they usually live in for your stack.                                                                                                                      |
| `launch_prompt` | `fastsite launch-prompt [url]` | A ready-made message to paste into an AI site builder such as Lovable or Bolt so it prepares the site for launch: titles, link previews, sitemap and robots.txt, real links, images, the 404 page and exposed secret keys. Works offline. If your assistant works in the site's code itself, use `fix_plan` instead. |

#### Launch prompt for Lovable, Bolt and other AI builders

If your site lives in an AI site builder, get the launch prompt with your address filled in and paste it into the builder's chat:

```sh
fastsite launch-prompt mysite.com
```

In Claude Code or Cursor, ask *"Use fastsite to give me the launch prompt for mysite.com"*. Without an address the prompt keeps `https://www.example.com`; replace it with yours before pasting.

### With a fast.site account

| Tool              | CLI                        | What it does                                                                    |
| ----------------- | -------------------------- | ------------------------------------------------------------------------------- |
| `connect_account` | `fastsite login`           | Connects your fast.site account: you approve the sign-in in your browser.       |
| `list_sites`      | `fastsite sites`           | Lists the sites in your account and whether each is live or waiting for DNS.    |
| `add_site`        | `fastsite add <domain>`    | Adds a site and shows the DNS change you need to make.                          |
| `site_status`     | `fastsite status <domain>` | Says whether the domain points to fast.site yet, and what is still missing.     |
| `purge_cache`     | `fastsite purge <domain>`  | Clears fast.site's cached copy of a site, for example right after a deploy.     |

fast.site keeps copies of your pages on servers close to your visitors, converts images to WebP on plans with image optimization, handles HTTPS, and filters attacks and spam bots while letting real visitors and search engines through. You point your domain at it; your hosting stays where it is.


### Slash commands

Clients that list MCP prompts show these as slash commands. In Claude Code, type `/` and pick one (they appear as `/mcp__fastsite__check` and so on). The address or domain is optional: leave it out and the assistant uses the project's site or asks.

| Command              | What it does                                              |
| -------------------- | --------------------------------------------------------- |
| `check [url]`        | Speed check with the three changes that would help most.  |
| `launch_check [url]` | Launch check: what failed, the fix for each, what passed. |
| `fix_plan [url]`     | Ordered code changes for this project; waits for your OK. |
| `launch_prompt [url]`| Shows the launch prompt for you to copy into a builder.   |
| `login`              | Connects your fast.site account through the browser.      |
| `sites`              | Lists your sites.                                         |
| `add [domain]`       | Adds a site and shows the DNS change to make.             |
| `status [domain]`    | Says what is still missing for a site.                    |
| `purge [domain]`     | Clears a site's cache.                                    |

## Install

You need [Node.js](https://nodejs.org) 20 or newer.

### Claude Code plugin (short commands)

The plugin includes the MCP server and adds short slash commands: `/fastsite:check`, `/fastsite:launch-check`, `/fastsite:fix-plan`, `/fastsite:launch-prompt`, `/fastsite:login`, `/fastsite:sites`, `/fastsite:add`, `/fastsite:status` and `/fastsite:purge`. Run these in a terminal, then start a new session:

```sh
claude plugin marketplace add aiqueltd/fastsite-mcp
claude plugin install fastsite@fastsite
```

Inside a terminal Claude Code session, `/plugin marketplace add aiqueltd/fastsite-mcp` and `/plugin install fastsite@fastsite` do the same.

If you added the server by hand before (the next section), remove that copy so only the plugin's runs: `claude mcp remove fastsite -s user`.

### Claude Code

```sh
claude mcp add fastsite --scope user -- npx -y fastsite-mcp mcp
```

Restart Claude Code and ask, inside your site's repository: *"Use fastsite to make a fix plan for https://mysite.com."*

### Cursor

Open **Cursor Settings → MCP → Add new global MCP server** (this edits `~/.cursor/mcp.json`) and add:

```json
{
  "mcpServers": {
    "fastsite": {
      "command": "npx",
      "args": ["-y", "fastsite-mcp", "mcp"]
    }
  }
}
```

### VS Code

For GitHub Copilot in agent mode, run:

```sh
code --add-mcp '{"name":"fastsite","type":"stdio","command":"npx","args":["-y","fastsite-mcp","mcp"]}'
```

### Codex

Codex reads the same plugin. It includes the MCP server:

```sh
codex plugin marketplace add aiqueltd/fastsite-mcp
codex plugin add fastsite@fastsite
```

For the server alone: `codex mcp add fastsite -- npx -y fastsite-mcp mcp`.

### Claude Desktop, Gemini CLI and others

These read the same configuration as Cursor (the `mcpServers` block above):

- **Claude Desktop:** Settings → Developer → Edit Config, then quit and reopen the app.
- **Gemini CLI:** `~/.gemini/settings.json`.
- **Any other assistant that runs local MCP servers:** add the block where it keeps its servers.

Start a new session after adding the server: assistants load new servers when a session starts.

### Command line

The npm package is `fastsite-mcp`; the command it installs is `fastsite`.

```sh
npm install -g fastsite-mcp
fastsite check https://example.com
```

### From source

```sh
git clone https://github.com/aiqueltd/fastsite-mcp.git
cd fastsite-mcp
npm install          # also builds dist/
npm link             # optional: puts the `fastsite` command on your PATH
```

## How the checks work

The code in this repository is open. The scans themselves run on fast.site's hosted API: `check_site` asks it to run a Google PageSpeed test, and `launch_check` asks it to fetch your public pages, `robots.txt`, `sitemap.xml`, a made-up address (to test the 404) and your same-site script files. `fix_plan` calls both and does the rest on your machine.

- **What is sent:** the URL you check. Nothing from your codebase is sent; `fix_plan` builds its steps locally from the two results and the stack name you pass.
- **Rate limits:** about 5 new speed scans and 10 new launch checks per 10 minutes from one network, plus a daily ceiling on the service. Launch check results are kept for an hour; pass `recheck: true` (CLI `--recheck`) after you redeploy.
- **Secret keys:** when the launch check finds a key in your public code, it returns only the kind of key, the file and its first 6 characters. Treat any key it finds as public: revoke it at the provider and create a new one.
- **What it does not see:** pages behind a login, and content that only appears after JavaScript runs.
- The fix plan's steps are suggestions. Your assistant should show them to you and change code only with your consent.

## fast.site account

Run `fastsite login`, or ask your assistant to *"connect my fast.site account"* (the `connect_account` tool). It opens the fast.site dashboard in your browser and shows a code such as `WXYZ-2345`. Sign in, check that the page shows the same code, and click **Approve**. Nothing is connected until you do. If no browser opens (over SSH, for example), open the printed link on any device.

The request expires after 10 minutes and works once. Only approve a request you started yourself: approving gives whoever started it access to your account.

Approving creates an API key named `fastsite-mcp on <your computer>` under **Settings → API Keys** (<https://fast.site/dashboard/settings?tab=apiKeys>), where you can revoke it. To paste a key you created there instead, run `fastsite login --key` (the key is not shown on screen).

**Where the key is stored:** `~/.config/fastsite/config.json` (or `$XDG_CONFIG_HOME/fastsite/config.json`), created with file mode 0600 so only your user can read it. `FASTSITE_API_KEY` overrides it. The key is never printed and never returned to your assistant; it is sent only in the `Authorization` header of requests to the fast.site API. Treat it like a password: don't paste it into a chat or commit it. If it leaks, revoke it on the same settings page.

**What the account tools will not do:** they never pay for anything, create accounts or accept terms, and they cannot change your DNS. Adding a site gives you the exact DNS change to make at your registrar; the site goes live on fast.site only after you make it.

**Free trial: you are asked first.** If your account can still start fast.site's free trial, the first `add_site` call adds nothing and returns the offer. Your assistant must ask you; say yes and it calls again with `start_trial: true` (CLI `--trial`), say no and it uses `no_trial: true` (CLI `--no-trial`). The trial's days start when the site goes live on fast.site. Without a trial the site is connected but not sped up until you choose a plan in the dashboard. Adding a site never charges anything.

## Settings

| Variable           | What it does                                                        |
| ------------------ | ------------------------------------------------------------------- |
| `FASTSITE_API_KEY` | Uses this key instead of the one saved by `fastsite login`.         |
| `FASTSITE_API_URL` | Talks to another fast.site API (default `https://api.fast.site`).   |
| `FASTSITE_BROWSER` | Program that opens the sign-in page; `none` never opens one.        |

## Development

```sh
npm run build      # compile TypeScript to dist/
npm run typecheck
npm test           # build, then run the tests against a local mock API (no network)
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Please report security issues privately; see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
