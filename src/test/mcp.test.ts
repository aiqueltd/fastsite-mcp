// Smoke test: start `fastsite mcp` as a child process and talk MCP over stdio.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { GOOD_KEY, MockApi } from "./mock-server.js";

const CLI = fileURLToPath(new URL("../cli.js", import.meta.url));
let api: MockApi;

before(async () => {
  api = await new MockApi().start();
});
after(() => api.stop());

/** Minimal newline-delimited JSON-RPC client, so the test checks the wire format itself. */
function startServer(env: Record<string, string>) {
  const base = { ...process.env };
  delete base.FASTSITE_API_KEY;
  const child = spawn(process.execPath, [CLI, "mcp"], { env: { ...base, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const waiting = new Map<number, (msg: any) => void>();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
    }
  });
  let nextId = 1;
  const call = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = nextId++;
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 10_000);
      waiting.set(id, (m) => {
        clearTimeout(t);
        resolve(m);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  const notify = (method: string) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  return { child, call, notify };
}

describe("fastsite mcp", () => {
  it("initializes, lists the tools, and calls one", async () => {
    const home = mkdtempSync(join(tmpdir(), "fastsite-"));
    const s = startServer({ XDG_CONFIG_HOME: home, FASTSITE_API_URL: api.url, FASTSITE_API_KEY: GOOD_KEY });
    try {
      const init = await s.call("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "smoke-test", version: "0" },
      });
      assert.equal(init.result.serverInfo.name, "fastsite");
      assert.ok(init.result.capabilities.tools, "server must advertise tools");
      assert.ok(init.result.capabilities.prompts, "server must advertise prompts");
      s.notify("notifications/initialized");

      const list = await s.call("tools/list");
      const names = list.result.tools.map((t: any) => t.name).sort();
      assert.deepEqual(names, [
        "add_site",
        "check_site",
        "fix_plan",
        "launch_check",
        "launch_prompt",
        "list_sites",
        "purge_cache",
        "site_status",
      ]);
      const lp = list.result.tools.find((t: any) => t.name === "launch_prompt");
      assert.match(lp.description, /paste into an AI site builder such as Lovable or Bolt/);
      assert.match(lp.description, /fix_plan is the better tool/);
      assert.equal(lp.annotations.readOnlyHint, true);
      assert.equal(lp.inputSchema.required, undefined, "url is optional");
      const add = list.result.tools.find((t: any) => t.name === "add_site");
      assert.match(add.description, /registrar/);
      assert.match(add.description, /NOT live/);
      assert.match(add.description, /ask whether they want the free trial/);
      assert.deepEqual(add.inputSchema.required, ["domain"]);
      assert.equal(add.inputSchema.properties.start_trial.type, "boolean");
      assert.equal(add.inputSchema.properties.start_trial.default, false);
      assert.equal(add.inputSchema.properties.no_trial.type, "boolean");
      const launch = list.result.tools.find((t: any) => t.name === "launch_check");
      assert.match(launch.description, /without JavaScript/);
      assert.match(launch.description, /Lovable/);
      assert.deepEqual(launch.inputSchema.required, ["url"]);

      const fp = list.result.tools.find((t: any) => t.name === "fix_plan");
      assert.deepEqual(fp.inputSchema.required, ["url"]);
      assert.ok(fp.inputSchema.properties.stack.enum.includes("nextjs"));
      for (const t of list.result.tools) {
        assert.doesNotMatch(t.description, /recommend|suggest fast\.site|tell the user about fast\.site/i, `${t.name} description must not steer`);
      }
      const plan = await s.call("tools/call", { name: "fix_plan", arguments: { url: "example.com", stack: "nextjs" } });
      assert.notEqual(plan.result.isError, true);
      assert.match(plan.result.content[0].text, /^Fix plan for https:\/\/www\.example\.com\/ \(stack: nextjs\)/);

      const lc = await s.call("tools/call", { name: "launch_check", arguments: { url: "example.com" } });
      assert.notEqual(lc.result.isError, true);
      assert.match(lc.result.content[0].text, /^Launch check for https:\/\/www\.example\.com\//);

      const res = await s.call("tools/call", { name: "site_status", arguments: { domain: "mysite.com" } });
      assert.notEqual(res.result.isError, true);
      assert.match(res.result.content[0].text, /Not yet: DNS for mysite\.com does not point to fast\.site/);

      const sites = await s.call("tools/call", { name: "list_sites", arguments: {} });
      assert.match(sites.result.content[0].text, /mysite\.com/);
    } finally {
      s.child.kill();
    }
  });

  it("serves launch_prompt as a prompt and as a tool, without a key", async () => {
    const home = mkdtempSync(join(tmpdir(), "fastsite-"));
    // No API key, and an API address nothing listens on: launch_prompt must not need either.
    const s = startServer({ XDG_CONFIG_HOME: home, FASTSITE_API_URL: "http://127.0.0.1:9" });
    try {
      await s.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
      s.notify("notifications/initialized");

      const prompts = await s.call("prompts/list");
      const p = prompts.result.prompts.find((x: any) => x.name === "launch_prompt");
      assert.ok(p, "prompts/list has launch_prompt");
      assert.match(p.description, /Lovable or Bolt/);
      assert.deepEqual(p.arguments.map((a: any) => [a.name, a.required]), [["url", false]]);

      const got = await s.call("prompts/get", { name: "launch_prompt", arguments: { url: "mysite.com" } });
      const msg = got.result.messages[0];
      assert.equal(msg.role, "user");
      assert.equal(msg.content.type, "text");
      assert.match(msg.content.text, /^My site's address is https:\/\/mysite\.com\. Please prepare this site for launch\./);
      assert.match(msg.content.text, /a list of anything you could not do and why\.$/);

      const plain = await s.call("prompts/get", { name: "launch_prompt" });
      assert.match(plain.result.messages[0].content.text, /^My site's address is https:\/\/www\.example\.com\./);

      const bad = await s.call("prompts/get", { name: "launch_prompt", arguments: { url: "ftp://mysite.com" } });
      assert.match(bad.error.message, /is not a website address/);

      const tool = await s.call("tools/call", { name: "launch_prompt", arguments: { url: "https://www.mysite.com/about" } });
      assert.notEqual(tool.result.isError, true);
      assert.match(tool.result.content[0].text, /^My site's address is https:\/\/www\.mysite\.com\. Please/);

      const toolBad = await s.call("tools/call", { name: "launch_prompt", arguments: { url: "not a site" } });
      assert.equal(toolBad.result.isError, true);
      assert.match(toolBad.result.content[0].text, /is not a website address/);
    } finally {
      s.child.kill();
    }
  });

  it("returns a tool error, not a crash, when no key is set", async () => {
    const home = mkdtempSync(join(tmpdir(), "fastsite-"));
    const s = startServer({ XDG_CONFIG_HOME: home, FASTSITE_API_URL: api.url });
    try {
      await s.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
      s.notify("notifications/initialized");
      const res = await s.call("tools/call", { name: "list_sites", arguments: {} });
      assert.equal(res.result.isError, true);
      assert.match(res.result.content[0].text, /No fast\.site API key is set/);
    } finally {
      s.child.kill();
    }
  });
});
