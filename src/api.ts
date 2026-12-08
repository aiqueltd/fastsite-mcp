import type { Settings } from "./config.js";
import { VERSION } from "./version.js";

/** An error whose message is a plain sentence fit to show the site owner. */
export class FastsiteError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "FastsiteError";
  }
}

export const NO_KEY_CODE = "NO_API_KEY";

export const NO_KEY_MESSAGE =
  "No fast.site account is connected. Run `fastsite login` to sign in through your browser " +
  "(in an AI assistant, use the connect_account tool), or set FASTSITE_API_KEY.";

export function noKeyError(): FastsiteError {
  return new FastsiteError(NO_KEY_MESSAGE, undefined, NO_KEY_CODE);
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH";
  query?: Record<string, string>;
  body?: unknown;
  auth?: boolean;
  timeoutMs?: number;
}

export class FastsiteClient {
  constructor(private readonly settings: Settings) {}

  get hasKey(): boolean {
    return Boolean(this.settings.apiKey);
  }

  async request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const { method = "GET", query, body, auth = true, timeoutMs = 60_000 } = opts;
    if (auth && !this.settings.apiKey) throw noKeyError();

    const url = new URL(this.settings.apiUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);

    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": `fastsite-cli/${VERSION}`,
    };
    if (auth) headers.Authorization = `Bearer ${this.settings.apiKey}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new FastsiteError(
        timedOut
          ? `fast.site did not answer within ${Math.round(timeoutMs / 1000)} seconds. Please try again in a minute.`
          : `Could not reach fast.site at ${this.settings.apiUrl}. Check your internet connection and try again.`,
      );
    }

    const text = await res.text();
    let data: unknown = undefined;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = undefined;
      }
    }
    if (res.ok) return data as T;
    throw toFastsiteError(res.status, data, res.headers.get("retry-after"));
  }
}

function toFastsiteError(status: number, data: unknown, retryAfter: string | null): FastsiteError {
  const body = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const serverMsg = typeof body.error === "string" ? body.error : "";
  const code = typeof body.code === "string" ? body.code : undefined;
  const retry = Number(body.retry_after ?? retryAfter);

  switch (status) {
    case 401:
      return new FastsiteError(
        "fast.site did not accept your API key. It may be mistyped or revoked. Sign in again with `fastsite login` " +
          "(in an AI assistant, the connect_account tool).",
        status,
        code,
      );
    case 403: {
      if (code === "DOMAIN_LIMIT_REACHED") return new FastsiteError(sentence(serverMsg), status, code);
      if (serverMsg === "domain does not belong to you")
        return new FastsiteError("That domain is not in your fast.site account.", status, code);
      if (serverMsg === "permission required") {
        const perm = typeof body.permission === "string" ? ` (${body.permission})` : "";
        return new FastsiteError(
          `Your API key is not allowed to do this${perm}. Ask the owner of your fast.site team for this permission, or use a key from an account that has it.`,
          status,
          code,
        );
      }
      return new FastsiteError(
        "fast.site refused this request for your account" + (serverMsg ? `: ${serverMsg}.` : "."),
        status,
        code,
      );
    }
    case 404:
      return new FastsiteError(
        serverMsg && /not found/i.test(serverMsg)
          ? "fast.site could not find that domain in your account. Check the spelling, or add it first."
          : "fast.site could not find what was asked for.",
        status,
        code,
      );
    case 409:
      return new FastsiteError(sentence(serverMsg || "This domain is already in your account."), status, code);
    case 429:
      return new FastsiteError(
        "Too many requests to fast.site right now" +
          (Number.isFinite(retry) && retry > 0 ? `. Please wait about ${humanSeconds(retry)} and try again.` : ". Please wait a few minutes and try again."),
        status,
        code,
      );
    case 502:
      // The launch check answers 502 with a plain sentence when the checked site cannot be opened.
      return new FastsiteError(
        sentence(serverMsg || "fast.site had a problem on its side. Please try again in a few minutes."),
        status,
        code,
      );
    case 503:
      return new FastsiteError(
        sentence(serverMsg || "fast.site is busy right now. Please try again shortly."),
        status,
        code,
      );
    default:
      if (status >= 500)
        return new FastsiteError("fast.site had a problem on its side. Please try again in a few minutes.", status, code);
      return new FastsiteError(sentence(serverMsg || `fast.site rejected the request (HTTP ${status}).`), status, code);
  }
}

function sentence(s: string): string {
  const t = s.trim();
  if (!t) return t;
  const first = t[0]!.toUpperCase() + t.slice(1);
  return /[.!?]$/.test(first) ? first : first + ".";
}

function humanSeconds(sec: number): string {
  if (sec < 90) return `${Math.ceil(sec)} seconds`;
  return `${Math.ceil(sec / 60)} minutes`;
}
