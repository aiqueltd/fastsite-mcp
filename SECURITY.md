# Security policy

## Reporting a vulnerability

Please report security issues privately, not in a public issue.

- Email **support@fast.site** with the subject "Security report: fastsite CLI/MCP".
- Or use **Report a vulnerability** on this repository's Security tab: <https://github.com/aiqueltd/fastsite-mcp/security/advisories/new>

Include what you found, how to reproduce it, and the version (`fastsite --version`). We will confirm receipt and keep you updated while we fix it. Please give us reasonable time to fix the issue before you disclose it.

## In scope

- This package: the CLI and MCP server code in this repository.
- How it handles your API key: the browser sign-in (`fastsite login`, `connect_account`), storage in `~/.config/fastsite/config.json` (file mode 0600), the `FASTSITE_API_KEY` variable, and sending it only to the configured API.
- Anything in the tool output that could leak a secret, or that makes an AI assistant take an action the user did not ask for.
- Dependency issues that affect this package in practice.

## Out of scope

- The hosted fast.site API and dashboard themselves. Report those to the same address, but they are not part of this repository.
- Findings that need a compromised machine, or an attacker who can already set your environment variables.
- Rate limits on the public checks.
