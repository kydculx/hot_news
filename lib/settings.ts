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
}

export async function readAppSettings(): Promise<AppSettings> {
  const config = getSupabaseConfig();
  if (!config) return { ...DEFAULT_SETTINGS };
  try {
    const rows = await supabaseGet<SettingsRow[]>(
      config,
      "/rest/v1/app_settings?id=eq.1&select=news_limit,search_limit,refresh_interval"
    );
    const row = rows[0];
    if (!row) return { ...DEFAULT_SETTINGS };
    const normalized = normalizeSettings({
      newsLimit: row.news_limit,
      searchLimit: row.search_limit,
      refreshInterval: row.refresh_interval,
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
      "설정값이 올바르지 않습니다. 갯수는 10~30, 주기는 10~3600초 사이의 정수여야 합니다."
    );
  }
  await supabaseUpsert(config, "/rest/v1/app_settings?on_conflict=id", [
    {
      id: 1,
      news_limit: settings.newsLimit,
      search_limit: settings.searchLimit,
      refresh_interval: settings.refreshInterval,
      updated_at: new Date().toISOString(),
    },
  ]);
  return settings;
}
