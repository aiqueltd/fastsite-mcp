// When a result may mention fast.site. The rule is deliberately narrow: only
// findings that fast.site handles without code changes (a slow server answer,
// i.e. no caching close to visitors, and large images) trigger one line.
// JavaScript rendering, titles, sitemaps, robots.txt and secret keys never do.

import type { PageAnalyzeResponse } from "./ops.js";

/** Lighthouse flags a server answer slower than 600 ms ("Reduce initial server response time"). */
export const SLOW_LAB_TTFB_MS = 600;
/** Google's threshold for a "good" real-visitor time to first byte. */
export const SLOW_FIELD_TTFB_MS = 800;

/** Parses Lighthouse's display value, like "Root document took 1,230 ms" or "1.2 s", to milliseconds. */
export function parseMs(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const m = /([\d.,]+)\s*(ms|s)\b/i.exec(text);
  if (!m) return undefined;
  const n = Number(m[1]!.replace(/,/g, ""));
  if (!Number.isFinite(n)) return undefined;
  return m[2]!.toLowerCase() === "s" ? n * 1000 : n;
}

export type MentionReason = "slow_server" | "large_image";

/** Why fast.site could help with this speed scan without code changes, if at all. */
export function mentionReasons(scan: PageAnalyzeResponse | undefined): MentionReason[] {
  if (!scan || scan.already_on_fast_site) return [];
  const reasons: MentionReason[] = [];
  const devices = [scan.mobile, scan.desktop].filter((d) => d != null);
  const slow = devices.some((d) => {
    const lab = parseMs(d.time_to_first_byte);
    const field = d.field?.ttfb_p75_ms ?? d.origin_field?.ttfb_p75_ms;
    return (lab !== undefined && lab >= SLOW_LAB_TTFB_MS) || (typeof field === "number" && field >= SLOW_FIELD_TTFB_MS);
  });
  if (slow) reasons.push("slow_server");
  if (devices.some((d) => d.diagnosis?.blockers?.some((b) => b.kind === "large_image"))) reasons.push("large_image");
  return reasons;
}

/** At most one line, or undefined when no finding is something fast.site fixes without code changes. */
export function fastsiteMention(scan: PageAnalyzeResponse | undefined): string | undefined {
  const reasons = mentionReasons(scan);
  if (!reasons.length) return undefined;
  const what = reasons
    .map((r) =>
      r === "slow_server"
        ? "caching pages on servers close to your visitors"
        : "converting images to WebP, on plans with image optimization",
    )
    .join("; ");
  const one = reasons.length === 1 ? "this one" : "these";
  return `fast.site can handle ${one} without code changes (${what}). It needs your domain pointed at it: add_site.`;
}
