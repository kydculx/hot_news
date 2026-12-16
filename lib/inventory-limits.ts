export interface AppSettings {
  newsLimit: number;
  searchLimit: number;
  refreshInterval: number;
  foldDurationSec: number;
}

export const INVENTORY_MIN = 10;
export const INVENTORY_MAX = 30;
export const REFRESH_INTERVAL_MIN = 10;
export const REFRESH_INTERVAL_MAX = 3600;
export const FOLD_DURATION_MIN = 0.1;
export const FOLD_DURATION_MAX = 5;
export const DEFAULT_SETTINGS: AppSettings = {
  newsLimit: 15,
  searchLimit: 15,
  refreshInterval: 60,
  foldDurationSec: 1.44,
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

export function parseFoldDurationSec(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value.trim()) : Number(value);
  if (!Number.isFinite(n) || n < FOLD_DURATION_MIN || n > FOLD_DURATION_MAX) {
    return null;
  }
  const ms = Math.round(n * 1000);
  if (ms < FOLD_DURATION_MIN * 1000 || ms > FOLD_DURATION_MAX * 1000) {
    return null;
  }
  return ms / 1000;
}

export function normalizeSettings(input: unknown): AppSettings | null {
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const newsLimit = parseLimit(record.newsLimit ?? record.news_limit);
  const searchLimit = parseLimit(record.searchLimit ?? record.search_limit);
  if (newsLimit === null || searchLimit === null) return null;
  const rawInterval =
    record.refreshInterval ??
    record.refresh_interval ??
    DEFAULT_SETTINGS.refreshInterval;
  const refreshInterval = parseRefreshInterval(rawInterval);
  if (refreshInterval === null) return null;

  let foldDurationSec: number | null;
  const rawSec = record.foldDurationSec ?? record.fold_duration_sec;
  if (rawSec !== undefined) {
    foldDurationSec = parseFoldDurationSec(rawSec);
  } else {
    // 이전 ms 기반 요청 호환
    const rawMs = record.foldDurationMs ?? record.fold_duration_ms;
    foldDurationSec =
      rawMs === undefined
        ? DEFAULT_SETTINGS.foldDurationSec
        : parseFoldDurationSec(Number(rawMs) / 1000);
  }
  if (foldDurationSec === null) return null;
  return { newsLimit, searchLimit, refreshInterval, foldDurationSec };
}
