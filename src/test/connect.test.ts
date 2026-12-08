import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { FastsiteError } from "../api.js";
import { checkVerificationUrl, openBrowser } from "../connect.js";
import { fakeBrowser } from "./mock-server.js";

const CODE = "WXYZ-2345";

describe("checkVerificationUrl", () => {
  const cases: [name: string, url: string, api: string, ok: boolean][] = [
    ["prod dashboard", `https://fast.site/dashboard/connect-cli?code=${CODE}`, "https://api.fast.site", true],
    ["prod www", `https://www.fast.site/dashboard/connect-cli?code=${CODE}`, "https://api.fast.site", true],
    ["staging dashboard for staging API", `https://staging.fast.site/dashboard/connect-cli?code=${CODE}`, "https://staging.api.fast.site", true],
    ["staging page for the prod API", `https://staging.fast.site/dashboard/connect-cli?code=${CODE}`, "https://api.fast.site", false],
    ["prod page for the staging API", `https://fast.site/dashboard/connect-cli?code=${CODE}`, "https://staging.api.fast.site", false],
    ["local page for a local API", `http://localhost:3000/dashboard/connect-cli?code=${CODE}`, "http://127.0.0.1:8080", true],
    ["local page for the prod API", `http://localhost:3000/dashboard/connect-cli?code=${CODE}`, "https://api.fast.site", false],
    ["plain http", `http://fast.site/dashboard/connect-cli?code=${CODE}`, "https://api.fast.site", false],
    ["another site", `https://evil.example/dashboard/connect-cli?code=${CODE}`, "https://api.fast.site", false],
    ["look-alike host", `https://fast.site.evil.example/dashboard/connect-cli?code=${CODE}`, "https://api.fast.site", false],
    ["user preview subdomain", `https://x.preview.fast.site/dashboard/connect-cli?code=${CODE}`, "https://api.fast.site", false],
    ["user info", `https://user@fast.site/dashboard/connect-cli?code=${CODE}`, "https://api.fast.site", false],
    ["odd port", `https://fast.site:8443/dashboard/connect-cli?code=${CODE}`, "https://api.fast.site", false],
    ["other page", `https://fast.site/dashboard/settings?code=${CODE}`, "https://api.fast.site", false],
    ["other code", "https://fast.site/dashboard/connect-cli?code=AAAA-BBBB", "https://api.fast.site", false],
    ["javascript", "javascript:alert(1)", "https://api.fast.site", false],
    ["not a URL", "nope", "https://api.fast.site", false],
  ];
  for (const [name, url, api, ok] of cases) {
    it(name, () => {
      if (ok) assert.equal(checkVerificationUrl(url, api, CODE), url);
      else assert.throws(() => checkVerificationUrl(url, api, CODE), (e) => e instanceof FastsiteError && /unexpected sign-in address/.test(e.message));
    });
  }
});

describe("openBrowser", () => {
  const saved = process.env.FASTSITE_BROWSER;
  afterEach(() => {
    if (saved === undefined) delete process.env.FASTSITE_BROWSER;
    else process.env.FASTSITE_BROWSER = saved;
  });

  it("passes the URL as one argument, never through a shell", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fastsite-"));
    const browser = fakeBrowser(dir);
    process.env.FASTSITE_BROWSER = browser.path;
    const marker = join(dir, "pwned");
    const url = `https://fast.site/x?a=1&b=$(touch ${marker})`;
    assert.equal(await openBrowser(url), true);
    assert.deepEqual(browser.opened(), [url]);
    assert.ok(!existsSync(marker), "nothing in the URL was run");
  });

  it("returns false when the program cannot be started", async () => {
    process.env.FASTSITE_BROWSER = join(tmpdir(), "no-such-browser-for-fastsite");
    assert.equal(await openBrowser("https://fast.site/"), false);
  });

  it("does nothing when turned off", async () => {
    process.env.FASTSITE_BROWSER = "none";
    assert.equal(await openBrowser("https://fast.site/"), false);
  });
});
