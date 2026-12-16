import { promises as fs } from "fs";
import path from "path";

import { readAppSettings } from "./settings";
import { getSupabaseConfig, supabaseGet } from "./supabase";
import type { AppData, Item } from "./types";

interface InventoryStateRow {
  id: number;
  updated_at?: string;
  meta?: Record<string, unknown>;
}

interface InventoryItemRow {
  mode: string;
  keyword: string;
  position: number;
  rank: number;
  data: Item;
}

function normalizeItem(row: InventoryItemRow): Item {
  return {
    ...row.data,
    keyword: row.data?.keyword || row.keyword,
    rank: row.data?.rank ?? row.rank,
  };
}

async function readSupabaseData(): Promise<AppData | null> {
  const config = getSupabaseConfig();
  if (!config) return null;

  const [states, rows] = await Promise.all([
    supabaseGet<InventoryStateRow[]>(
      config,
      "/rest/v1/inventory_state?id=eq.1&select=id,updated_at,meta"
    ),
    supabaseGet<InventoryItemRow[]>(
      config,
      "/rest/v1/inventory_items?select=mode,keyword,position,rank,data&order=mode.asc,position.asc"
    ),
  ]);

  const state = states[0];
  if (!state || !rows.length) return null;

  const news = rows
    .filter((row) => row.mode === "news")
    .sort((a, b) => a.position - b.position)
    .map(normalizeItem);
  const search = rows
    .filter((row) => row.mode === "search")
    .sort((a, b) => a.position - b.position)
    .map(normalizeItem);
  if (!news.length && !search.length) return null;

  const meta = state.meta ?? {};
  const metaString = (key: string): string | undefined =>
    typeof meta[key] === "string" ? (meta[key] as string) : undefined;
  const updatedAt =
    metaString("updatedAt") ??
    metaString("newsUpdatedAt") ??
    state.updated_at ??
    "";
  const searchUpdatedAt = metaString("searchUpdatedAt") ?? updatedAt;

  const data: AppData = {
    updatedAt,
    source: metaString("source"),
    sourceNames:
      meta.sourceNames && typeof meta.sourceNames === "object"
        ? (meta.sourceNames as Record<string, string>)
        : undefined,
    items: news,
    searchCombined: {
      source: metaString("searchSource"),
      sourceName: metaString("searchSourceName") ?? "실시간 검색",
      updatedAt: searchUpdatedAt,
      items: search,
    },
    stats:
      meta.stats && typeof meta.stats === "object"
        ? (meta.stats as Record<string, number>)
        : undefined,
    sourceStatus:
      meta.sourceStatus && typeof meta.sourceStatus === "object"
        ? (meta.sourceStatus as Record<string, unknown>)
        : undefined,
    errors: Array.isArray(meta.errors) ? meta.errors.map(String) : undefined,
  };
  return data;
}

async function readLocalData(): Promise<AppData> {
  const file = path.join(process.cwd(), "keywords.json");
  const raw = await fs.readFile(file, "utf8");
  return JSON.parse(raw) as AppData;
}

/**
 * 최신 데이터를 읽는다.
 * Supabase 환경변수가 설정되어 있으면 인벤토리 테이블(inventory_items)에서
 * 항목을 읽어 조합하고, 없거나 실패하면 로컬 keywords.json으로 폴백한다.
 */
export async function readAppData(): Promise<AppData> {
  let data: AppData;
  try {
    const remote = await readSupabaseData();
    data = remote ?? (await readLocalData());
  } catch (error) {
    console.warn(
      "[supabase] read failed, falling back to keywords.json:",
      error instanceof Error ? error.message : String(error)
    );
    data = await readLocalData();
  }
  const settings = await readAppSettings();
  return { ...data, foldDurationMs: Math.round(settings.foldDurationSec * 1000) };
}

export function hasSupabaseConfig(): boolean {
  return getSupabaseConfig() !== null;
}
