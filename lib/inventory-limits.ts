import {
  CATEGORY_KEYS,
  normalizeCategoryKey,
} from "./categories";
import type { ContentCategory } from "./categories";

export interface AppSettings {
  categoryLimits: Record<ContentCategory, number>;
  refreshInterval: number;
  foldDurationSec: number;
}

export const INVENTORY_MAX = 30;
export const CATEGORY_LIMIT_MIN = 0;
export const CATEGORY_LIMIT_MAX = 10;
export const DEFAULT_CATEGORY_LIMITS: Record<ContentCategory, number> = {
  politics: 2,
  world: 2,
  tech: 2,
  culture: 2,
  economy: 2,
  realestate: 2,
  society: 3,
  health: 1,
  education: 1,
  etc: 1,
};
export const DEFAULT_SLOT_COUNT = Object.values(
  DEFAULT_CATEGORY_LIMITS
).reduce((sum, value) => sum + value, 0);
export const REFRESH_INTERVAL_MIN = 10;
export const REFRESH_INTERVAL_MAX = 3600;
export const FOLD_DURATION_MIN = 0.1;
export const DEFAULT_SETTINGS: AppSettings = {
  categoryLimits: { ...DEFAULT_CATEGORY_LIMITS },
  refreshInterval: 60,
  foldDurationSec: 1.44,
};

export function parseCategoryLimit(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value.trim()) : Number(value);
  if (
    !Number.isInteger(n) ||
    n < CATEGORY_LIMIT_MIN ||
    n > CATEGORY_LIMIT_MAX
  ) {
    return null;
  }
  return n;
}

export function parseCategoryLimits(
  input: unknown
): Record<ContentCategory, number> | null {
  if (!input || typeof input !== "object") return null;
  let record: Record<string, unknown>;
  if (Array.isArray(input)) {
    return null;
  } else {
    record = input as Record<string, unknown>;
  }
  const out = {} as Record<ContentCategory, number>;
  let total = 0;
  for (const key of CATEGORY_KEYS) {
    const raw =
      record[key] ??
      record[normalizeCategoryKey(key)] ??
      record[key.toUpperCase()];
    if (raw === undefined || raw === null || raw === "") {
      out[key] = 0;
      continue;
    }
    const parsed = parseCategoryLimit(raw);
    if (parsed === null) return null;
    out[key] = parsed;
    total += parsed;
  }
  if (total < 1 || total > INVENTORY_MAX) return null;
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
  const categoryLimits = parseCategoryLimits(
    record.categoryLimits ??
      record.category_limits ??
      readLegacyCategoryLimits(record)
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
  return { categoryLimits, refreshInterval, foldDurationSec };
}

/** categoryLimits가 없던 이전 요청은 기본 카테고리 갯수로 변환한다. */
function readLegacyCategoryLimits(record: Record<string, unknown>): unknown {
  if (
    record.newsLimit !== undefined ||
    record.news_limit !== undefined ||
    record.searchLimit !== undefined ||
    record.search_limit !== undefined
  ) {
    return { ...DEFAULT_CATEGORY_LIMITS };
  }
  return undefined;
}
