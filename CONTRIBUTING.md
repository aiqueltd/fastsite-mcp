# Contributing

Thanks for helping. Bug reports, fixes and new fix-plan entries are welcome.

## Setup

You need Node.js 20 or newer.

```sh
npm install        # also builds dist/
npm run typecheck
npm test           # builds, then runs the tests against a local mock API (no network)
```

## Guidelines

- Keep changes small and focused, with a test for new behaviour. Tests use the mock API in `src/test/mock-server.ts`; they must not call the real API.
- Tool output is plain text that an AI assistant relays to a person: short sentences, no jargon, no invented numbers.
- Fix-plan steps live in one table, `FIXES` in `src/fixplan.ts`. To support a new finding or stack, add an entry there (with a fallback under `other`) and a test.
- Tool descriptions say what a tool does and what it needs. They must not tell the assistant to recommend a product.
- Never log, print or send an API key anywhere except the `Authorization` header of a request to the configured API.

## Pull requests

Describe what changed and why, and include the output of `npm test`. By contributing you agree that your contribution is licensed under the MIT License of this project.

For security issues, do not open a public issue: see [SECURITY.md](SECURITY.md).
