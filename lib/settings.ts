import {
  DEFAULT_SETTINGS,
  normalizeSettings,
} from "./inventory-limits";
import type { AppSettings } from "./inventory-limits";
import { getSupabaseConfig, supabaseGet, supabaseUpsert } from "./supabase";

interface SettingsRow {
  news_limit: number;
  search_limit: number;
  refresh_interval: number;
  fold_duration_ms?: number;
}

export async function readAppSettings(
  revalidate = 60,
  fresh = false
): Promise<AppSettings> {
  const config = getSupabaseConfig();
  if (!config) return { ...DEFAULT_SETTINGS };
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
    const row = rows[0];
    if (!row) return { ...DEFAULT_SETTINGS };
    const foldMs =
      row.fold_duration_ms === undefined
        ? Math.round(DEFAULT_SETTINGS.foldDurationSec * 1000)
        : Number(row.fold_duration_ms);
    const normalized = normalizeSettings({
      newsLimit: row.news_limit,
      searchLimit: row.search_limit,
      refreshInterval: row.refresh_interval,
      foldDurationSec: foldMs / 1000,
    });
    return normalized ?? { ...DEFAULT_SETTINGS };
  } catch (error) {
    console.warn(
      "[supabase] settings read failed, using defaults:",
      error instanceof Error ? error.message : String(error)
    );
    return { ...DEFAULT_SETTINGS };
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
      "설정값이 올바르지 않습니다. 갯수는 10~30, 주기는 10~3600초, 접힘 시간은 0.1초 이상이어야 합니다."
    );
  }
  await supabaseUpsert(config, "/rest/v1/app_settings?on_conflict=id", [
    {
      id: 1,
      news_limit: settings.newsLimit,
      search_limit: settings.searchLimit,
      refresh_interval: settings.refreshInterval,
      fold_duration_ms: Math.round(settings.foldDurationSec * 1000),
      updated_at: new Date().toISOString(),
    },
  ]);
  return settings;
}
