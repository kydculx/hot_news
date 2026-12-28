import {
  DEFAULT_SETTINGS,
  INVENTORY_MAX,
  categoryLimitsTotal,
  normalizeSettings,
  parseCategoryLimits,
} from "./inventory-limits";
import type { AppSettings } from "./inventory-limits";
import { CATEGORY_KEYS } from "./categories";
import { getSupabaseConfig, supabaseGet, supabasePatch, supabaseUpsert } from "./supabase";

interface SettingsRow {
  news_limit: number;
  search_limit: number;
  refresh_interval: number;
  fold_duration_ms?: number;
}

interface StateMetaRow {
  meta?: Record<string, unknown>;
}

function legacyTotalLimit(settings: AppSettings): number {
  const total = categoryLimitsTotal(settings.categoryLimits);
  return Math.max(10, Math.min(INVENTORY_MAX, total));
}

export async function readAppSettings(
  revalidate = 60,
  fresh = false
): Promise<AppSettings> {
  const config = getSupabaseConfig();
  if (!config) return { ...DEFAULT_SETTINGS, categoryLimits: { ...DEFAULT_SETTINGS.categoryLimits } };
  try {
    let rows: SettingsRow[];
    try {
      rows = await supabaseGet<SettingsRow[]>(
        config,
        "/rest/v1/app_settings?id=eq.1&select=news_limit,search_limit,refresh_interval,fold_duration_ms",
        { revalidate, fresh }
      );
    } catch {
      // fold_duration_ms 컬럼 추가 전(마이그레이션 전) 호환
      rows = await supabaseGet<SettingsRow[]>(
        config,
        "/rest/v1/app_settings?id=eq.1&select=news_limit,search_limit,refresh_interval",
        { revalidate, fresh }
      );
    }
    let meta: Record<string, unknown> = {};
    try {
      const stateRows = await supabaseGet<StateMetaRow[]>(
        config,
        "/rest/v1/inventory_state?id=eq.1&select=meta",
        { revalidate, fresh }
      );
      const rawMeta = stateRows[0]?.meta;
      if (rawMeta && typeof rawMeta === "object") {
        meta = rawMeta;
      }
    } catch {
      // 메타 조회 실패 시 기본 카테고리 갯수 사용
    }
    const row = rows[0];
    const foldMs =
      row?.fold_duration_ms === undefined
        ? Math.round(DEFAULT_SETTINGS.foldDurationSec * 1000)
        : Number(row.fold_duration_ms);
    const categoryLimits =
      parseCategoryLimits(meta.categoryLimits) ??
      parseCategoryLimits(DEFAULT_SETTINGS.categoryLimits) ??
      DEFAULT_SETTINGS.categoryLimits;
    const normalized = normalizeSettings({
      categoryLimits,
      refreshInterval: row?.refresh_interval ?? DEFAULT_SETTINGS.refreshInterval,
      foldDurationSec: foldMs / 1000,
    });
    return normalized ?? { ...DEFAULT_SETTINGS, categoryLimits: { ...DEFAULT_SETTINGS.categoryLimits } };
  } catch (error) {
    console.warn(
      "[supabase] settings read failed, using defaults:",
      error instanceof Error ? error.message : String(error)
    );
    return { ...DEFAULT_SETTINGS, categoryLimits: { ...DEFAULT_SETTINGS.categoryLimits } };
  }
}

export async function saveAppSettings(input: unknown): Promise<AppSettings> {
  const config = getSupabaseConfig();
  if (!config) {
    throw new Error("Supabase 환경변수가 설정되지 않았습니다.");
  }
  const settings = normalizeSettings(input);
  if (!settings) {
    throw new Error(
      "설정값이 올바르지 않습니다. 카테고리별 갯수는 0~10, 합계는 1~30이어야 하고, 주기는 10~3600초, 접힘 시간은 0.1초 이상이어야 합니다."
    );
  }
  const totalLimit = legacyTotalLimit(settings);
  await supabaseUpsert(config, "/rest/v1/app_settings?on_conflict=id", [
    {
      id: 1,
      news_limit: totalLimit,
      search_limit: totalLimit,
      refresh_interval: settings.refreshInterval,
      fold_duration_ms: Math.round(settings.foldDurationSec * 1000),
      updated_at: new Date().toISOString(),
    },
  ]);
  const stateRows = await supabaseGet<StateMetaRow[]>(
    config,
    "/rest/v1/inventory_state?id=eq.1&select=meta",
    { fresh: true }
  );
  const existing = stateRows[0]?.meta;
  const meta: Record<string, unknown> =
    existing && typeof existing === "object" ? { ...existing } : {};
  meta.categoryLimits = { ...settings.categoryLimits };
  meta.crawlCategories = CATEGORY_KEYS.filter(
    (key) => (settings.categoryLimits[key] ?? 0) > 0
  );
  await supabasePatch(config, "/rest/v1/inventory_state?id=eq.1", { meta });
  return settings;
}
