import {
  CATEGORY_KEYS,
  normalizeCategoryKey,
} from "./categories";
import type { ContentCategory } from "./categories";

export interface AppSettings {
  hotLimit: number;
  searchLimit: number;
  categoryLimits: Record<ContentCategory, number>;
  refreshInterval: number;
  foldDurationSec: number;
}

export const INVENTORY_MIN = 10;
export const INVENTORY_MAX = 30;
export const CATEGORY_LIMIT_MIN = 0;
export const DEFAULT_CATEGORY_LIMITS: Record<ContentCategory, number> = {
  politics: 2,
  world: 2,
  tech: 2,
  culture: 2,
  economy: 2,
  society: 3,
  etc: 5,
};
export const DEFAULT_SLOT_COUNT = Object.values(
  DEFAULT_CATEGORY_LIMITS
).reduce((sum, value) => sum + value, 0);
export const REFRESH_INTERVAL_MIN = 10;
export const REFRESH_INTERVAL_MAX = 3600;
export const FOLD_DURATION_MIN = 0.1;
export const DEFAULT_SETTINGS: AppSettings = {
  hotLimit: 18,
  searchLimit: 18,
  categoryLimits: { ...DEFAULT_CATEGORY_LIMITS },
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

export function parseCategoryLimit(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value.trim()) : Number(value);
  if (!Number.isInteger(n) || n < CATEGORY_LIMIT_MIN) {
    return null;
  }
  return n;
}

export function parseCategoryLimits(
  input: unknown
): Record<ContentCategory, number> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  const out = {} as Record<ContentCategory, number>;
  let total = 0;
  for (const key of CATEGORY_KEYS) {
    const raw = record[key];
    if (raw === undefined || raw === null || raw === "") {
      out[key] = 0;
      continue;
    }
    const parsed = parseCategoryLimit(raw);
    if (parsed === null) return null;
    out[key] = parsed;
    total += parsed;
  }
  // 기존 부동산/건강·의료/교육 갯수는 기타로 합산한다.
  for (const legacyKey of ["realestate", "health", "education"]) {
    const raw = record[legacyKey];
    if (raw === undefined || raw === null || raw === "") continue;
    const parsed = parseCategoryLimit(raw);
    if (parsed === null) return null;
    out.etc += parsed;
    total += parsed;
  }
  if (total < 1) return null;
  return out;
}

export function categoryLimitsTotal(
  limits: Record<string, number | undefined>
): number {
  return CATEGORY_KEYS.reduce(
    (sum, key) => sum + Math.max(0, Number(limits[key]) || 0),
    0
  );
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
  if (!Number.isFinite(n) || n < FOLD_DURATION_MIN) {
    return null;
  }
  const ms = Math.round(n * 1000);
  if (ms < FOLD_DURATION_MIN * 1000) {
    return null;
  }
  return ms / 1000;
}

export function normalizeSettings(input: unknown): AppSettings | null {
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const hotLimit = parseLimit(
    record.hotLimit ??
      record.newsLimit ??
      record.news_limit ??
      DEFAULT_SETTINGS.hotLimit
  );
  const searchLimit = parseLimit(
    record.searchLimit ??
      record.search_limit ??
      DEFAULT_SETTINGS.searchLimit
  );
  if (hotLimit === null || searchLimit === null) return null;

  const categoryLimits = parseCategoryLimits(
    record.categoryLimits ??
      record.category_limits ??
      DEFAULT_SETTINGS.categoryLimits
  );
  if (!categoryLimits) return null;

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
  return {
    hotLimit,
    searchLimit,
    categoryLimits,
    refreshInterval,
    foldDurationSec,
  };
}
