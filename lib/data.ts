import { promises as fs } from "fs";
import path from "path";

import { articleId } from "./articles";
import { CATEGORY_LABELS, normalizeCategoryKey } from "./categories";
import { parseCategoryLimits } from "./inventory-limits";
import { readAppSettings } from "./settings";
import { getSupabaseConfig, supabaseGet } from "./supabase";
import type { AppData, BreakingNewsItem, Item, Mode } from "./types";

interface InventoryStateRow {
  id: number;
  updated_at?: string;
  synced_at?: string;
  meta?: Record<string, unknown>;
}

interface InventoryItemRow {
  mode: string;
  keyword: string;
  position: number;
  rank: number;
  data: Item;
  updated_at?: string;
}

interface InventoryListRow {
  mode: string;
  keyword: string;
  position: number;
  rank: number;
  updated_at?: string;
  title?: string | null;
  aiTitle?: string | null;
  url?: string | null;
  image?: string | null;
  state?: string | null;
  delta?: string | number | null;
  category?: string | null;
  categoryLabel?: string | null;
  urlSource?: string | null;
  sources?: unknown;
  score?: string | number | null;
}

function readBreaking(value: unknown): BreakingNewsItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: BreakingNewsItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const title = typeof row.title === "string" ? row.title.trim() : "";
    const url = typeof row.url === "string" ? row.url.trim() : "";
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const source =
      typeof row.source === "string" && row.source.trim()
        ? row.source.trim()
        : undefined;
    const publishedAt =
      typeof row.publishedAt === "string" && row.publishedAt.trim()
        ? row.publishedAt.trim()
        : undefined;
    items.push({
      title,
      url,
      ...(source ? { source } : {}),
      ...(publishedAt ? { publishedAt } : {}),
    });
    if (items.length >= 20) break;
  }
  return items.length ? items : undefined;
}

function normalizeItem(row: InventoryItemRow): Item {
  const mode: Mode = row.mode === "search" ? "search" : "news";
  const category = normalizeCategoryKey(row.data?.category);
  return {
    ...row.data,
    keyword: row.data?.keyword || row.keyword,
    rank: row.data?.rank ?? row.rank,
    category,
    categoryLabel: row.data?.categoryLabel || CATEGORY_LABELS[category],
    mode,
  };
}

function normalizeListRow(row: InventoryListRow): Item {
  const item: Item = {
    keyword: row.keyword || "",
    rank: row.rank,
    mode: row.mode === "search" ? "search" : "news",
    category: normalizeCategoryKey(row.category),
  };
  if (typeof row.title === "string" && row.title) item.title = row.title;
  if (typeof row.aiTitle === "string" && row.aiTitle) item.aiTitle = row.aiTitle;
  if (typeof row.url === "string" && row.url) item.url = row.url;
  if (typeof row.image === "string" && row.image) item.image = row.image;
  if (typeof row.state === "string" && row.state) item.state = row.state;
  if (typeof row.categoryLabel === "string" && row.categoryLabel) {
    item.categoryLabel = row.categoryLabel;
  } else {
    item.categoryLabel = CATEGORY_LABELS[item.category as keyof typeof CATEGORY_LABELS];
  }
  if (typeof row.urlSource === "string" && row.urlSource) {
    item.urlSource = row.urlSource;
  }
  if (
    row.delta !== null &&
    row.delta !== undefined &&
    String(row.delta).trim() !== ""
  ) {
    const delta = Number(row.delta);
    if (Number.isFinite(delta)) item.delta = delta;
  }
  if (Array.isArray(row.sources)) {
    const sources = row.sources.filter(
      (source): source is string => typeof source === "string" && source.length > 0
    );
    if (sources.length) item.sources = sources;
  }
  if (row.score !== null && row.score !== undefined && String(row.score).trim() !== "") {
    const score = Number(row.score);
    if (Number.isFinite(score)) item.score = score;
  }
  return item;
}

function markHotItems(items: Item[], hotLimit: number): Item[] {
  const limit = Math.max(0, Math.min(30, Math.floor(Number(hotLimit) || 0)));
  const ranked = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const scoreDiff = (Number(b.item.score) || 0) - (Number(a.item.score) || 0);
      if (scoreDiff !== 0) return scoreDiff;
      const sourceDiff =
        (b.item.sources?.length ?? 0) - (a.item.sources?.length ?? 0);
      if (sourceDiff !== 0) return sourceDiff;
      const rankDiff = (Number(a.item.rank) || 999) - (Number(b.item.rank) || 999);
      if (rankDiff !== 0) return rankDiff;
      return a.index - b.index;
    });
  const hotRanks = new Map<Item, number>();
  ranked.slice(0, limit).forEach((entry, index) => {
    hotRanks.set(entry.item, index + 1);
  });
  return items.map((item) => ({
    ...item,
    hot: hotRanks.has(item),
    hotRank: hotRanks.get(item),
  }));
}

function hasBodySummary(item: Item): boolean {
  const summary = typeof item.aiSummary === "string" ? item.aiSummary.trim() : "";
  const title = typeof item.aiTitle === "string" ? item.aiTitle.trim() : "";
  return summary.length > 0 && title.length > 0;
}

function filterSummarizedData(data: AppData): AppData {
  const items = (data.items ?? []).filter(hasBodySummary);
  const rawSearch = data.searchCombined ?? data.search;
  const filteredSearch = rawSearch
    ? { ...rawSearch, items: (rawSearch.items ?? []).filter(hasBodySummary) }
    : undefined;
  return {
    ...data,
    items,
    ...(filteredSearch
      ? { searchCombined: filteredSearch, search: filteredSearch }
      : {}),
  };
}

/**
 * 같은 position에 행이 둘 이상 보이면(동기화 중 과도기 상태) 가장 최근 행만 남긴다.
 * 타일 배치가 일시적으로 바뀌지 않도록 하기 위함이다.
 */
function uniqueByPosition<T extends { position: number }>(
  rows: T[]
): T[] {
  const seen = new Set<number>();
  const result: T[] = [];
  for (const row of rows) {
    const position = Number(row.position);
    if (seen.has(position)) continue;
    seen.add(position);
    result.push(row);
  }
  return result.sort((a, b) => Number(a.position) - Number(b.position));
}

function buildSupabaseData(
  state: InventoryStateRow | undefined,
  news: Item[],
  search: Item[]
): AppData | null {
  if (!state || (!news.length && !search.length)) return null;
  const meta = state.meta ?? {};
  const metaString = (key: string): string | undefined =>
    typeof meta[key] === "string" ? (meta[key] as string) : undefined;
  const updatedAt =
    metaString("updatedAt") ??
    metaString("newsUpdatedAt") ??
    state.updated_at ??
    "";
  const searchUpdatedAt = metaString("searchUpdatedAt") ?? updatedAt;
  const serverUpdatedAt =
    typeof state.synced_at === "string" && state.synced_at.trim()
      ? state.synced_at
      : updatedAt;
  const categoryLimits = parseCategoryLimits(meta.categoryLimits) ?? undefined;

  return {
    updatedAt,
    serverUpdatedAt,
    categoryLimits,
    source: metaString("source"),
    sourceNames:
      meta.sourceNames && typeof meta.sourceNames === "object"
        ? (meta.sourceNames as Record<string, string>)
        : undefined,
    items: news,
    breaking: readBreaking(meta.breaking),
    searchCombined: {
      source: metaString("searchSource"),
      sourceName: metaString("searchSourceName") ?? "키워드",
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
}

const INVENTORY_STATE_QUERY =
  "/rest/v1/inventory_state?id=eq.1&select=id,updated_at,synced_at,meta";

// 홈 목록에는 긴 본문(aiSummary/content 등)을 가져오지 않고 타일에 필요한 필드만 요청한다.
const INVENTORY_LIST_SELECT = [
  "mode",
  "keyword",
  "position",
  "rank",
  "updated_at",
  "data->>title",
  "data->>aiTitle",
  "data->>url",
  "data->>image",
  "data->>state",
  "data->>delta",
  "data->>category",
  "data->>categoryLabel",
  "data->>urlSource",
  "data->sources",
  "data->>score",
].join(",");

async function readSupabaseData(revalidate = 60): Promise<AppData | null> {
  const config = getSupabaseConfig();
  if (!config) return null;

  const [states, rows] = await Promise.all([
    supabaseGet<InventoryStateRow[]>(config, INVENTORY_STATE_QUERY, {
      revalidate,
    }),
    supabaseGet<InventoryItemRow[]>(
      config,
      "/rest/v1/inventory_items?select=mode,keyword,position,rank,data,updated_at&order=mode.asc,position.asc,updated_at.desc",
      { revalidate }
    ),
  ]);

  const news = uniqueByPosition(
    rows.filter((row) => row.mode === "news")
  ).map(normalizeItem);
  const search = uniqueByPosition(
    rows.filter((row) => row.mode === "search")
  ).map(normalizeItem);
  return buildSupabaseData(states[0], news, search);
}

async function readSupabaseListData(
  revalidate = 60,
  fresh = false
): Promise<AppData | null> {
  const config = getSupabaseConfig();
  if (!config) return null;

  const params = new URLSearchParams({
    select: INVENTORY_LIST_SELECT,
    order: "mode.asc,position.asc,updated_at.desc",
  });
  // aiSummary/aiTitle이 없는 미완성 행은 홈 목록에서 제외한다.
  params.append("data->>aiSummary", "not.is.null");
  params.append("data->>aiTitle", "not.is.null");
  const listQuery = `/rest/v1/inventory_items?${params.toString()}`;

  const [states, rows] = await Promise.all([
    supabaseGet<InventoryStateRow[]>(config, INVENTORY_STATE_QUERY, {
      revalidate,
      fresh,
    }),
    supabaseGet<InventoryListRow[]>(config, listQuery, { revalidate, fresh }),
  ]);

  const news = uniqueByPosition(
    rows.filter((row) => row.mode === "news")
  ).map(normalizeListRow);
  const search = uniqueByPosition(
    rows.filter((row) => row.mode === "search")
  ).map(normalizeListRow);
  return buildSupabaseData(states[0], news, search);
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
function withArticleIds(items: Item[], mode: Mode): Item[] {
  return items.map((item) => ({
    ...item,
    mode,
    category: normalizeCategoryKey(item.category),
    articleId: item.keyword ? articleId(mode, item.keyword) : undefined,
  }));
}

function attachArticleIds(data: AppData): AppData {
  const rawSearch = data.searchCombined ?? data.search;
  const searchItems = rawSearch?.items ?? [];
  const newsItems = withArticleIds(data.items ?? [], "news");
  const searchWithIds = withArticleIds(searchItems, "search");
  const search = rawSearch
    ? { ...rawSearch, items: searchWithIds }
    : undefined;
  return {
    ...data,
    items: newsItems,
    ...(search ? { searchCombined: search, search } : {}),
  };
}

/**
 * 홈 목록 API/초기 화면용 최소 필드만 남긴다.
 * 긴 본문(aiSummary/content/summary), 원문 메타, 관련 기사·영상 등은
 * 기사 상세(/api/articles/[id], /news/[id])에서만 내려준다.
 */
export function toHomeListData(data: AppData): AppData {
  const trimItem = (item: Item): Item => ({
    keyword: item.keyword,
    mode: item.mode,
    hot: item.hot,
    hotRank: item.hotRank,
    articleId: item.articleId,
    rank: item.rank,
    title: item.title,
    aiTitle: item.aiTitle,
    url: item.url,
    image: item.image,
    state: item.state,
    delta: item.delta,
    category: item.category,
    categoryLabel: item.categoryLabel,
    score: item.score,
    sources: item.sources,
    urlSource: item.urlSource,
  });
  const rawSearch = data.searchCombined ?? data.search;
  const search = rawSearch
    ? {
        source: rawSearch.source,
        sourceName: rawSearch.sourceName,
        updatedAt: rawSearch.updatedAt,
        items: (rawSearch.items ?? []).map(trimItem),
      }
    : undefined;
  return {
    updatedAt: data.updatedAt,
    serverUpdatedAt: data.serverUpdatedAt,
    foldDurationMs: data.foldDurationMs,
    newsLimit: data.newsLimit,
    searchLimit: data.searchLimit,
    hotLimit: data.hotLimit,
    categoryLimits: data.categoryLimits,
    source: data.source,
    items: (data.items ?? []).map(trimItem),
    breaking: data.breaking,
    ...(search ? { searchCombined: search, search } : {}),
  };
}

export async function readHomeListData(
  revalidate = 60,
  options?: { fresh?: boolean }
): Promise<AppData> {
  const fresh = options?.fresh === true;
  let data: AppData;
  try {
    const remote = await readSupabaseListData(revalidate, fresh);
    data = remote ?? filterSummarizedData(await readLocalData());
  } catch (error) {
    console.warn(
      "[supabase] list read failed, falling back to keywords.json:",
      error instanceof Error ? error.message : String(error)
    );
    data = filterSummarizedData(await readLocalData());
  }
  const settings = await readAppSettings(revalidate, fresh);
  const attached = attachArticleIds({
    ...data,
    foldDurationMs: Math.round(settings.foldDurationSec * 1000),
    categoryLimits: settings.categoryLimits,
    hotLimit: settings.hotLimit,
    newsLimit: settings.hotLimit,
    searchLimit: settings.searchLimit,
  });
  return toHomeListData({
    ...attached,
    items: markHotItems(attached.items ?? [], settings.hotLimit),
  });
}

export async function readAppData(revalidate = 60): Promise<AppData> {
  let data: AppData;
  try {
    const remote = await readSupabaseData(revalidate);
    data = filterSummarizedData(remote ?? (await readLocalData()));
  } catch (error) {
    console.warn(
      "[supabase] read failed, falling back to keywords.json:",
      error instanceof Error ? error.message : String(error)
    );
    data = filterSummarizedData(await readLocalData());
  }
  const settings = await readAppSettings(revalidate);
  const attached = attachArticleIds({
    ...data,
    foldDurationMs: Math.round(settings.foldDurationSec * 1000),
    categoryLimits: settings.categoryLimits,
    hotLimit: settings.hotLimit,
    newsLimit: settings.hotLimit,
    searchLimit: settings.searchLimit,
  });
  return {
    ...attached,
    items: markHotItems(attached.items ?? [], settings.hotLimit),
  };
}

export function hasSupabaseConfig(): boolean {
  return getSupabaseConfig() !== null;
}
