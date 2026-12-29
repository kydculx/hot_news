import { promises as fs } from "fs";
import path from "path";

import { articleId } from "./articles";
import { CATEGORY_LABELS, normalizeCategoryKey } from "./categories";
import { parseCategoryLimits } from "./inventory-limits";
import {
  rankSearchItems,
  sanitizeSearchToken,
  searchTokens,
} from "./search-match";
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
    categoryLabel: CATEGORY_LABELS[category],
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
  item.categoryLabel = CATEGORY_LABELS[item.category as keyof typeof CATEGORY_LABELS];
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

const SEARCH_CANDIDATE_LIMIT = 200;
const SEARCH_ARTICLES_LIMIT = 300;
const SEARCH_CACHE_TTL_MS = 20_000;
const SEARCH_CACHE_LIMIT = 100;
const searchResultCache = new Map<
  string,
  { result: InventorySearchResult; expiresAt: number }
>();

export interface InventorySearchResult {
  items: Item[];
  total: number;
}

interface ArticleSearchRow {
  id: string;
  mode: string;
  keyword: string;
  title?: string | null;
  aiTitle?: string | null;
  image?: string | null;
  category?: string | null;
  categoryLabel?: string | null;
  url?: string | null;
  urlSource?: string | null;
  state?: string | null;
  rank?: string | number | null;
  score?: string | number | null;
  delta?: string | number | null;
  sources?: unknown;
}

function buildSearchPostgrestFilter(tokens: string[]): {
  key: "or" | "and";
  value: string;
} {
  const group = (token: string) => {
    const pattern = `*${token}*`;
    return `(keyword.ilike.${pattern},data->>title.ilike.${pattern},data->>aiTitle.ilike.${pattern},data->>categoryLabel.ilike.${pattern})`;
  };
  if (tokens.length === 1) {
    return { key: "or", value: group(tokens[0]) };
  }
  return {
    key: "and",
    value: `(${tokens.map((token) => `or${group(token)}`).join(",")})`,
  };
}

function searchItemKey(item: Item): string {
  return `${item.mode ?? "news"}:${item.keyword.trim().toLowerCase()}`;
}

async function searchInventoryCandidates(
  config: NonNullable<ReturnType<typeof getSupabaseConfig>>,
  tokens: string[]
): Promise<Item[]> {
  const params = new URLSearchParams({
    select: INVENTORY_LIST_SELECT,
    order: "mode.asc,position.asc,updated_at.desc",
    limit: String(SEARCH_CANDIDATE_LIMIT),
  });
  params.append("data->>aiSummary", "not.is.null");
  params.append("data->>aiTitle", "not.is.null");
  const filter = buildSearchPostgrestFilter(tokens);
  params.set(filter.key, filter.value);

  const rows = await supabaseGet<InventoryListRow[]>(
    config,
    `/rest/v1/inventory_items?${params.toString()}`,
    { revalidate: 20 }
  );

  const items: Item[] = [];
  const seenPosition = new Set<string>();
  for (const row of rows) {
    const mode: Mode = row.mode === "search" ? "search" : "news";
    const positionKey = `${mode}:${String(row.position)}`;
    if (seenPosition.has(positionKey)) continue;
    seenPosition.add(positionKey);
    const item = normalizeListRow({ ...row, mode });
    if (!item.keyword) continue;
    item.articleId = articleId(mode, item.keyword);
    items.push(item);
  }
  return items;
}

function normalizeArticleSearchRow(row: ArticleSearchRow): Item | null {
  const keyword = String(row.keyword || "").trim();
  if (!keyword) return null;
  const mode: Mode = row.mode === "search" ? "search" : "news";
  const category = normalizeCategoryKey(row.category);
  const item: Item = {
    keyword,
    mode,
    rank: Number(row.rank) || 0,
    category,
    categoryLabel:
      String(row.categoryLabel || "").trim() || CATEGORY_LABELS[category],
    articleId: row.id || articleId(mode, keyword),
  };
  if (typeof row.title === "string" && row.title.trim()) {
    item.title = row.title;
  }
  if (typeof row.aiTitle === "string" && row.aiTitle.trim()) {
    item.aiTitle = row.aiTitle;
  }
  if (typeof row.image === "string" && row.image.trim()) {
    item.image = row.image;
  }
  if (typeof row.url === "string" && row.url.trim()) {
    item.url = row.url;
  }
  if (typeof row.urlSource === "string" && row.urlSource.trim()) {
    item.urlSource = row.urlSource;
  }
  if (typeof row.state === "string" && row.state.trim()) {
    item.state = row.state;
  }
  if (row.score !== null && row.score !== undefined) {
    const score = Number(row.score);
    if (Number.isFinite(score)) item.score = score;
  }
  if (row.delta !== null && row.delta !== undefined) {
    const delta = Number(row.delta);
    if (Number.isFinite(delta)) item.delta = delta;
  }
  if (Array.isArray(row.sources)) {
    const sources = row.sources.filter(
      (source): source is string =>
        typeof source === "string" && source.length > 0
    );
    if (sources.length) item.sources = sources;
  }
  return item;
}

async function searchArticleCandidates(
  config: NonNullable<ReturnType<typeof getSupabaseConfig>>,
  tokens: string[]
): Promise<Item[]> {
  const params = new URLSearchParams({
    select: [
      "id",
      "mode",
      "keyword",
      "data->>title",
      "data->>aiTitle",
      "data->>image",
      "data->>category",
      "data->>categoryLabel",
      "data->>url",
      "data->>urlSource",
      "data->>state",
      "data->>rank",
      "data->>score",
      "data->>delta",
      "data->sources",
    ].join(","),
    order: "updated_at.desc",
    limit: String(SEARCH_ARTICLES_LIMIT),
  });
  params.append("data->>aiTitle", "not.is.null");
  params.append("data->>aiSummary", "not.is.null");
  const filter = buildSearchPostgrestFilter(tokens);
  params.set(filter.key, filter.value);

  const rows = await supabaseGet<ArticleSearchRow[]>(
    config,
    `/rest/v1/articles?${params.toString()}`,
    { revalidate: 20 }
  );
  const items: Item[] = [];
  for (const row of rows) {
    const item = normalizeArticleSearchRow(row);
    if (item) items.push(item);
  }
  return items;
}

async function searchSupabaseAll(query: string): Promise<Item[]> {
  const config = getSupabaseConfig();
  if (!config) throw new Error("Supabase 환경변수가 설정되지 않았습니다.");
  const safeTokens = searchTokens(query)
    .map(sanitizeSearchToken)
    .filter(Boolean)
    .slice(0, 5);
  if (!safeTokens.length) return [];

  const settled = await Promise.allSettled([
    searchInventoryCandidates(config, safeTokens),
    searchArticleCandidates(config, safeTokens),
  ]);
  const collected: Item[] = [];
  let failures = 0;
  for (const outcome of settled) {
    if (outcome.status === "fulfilled") {
      collected.push(...outcome.value);
    } else {
      failures += 1;
      console.warn(
        "[supabase] search source failed:",
        outcome.reason instanceof Error
          ? outcome.reason.message
          : String(outcome.reason)
      );
    }
  }
  if (failures === settled.length) {
    throw new Error("모든 검색 소스 조회에 실패했습니다.");
  }
  const deduped: Item[] = [];
  const seen = new Set<string>();
  for (const item of collected) {
    const key = searchItemKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  return deduped;
}

/**
 * 현재 인벤토리와 아카이브된 전체 기사(articles)를 Supabase에서 직접 조회해 검색한다.
 * 검색어별 결과를 짧게 메모리 캐시하고, 원격 조회 실패 시 홈 목록 조회 결과로 폴백한다.
 */
export async function searchInventoryItems(
  rawQuery: string
): Promise<InventorySearchResult> {
  const query = String(rawQuery || "").trim().slice(0, 80);
  const safeTokens = searchTokens(query)
    .map(sanitizeSearchToken)
    .filter(Boolean)
    .slice(0, 5);
  if (!safeTokens.length) return { items: [], total: 0 };
  const rankQuery = safeTokens.join(" ");
  const cacheKey = rankQuery;
  const cached = searchResultCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAt > Date.now()) return cached.result;
    searchResultCache.delete(cacheKey);
  }

  let result: InventorySearchResult | null = null;
  let usedFallback = false;
  if (getSupabaseConfig()) {
    try {
      const candidates = await searchSupabaseAll(rankQuery);
      result = rankSearchItems(candidates, rankQuery);
    } catch (error) {
      console.warn(
        "[supabase] search query failed, falling back to list filter:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  if (!result) {
    const data = await readHomeListData(20).catch(() => null);
    if (!data) {
      throw new Error("검색 데이터를 불러오지 못했습니다.");
    }
    usedFallback = true;
    const all: Item[] = [];
    const seen = new Set<string>();
    const sources: Item[][] = [
      data.items ?? [],
      data.searchCombined?.items ?? data.search?.items ?? [],
    ];
    for (const source of sources) {
      for (const item of source) {
        const mode: Mode = item.mode ?? "news";
        const key = searchItemKey({ ...item, mode });
        if (!item.keyword || seen.has(key)) continue;
        seen.add(key);
        all.push(mode === item.mode ? item : { ...item, mode });
      }
    }
    result = rankSearchItems(all, rankQuery);
  }

  if (!usedFallback) {
    searchResultCache.set(cacheKey, {
      result,
      expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
    });
    if (searchResultCache.size > SEARCH_CACHE_LIMIT) {
      const oldest = searchResultCache.keys().next().value;
      if (oldest !== undefined) searchResultCache.delete(oldest);
    }
  }
  return result;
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
