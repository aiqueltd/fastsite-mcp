import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { FastsiteError } from "../api.js";
import { LAUNCH_PROMPT, LAUNCH_PROMPT_PLACEHOLDER, launchPrompt, siteAddress } from "../launchprompt.js";

// SHA-256 of the published launch prompt. If this fails, the stored text no
// longer matches what fast.site publishes: update both on purpose, never one.
const PUBLISHED_SHA256 = "e8cf4478fcbb77fc94a2b2c870115d2945a392a850e82086f2eda29e70572a2d";

const firstLine = (text: string) => text.split("\n")[0];

describe("launch prompt text", () => {
  it("is the published text, byte for byte", () => {
    assert.equal(createHash("sha256").update(LAUNCH_PROMPT, "utf8").digest("hex"), PUBLISHED_SHA256);
  });

  it("has the anchor phrases", () => {
    assert.ok(LAUNCH_PROMPT.startsWith("My site's address is https://www.example.com. Please prepare this site for launch."));
    assert.ok(LAUNCH_PROMPT.endsWith("a list of anything you could not do and why."));
    for (const phrase of [
      "1. Titles and descriptions:",
      "3. Sitemap and robots.txt:",
      '7. 404 page: add a clear "Page not found" page',
      "8. Secret keys:",
      "Do not print any key values in the chat.",
    ]) {
      assert.ok(LAUNCH_PROMPT.includes(phrase), phrase);
    }
    assert.equal(LAUNCH_PROMPT.split(LAUNCH_PROMPT_PLACEHOLDER).length, 2, "the placeholder appears once");
  });
});

describe("launchPrompt(url)", () => {
  it("leaves the placeholder when no address is given", () => {
    assert.equal(launchPrompt(), LAUNCH_PROMPT);
    assert.equal(launchPrompt(""), LAUNCH_PROMPT);
    assert.equal(launchPrompt("   "), LAUNCH_PROMPT);
  });

  it("turns a bare domain into https://domain", () => {
    const out = launchPrompt("mysite.com");
    assert.equal(firstLine(out), firstLine(LAUNCH_PROMPT).replace("https://www.example.com", "https://mysite.com"));
    assert.equal(out.slice(firstLine(out).length), LAUNCH_PROMPT.slice(firstLine(LAUNCH_PROMPT).length), "only the first line changes");
    assert.equal(siteAddress("WWW.MySite.co.uk/"), "https://www.mysite.co.uk");
  });

  it("uses the origin of a full URL", () => {
    assert.match(launchPrompt("https://www.mysite.com/about?x=1"), /^My site's address is https:\/\/www\.mysite\.com\. Please/);
    assert.equal(siteAddress("http://shop.mysite.com:8080/"), "http://shop.mysite.com:8080");
  });

  it("rejects anything that is not an http(s) URL or a bare domain", () => {
    for (const bad of [
      "ftp://mysite.com",
      "javascript:alert(1)",
      "mailto:me@mysite.com",
      "https://user:pass@mysite.com",
      "mysite.com/about",
      "mysite.com:8080",
      "localhost",
      "https://localhost:3000",
      "not a site",
      "https://",
    ]) {
      assert.throws(() => launchPrompt(bad), (err: unknown) => {
        assert.ok(err instanceof FastsiteError, bad);
        assert.match(err.message, /is not a website address/);
        return true;
      });
    }
  });
});
