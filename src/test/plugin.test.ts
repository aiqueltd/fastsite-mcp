import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { VERSION } from "../version.js";

// The Claude Code plugin lives beside the package: .claude-plugin/marketplace.json
// and plugin/. Find the package root from src/test or dist/test.
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const json = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));

describe("Claude Code plugin", () => {
  it("is one plugin named fastsite, at the package's version, with the MCP server included", () => {
    const market = json(".claude-plugin/marketplace.json");
    assert.equal(market.name, "fastsite");
    assert.deepEqual(market.plugins.map((p: { name: string; source: string }) => [p.name, p.source]), [["fastsite", "./plugin"]]);
    const plugin = json("plugin/.claude-plugin/plugin.json");
    assert.equal(plugin.name, "fastsite");
    assert.equal(plugin.version, VERSION, "bump plugin.json with the package version");
    assert.deepEqual(json("plugin/.mcp.json"), {
      mcpServers: { fastsite: { command: "npx", args: ["-y", "fastsite-mcp", "mcp"] } },
    });
  });

  it("has one short command per CLI command, each naming the tool it uses", () => {
    const tools: Record<string, string> = {
      check: "check_site",
      "launch-check": "launch_check",
      "fix-plan": "fix_plan",
      "launch-prompt": "launch_prompt",
      login: "connect_account",
      sites: "list_sites",
      add: "add_site",
      status: "site_status",
      purge: "purge_cache",
    };
    assert.deepEqual(readdirSync(join(root, "plugin/skills")).sort(), Object.keys(tools).sort());
    for (const [name, tool] of Object.entries(tools)) {
      const path = join(root, "plugin/skills", name, "SKILL.md");
      assert.ok(existsSync(path), name);
      const text = readFileSync(path, "utf8");
      // name and description: the fields every assistant that reads skills needs (Codex, VS Code).
      assert.ok(text.startsWith(`---\nname: ${name}\ndescription: "`), `${name}: name and description`);
      assert.match(text, /\ndisable-model-invocation: true\n---\n/, `${name}: only runs when typed`);
      assert.match(text, new RegExp(`the fastsite ${tool} tool`), `${name}: names ${tool}`);
      // No allowed-tools: the tool's full name differs between the plugin's server and one added by hand.
      assert.doesNotMatch(text, /allowed-tools/);
    }
  });
});
