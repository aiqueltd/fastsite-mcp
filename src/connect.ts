// Browser sign-in: the client asks fast.site for a sign-in request, the user
// approves it in the dashboard, and the client picks up a new API key. Works
// over SSH and from an MCP server without a terminal, because the client
// only polls; nothing listens on a local port.

import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { FastsiteClient, FastsiteError } from "./api.js";

export const CLIENT_NAME = "fastsite-mcp";

export interface SignIn {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  /** Epoch ms after which the request is gone. */
  expiresAt: number;
  intervalMs: number;
  /** The name the new API key gets in the dashboard's Settings, API keys. */
  keyName: string;
}

interface StartResponse {
  device_code?: unknown;
  user_code?: unknown;
  verification_url?: unknown;
  expires_in?: unknown;
  interval?: unknown;
}

const USER_CODE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const MIN_INTERVAL_MS = 1_000;
const MAX_EXPIRES_S = 30 * 60;

const UNEXPECTED_URL =
  "fast.site sent an unexpected sign-in address, so it was not opened. Update fastsite and try again, " +
  "or create an API key in the dashboard and run `fastsite login --key`.";

/** Asks fast.site for a sign-in request and checks the answer. */
export async function startSignIn(client: FastsiteClient, apiUrl: string): Promise<SignIn> {
  const device = hostname().trim().slice(0, 80);
  const res = await client.request<StartResponse>("/cli-auth/start", {
    method: "POST",
    auth: false,
    body: device ? { client_name: CLIENT_NAME, device_name: device } : { client_name: CLIENT_NAME },
    timeoutMs: 20_000,
  });
  const deviceCode = typeof res?.device_code === "string" ? res.device_code : "";
  const userCode = typeof res?.user_code === "string" ? res.user_code : "";
  if (!deviceCode || !USER_CODE.test(userCode)) {
    throw new FastsiteError("fast.site gave an unexpected answer when starting the sign-in. Please try again later.");
  }
  const verificationUrl = checkVerificationUrl(String(res.verification_url ?? ""), apiUrl, userCode);
  const expiresIn = Math.min(Math.max(Number(res.expires_in) || 600, 1), MAX_EXPIRES_S);
  const interval = Math.max((Number(res.interval) || 5) * 1000, MIN_INTERVAL_MS);
  return {
    deviceCode,
    userCode,
    verificationUrl,
    expiresAt: Date.now() + expiresIn * 1000,
    intervalMs: interval,
    keyName: device ? `${CLIENT_NAME} on ${device}` : CLIENT_NAME,
  };
}

const PROD_HOSTS = ["fast.site", "www.fast.site"];
const STAGING_HOSTS = ["staging.fast.site"];

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
}

/**
 * Only the fast.site dashboard may be opened: https on the dashboard host that
 * belongs to the configured API, at the connect page for this very code. A
 * local API (development, tests) may send a local page.
 */
export function checkVerificationUrl(raw: string, apiUrl: string, userCode: string): string {
  let u: URL;
  let api: URL;
  try {
    u = new URL(raw);
    api = new URL(apiUrl);
  } catch {
    throw new FastsiteError(UNEXPECTED_URL);
  }
  let hosts: string[];
  if (api.hostname === "api.fast.site") hosts = PROD_HOSTS;
  else if (api.hostname === "staging.api.fast.site") hosts = STAGING_HOSTS;
  else hosts = [...PROD_HOSTS, ...STAGING_HOSTS];

  const dashboard = u.protocol === "https:" && u.port === "" && hosts.includes(u.hostname);
  const local = isLoopback(api.hostname) && isLoopback(u.hostname) && (u.protocol === "http:" || u.protocol === "https:");
  const ok =
    (dashboard || local) &&
    !u.username &&
    !u.password &&
    u.pathname === "/dashboard/connect-cli" &&
    u.searchParams.get("code") === userCode;
  if (!ok) throw new FastsiteError(UNEXPECTED_URL);
  return u.toString();
}

export type PollOutcome = { status: "pending" } | { status: "approved"; apiKey: string };

/** One poll. Throws a FastsiteError with code CLI_AUTH_DENIED or CLI_AUTH_EXPIRED when it is over. */
export async function pollOnce(client: FastsiteClient, deviceCode: string): Promise<PollOutcome> {
  let res: { status?: unknown; api_key?: unknown } | undefined;
  try {
    res = await client.request("/cli-auth/token", {
      method: "POST",
      auth: false,
      body: { device_code: deviceCode },
      timeoutMs: 20_000,
    });
  } catch (err) {
    if (err instanceof FastsiteError && err.status === 403 && err.code === "CLI_AUTH_DENIED") {
      throw new FastsiteError("The sign-in was denied in the browser. Nothing was connected.", 403, "CLI_AUTH_DENIED");
    }
    if (err instanceof FastsiteError && err.status === 410) {
      throw new FastsiteError("The sign-in request expired before it was approved. Start again.", 410, "CLI_AUTH_EXPIRED");
    }
    throw err;
  }
  if (res?.status === "approved" && typeof res.api_key === "string" && res.api_key.startsWith("fst_")) {
    return { status: "approved", apiKey: res.api_key };
  }
  return { status: "pending" };
}

export interface WaitOptions {
  /** Keep the process alive while waiting (CLI). The MCP server waits without holding the process open. */
  keepAlive?: boolean;
}

function sleep(ms: number, keepAlive: boolean): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (!keepAlive) t.unref();
  });
}

/** Polls until the request is approved (returns the key), denied, or expired. */
export async function waitForApproval(client: FastsiteClient, signIn: SignIn, opts: WaitOptions = {}): Promise<string> {
  const keepAlive = opts.keepAlive ?? true;
  let interval = signIn.intervalMs;
  let failures = 0;
  while (Date.now() < signIn.expiresAt) {
    await sleep(interval, keepAlive);
    try {
      const out = await pollOnce(client, signIn.deviceCode);
      failures = 0;
      if (out.status === "approved") return out.apiKey;
    } catch (err) {
      if (err instanceof FastsiteError && (err.code === "CLI_AUTH_DENIED" || err.code === "CLI_AUTH_EXPIRED")) throw err;
      // Polling too fast: slow down, as RFC 8628 asks.
      if (err instanceof FastsiteError && err.status === 429) {
        interval += 5_000;
        continue;
      }
      // A network blip or a 5xx: keep trying for a while.
      if (++failures >= 5) throw err;
    }
  }
  throw new FastsiteError("The sign-in request expired before it was approved. Start again.", 410, "CLI_AUTH_EXPIRED");
}

/**
 * Tries to open url in the default browser. Never goes through a shell: the
 * URL is one argument to a fixed program. FASTSITE_BROWSER names another
 * program to use ("none" turns opening off). Resolves false when it could
 * not; the caller prints the URL either way.
 */
export function openBrowser(url: string): Promise<boolean> {
  const override = process.env.FASTSITE_BROWSER?.trim();
  if (override === "none") return Promise.resolve(false);
  let cmd: string;
  let args: string[];
  if (override) {
    cmd = override;
    args = [url];
  } else if (process.platform === "darwin") {
    cmd = "open";
    args = [url];
  } else if (process.platform === "win32") {
    // The `start` built-in needs cmd.exe, which would parse the URL; this
    // opens the default browser without a shell.
    cmd = "rundll32";
    args = ["url.dll,FileProtocolHandler", url];
  } else {
    // Over SSH or on a server there is no screen to open a browser on.
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return Promise.resolve(false);
    cmd = "xdg-open";
    args = [url];
  }
  return new Promise((resolve) => {
    let settled = false;
    let child: ReturnType<typeof spawn> | undefined;
    let timer: NodeJS.Timeout | undefined;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      // Only now let go of the opener, so its exit is seen before this
      // process may end.
      child?.unref();
      resolve(ok);
    };
    try {
      child = spawn(cmd, args, { stdio: "ignore", detached: true, shell: false, windowsHide: true });
      child.on("error", () => done(false));
      child.on("exit", (code) => done(code === 0));
      // Some openers stay running; if it has not failed by now, assume it worked.
      timer = setTimeout(() => done(true), 2_000);
    } catch {
      done(false);
    }
  });
}
