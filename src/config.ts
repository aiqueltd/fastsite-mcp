import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_API_URL = "https://api.fast.site";
export const API_KEYS_PAGE = "https://fast.site/dashboard/settings?tab=apiKeys";

export interface StoredConfig {
  apiKey?: string;
}

export interface Settings {
  apiKey?: string;
  apiUrl: string;
}

export function configPath(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "fastsite", "config.json");
}

export async function readStoredConfig(): Promise<StoredConfig> {
  try {
    const raw = await readFile(configPath(), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") return parsed as StoredConfig;
  } catch {
    // Missing or unreadable config means "no key stored".
  }
  return {};
}

export async function saveApiKey(apiKey: string): Promise<string> {
  const path = configPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const current = await readStoredConfig();
  await writeFile(path, JSON.stringify({ ...current, apiKey }, null, 2) + "\n", { mode: 0o600 });
  // writeFile keeps the mode of a file that already existed.
  await chmod(path, 0o600);
  return path;
}

/** Environment wins over the stored file. */
export async function loadSettings(): Promise<Settings> {
  const stored = await readStoredConfig();
  const envKey = process.env.FASTSITE_API_KEY?.trim();
  const envUrl = process.env.FASTSITE_API_URL?.trim();
  return {
    apiKey: envKey || stored.apiKey || undefined,
    apiUrl: (envUrl || DEFAULT_API_URL).replace(/\/+$/, ""),
  };
}

export function looksLikeApiKey(key: string): boolean {
  return /^fst_[A-Za-z0-9_-]{20,}$/.test(key);
}
