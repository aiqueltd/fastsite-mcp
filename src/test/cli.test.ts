import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { LAUNCH_PROMPT, launchPrompt } from "../launchprompt.js";
import { GOOD_KEY, MockApi } from "./mock-server.js";

const CLI = fileURLToPath(new URL("../cli.js", import.meta.url));
let api: MockApi;

before(async () => {
  api = await new MockApi().start();
});
after(() => api.stop());

// Async spawn: the mock API runs in this process, so a blocking spawnSync
// would deadlock it.
function run(args: string[], env: Record<string, string>, input = "") {
  const base = { ...process.env };
  delete base.FASTSITE_API_KEY;
  delete base.FASTSITE_API_URL;
  const child = spawn(process.execPath, [CLI, ...args], { env: { ...base, ...env } });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
  child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
  child.stdin.end(input);
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) =>
    child.on("close", (status) => resolve({ status, stdout, stderr })),
  );
}

describe("fastsite CLI", () => {
  it("login stores the key with mode 0600 and never prints it", async () => {
    const home = mkdtempSync(join(tmpdir(), "fastsite-"));
    const env = { XDG_CONFIG_HOME: home, FASTSITE_API_URL: api.url };
    const res = await run(["login"], env, GOOD_KEY + "\n");
    assert.equal(res.status, 0, res.stderr);
    const path = join(home, "fastsite", "config.json");
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).apiKey, GOOD_KEY);
    assert.ok(!res.stdout.includes(GOOD_KEY) && !res.stderr.includes(GOOD_KEY), "key must not be printed");
    assert.match(res.stdout, /accepted the key/);

    // The saved key is used by later commands.
    const sites = await run(["sites"], env);
    assert.equal(sites.status, 0, sites.stderr);
    assert.match(sites.stdout, /mysite\.com/);
  });

  it("login rejects something that is not a key", async () => {
    const home = mkdtempSync(join(tmpdir(), "fastsite-"));
    const res = await run(["login", "hello"], { XDG_CONFIG_HOME: home, FASTSITE_API_URL: api.url });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /does not look like a fast\.site API key/);
  });

  it("FASTSITE_API_KEY overrides the saved key", async () => {
    const home = mkdtempSync(join(tmpdir(), "fastsite-"));
    const revoked = "fst_revokedrevokedrevokedrevokedrevoked";
    await run(["login", revoked], { XDG_CONFIG_HOME: home, FASTSITE_API_URL: api.url });
    const withFile = await run(["sites"], { XDG_CONFIG_HOME: home, FASTSITE_API_URL: api.url });
    assert.equal(withFile.status, 1);
    assert.match(withFile.stderr, /did not accept your API key/);
    const res = await run(["sites"], { XDG_CONFIG_HOME: home, FASTSITE_API_URL: api.url, FASTSITE_API_KEY: GOOD_KEY });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /mysite\.com/);
  });

  it("add --trial keeps the domain as the argument", async () => {
    const home = mkdtempSync(join(tmpdir(), "fastsite-"));
    const res = await run(["add", "--trial", "flagsite.com"], { XDG_CONFIG_HOME: home, FASTSITE_API_URL: api.url, FASTSITE_API_KEY: GOOD_KEY });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Added flagsite\.com/);
    assert.match(res.stdout, /No trial \(the free trial could not be started/);
  });

  it("without a key, prints where to create one and exits 1", async () => {
    const home = mkdtempSync(join(tmpdir(), "fastsite-"));
    const res = await run(["status", "mysite.com"], { XDG_CONFIG_HOME: home, FASTSITE_API_URL: api.url });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /create an API key at https:\/\/fast\.site\/dashboard\/settings\?tab=apiKeys/);
  });

  it("launch-prompt prints the prompt without a key or the API", async () => {
    const home = mkdtempSync(join(tmpdir(), "fastsite-"));
    const env = { XDG_CONFIG_HOME: home, FASTSITE_API_URL: "http://127.0.0.1:9" };
    const res = await run(["launch-prompt", "mysite.com"], env);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout, launchPrompt("mysite.com") + "\n");
    assert.match(res.stdout, /^My site's address is https:\/\/mysite\.com\./);

    const plain = await run(["launch-prompt"], env);
    assert.equal(plain.stdout, LAUNCH_PROMPT + "\n");

    const bad = await run(["launch-prompt", "ftp://mysite.com"], env);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /is not a website address/);
  });
});
