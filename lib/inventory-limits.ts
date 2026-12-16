export interface AppSettings {
  newsLimit: number;
  searchLimit: number;
  refreshInterval: number;
}

export const INVENTORY_MIN = 10;
export const INVENTORY_MAX = 30;
export const REFRESH_INTERVAL_MIN = 10;
export const REFRESH_INTERVAL_MAX = 3600;
export const DEFAULT_SETTINGS: AppSettings = {
  newsLimit: 15,
  searchLimit: 15,
  refreshInterval: 60,
};

export function parseLimit(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value.trim()) : Number(value);
  if (!Number.isInteger(n) || n < INVENTORY_MIN || n > INVENTORY_MAX) {
    return null;
  }
  return n;
}

export function parseRefreshInterval(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value.trim()) : Number(value);
  if (
    !Number.isInteger(n) ||
    n < REFRESH_INTERVAL_MIN ||
    n > REFRESH_INTERVAL_MAX
  ) {
    return null;
  }
  return n;
}

export function normalizeSettings(input: unknown): AppSettings | null {
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const newsLimit = parseLimit(record.newsLimit ?? record.news_limit);
  const searchLimit = parseLimit(record.searchLimit ?? record.search_limit);
  if (newsLimit === null || searchLimit === null) return null;
  const rawInterval =
    record.refreshInterval ?? record.refresh_interval ?? DEFAULT_SETTINGS.refreshInterval;
  const refreshInterval = parseRefreshInterval(rawInterval);
  if (refreshInterval === null) return null;
  return { newsLimit, searchLimit, refreshInterval };
}
