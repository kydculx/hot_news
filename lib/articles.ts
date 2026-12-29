import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { getSupabaseConfig, supabaseGet, supabaseUpsert } from "./supabase";
import type { AppData, Item, Mode } from "./types";

export interface ArticleRecord {
  id: string;
  mode: Mode;
  keyword: string;
  data: Item;
  first_seen_at?: string;
  updated_at?: string;
}

const ARTICLE_ID_RE = /^[a-f0-9]{16}$/;

export function articleId(mode: Mode, keyword: string): string {
  return createHash("sha1")
    .update(`${mode}:${keyword.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 16);
}

export function isValidArticleId(id: string): boolean {
  return ARTICLE_ID_RE.test(id);
}

function snapshotItem(item: Item): Item {
  const clean: Item = {
    keyword: String(item.keyword || "").trim().slice(0, 200),
    rank: Number(item.rank) || 0,
  };
  const optionalStringFields = [
    "title",
    "url",
    "urlSource",
    "originalUrl",
    "summary",
    "content",
    "aiTitle",
    "aiSummary",
    "aiSummaryModel",
    "aiSummaryAt",
    "state",
    "traffic",
    "image",
    "imageProvider",
    "category",
    "categoryLabel",
  ] as const;
  for (const field of optionalStringFields) {
    const value = item[field];
    if (typeof value === "string" && value.trim()) {
      clean[field] = value.slice(0, 20000);
    }
  }
  if (Array.isArray(item.sources)) clean.sources = item.sources.slice(0, 20);
  if (Array.isArray(item.related)) clean.related = item.related.slice(0, 12);
  if (Array.isArray(item.videos)) clean.videos = item.videos.slice(0, 6);
  if (item.sourceRanks) clean.sourceRanks = item.sourceRanks;
  if (item.per_source_rank) clean.per_source_rank = item.per_source_rank;
  if (typeof item.delta === "number") clean.delta = item.delta;
  if (typeof item.score === "number") clean.score = item.score;
  if (typeof item.agreement === "number") clean.agreement = item.agreement;
  if (typeof item.mentions === "number") clean.mentions = item.mentions;
  if (typeof item.aiSummaryVersion === "number") {
    clean.aiSummaryVersion = item.aiSummaryVersion;
  }
  return clean;
}

export function hasArticleBody(item: Item): boolean {
  return Boolean(
    String(item.aiSummary || "").trim() ||
      String(item.content || "").trim() ||
      String(item.summary || "").trim()
  );
}

function mergeWithInventory(base: Item, inventory: Item): Item {
  const merged: Item = { ...inventory };
  for (const [key, value] of Object.entries(base)) {
    if (
      value === undefined ||
      value === null ||
      value === "" ||
      (Array.isArray(value) && value.length === 0)
    ) {
      continue;
    }
    (merged as unknown as Record<string, unknown>)[key] = value;
  }
  merged.keyword = String(base.keyword || inventory.keyword || "").trim();
  return merged;
}

interface InventoryReadOptions {
  revalidate?: number;
  fresh?: boolean;
  ignoreErrors?: boolean;
}

interface InventoryIndexRow {
  mode: Mode;
  keyword: string;
}

function findInventoryIndexMatch(
  index: InventoryIndexRow[],
  id: string
): InventoryIndexRow | null {
  for (const row of index) {
    if (!row || !row.keyword) continue;
    if (articleId(row.mode, row.keyword) !== id) continue;
    return row;
  }
  return null;
}

async function readInventoryIndex(
  config: NonNullable<ReturnType<typeof getSupabaseConfig>>,
  options: InventoryReadOptions = {}
): Promise<InventoryIndexRow[]> {
  try {
    return await supabaseGet<InventoryIndexRow[]>(
      config,
      "/rest/v1/inventory_items?select=mode,keyword&order=mode.asc,position.asc",
      {
        revalidate: options.revalidate ?? 60,
        fresh: options.fresh,
      }
    );
  } catch (error) {
    if (options.ignoreErrors) return [];
    throw error;
  }
}

async function readInventoryItem(
  config: NonNullable<ReturnType<typeof getSupabaseConfig>>,
  mode: Mode,
  keyword: string,
  options: InventoryReadOptions = {}
): Promise<Item | null> {
  try {
    const rows = await supabaseGet<
      { mode: Mode; keyword: string; data: Item }[]
    >(
      config,
      `/rest/v1/inventory_items?mode=eq.${encodeURIComponent(
        mode
      )}&keyword=eq.${encodeURIComponent(
        keyword
      )}&select=mode,keyword,data&limit=1`,
      {
        revalidate: options.revalidate ?? 60,
        fresh: options.fresh,
      }
    );
    const row = rows[0];
    if (!row?.data) return null;
    const item = { ...row.data } as Item;
    item.keyword = item.keyword || row.keyword;
    return item;
  } catch (error) {
    if (options.ignoreErrors) return null;
    throw error;
  }
}

async function readArchivedArticle(
  config: NonNullable<ReturnType<typeof getSupabaseConfig>>,
  id: string,
  options: { revalidate?: number; fresh?: boolean } = {}
): Promise<ArticleRecord | null> {
  const rows = await supabaseGet<ArticleRecord[]>(
    config,
    `/rest/v1/articles?id=eq.${id}&select=id,mode,keyword,data,first_seen_at,updated_at`,
    {
      revalidate: options.revalidate ?? 60,
      fresh: options.fresh,
    }
  );
  return rows[0] ?? null;
}

export async function saveArticle(mode: Mode, item: Item): Promise<string> {
  const config = getSupabaseConfig();
  if (!config) throw new Error("Supabase 환경변수가 설정되지 않았습니다.");
  const keyword = String(item.keyword || "").trim();
  if (!keyword) throw new Error("키워드가 없습니다.");
  const id = articleId(mode, keyword);
  let finalItem = item;
  if (!hasArticleBody(item)) {
    // 인벤토리 전체를 긁지 않고 같은 키워드 1행만 확인해 본문을 보완한다.
    const data = await readInventoryItem(config, mode, keyword, {
      ignoreErrors: true,
    });
    if (data) finalItem = mergeWithInventory(item, data);
  }
  if (!hasArticleBody(finalItem)) {
    // 상세 로딩 전 공유 등 본문 없는 스냅샷이 기존 아카이브 본문을 덮어쓰지 않게 한다.
    const existing = await readArchivedArticle(config, id, {
      fresh: true,
    }).catch(() => null);
    if (existing?.data) {
      finalItem = mergeWithInventory(finalItem, existing.data);
    }
  }
  const now = new Date().toISOString();
  await supabaseUpsert(config, "/rest/v1/articles?on_conflict=id", [
    {
      id,
      mode,
      keyword,
      data: snapshotItem(finalItem),
      updated_at: now,
    },
  ]);
  articleCache.delete(id);
  return id;
}

const ARTICLE_CACHE_TTL_MS = 10 * 60 * 1000;
const ARTICLE_CACHE_LIMIT = 500;
const articleCache = new Map<
  string,
  { article: ArticleRecord; expiresAt: number }
>();
const articleInflight = new Map<string, Promise<ArticleRecord | null>>();

let localDataCache: { key: string; data: AppData } | null = null;

async function readLocalArticle(id: string): Promise<ArticleRecord | null> {
  try {
    const file = path.join(process.cwd(), "keywords.json");
    const stat = await fs.stat(file);
    const key = `${stat.mtimeMs}:${stat.size}`;
    if (!localDataCache || localDataCache.key !== key) {
      const raw = await fs.readFile(file, "utf8");
      localDataCache = {
        key,
        data: JSON.parse(raw) as AppData,
      };
    }
    const data = localDataCache.data;
    const searchItems =
      data.searchCombined?.items ?? data.search?.items ?? [];
    const groups: [Mode, Item[]][] = [
      ["news", data.items ?? []],
      ["search", searchItems],
    ];
    for (const [mode, items] of groups) {
      for (const item of items) {
        if (!item?.keyword) continue;
        if (articleId(mode, item.keyword) !== id) continue;
        return {
          id,
          mode,
          keyword: item.keyword,
          data: item,
        };
      }
    }
  } catch {
    // keywords.json이 없거나 읽지 못하면 폴백 없음
  }
  return null;
}

interface ArticleReadOptions {
  /** false면 ISR 페이지에서도 dynamic 오류 없이 짧은 revalidate로 최신 행을 확인한다. */
  fresh?: boolean;
}

async function readArticleUncached(
  id: string,
  options: ArticleReadOptions = {}
): Promise<ArticleRecord | null> {
  const config = getSupabaseConfig();
  let remoteError: unknown = null;
  const useNoStore = options.fresh !== false;
  const freshLookupOptions: InventoryReadOptions = useNoStore
    ? { fresh: true }
    : { revalidate: 1 };

  if (config) {
    try {
      const fetchArchived = async (fresh: boolean) =>
        readArchivedArticle(
          config,
          id,
          fresh ? freshLookupOptions : { revalidate: 60 }
        );

      let archived = await fetchArchived(false);
      if (archived && hasArticleBody(archived.data)) return archived;

      // 전체 인벤토리 본문을 긁지 않고, 가벼운 인덱스에서 id를 찾은 뒤 해당 기사 1행만 조회한다.
      const cachedIndex = await readInventoryIndex(config, {
        revalidate: 60,
      });
      const cachedMatch = findInventoryIndexMatch(cachedIndex, id);
      if (cachedMatch) {
        const item = await readInventoryItem(
          config,
          cachedMatch.mode,
          cachedMatch.keyword,
          { revalidate: 60 }
        );
        if (item) {
          if (archived) {
            return {
              ...archived,
              data: mergeWithInventory(archived.data, item),
            };
          }
          return {
            id,
            mode: cachedMatch.mode,
            keyword: cachedMatch.keyword,
            data: item,
          };
        }
      }

      // 아카이브 행이 있더라도 본문이 비어 있으면 최신 데이터를 다시 확인한다.
      if (!archived || !hasArticleBody(archived.data)) {
        const freshArchived = await fetchArchived(true);
        if (freshArchived) {
          archived = freshArchived;
          if (hasArticleBody(archived.data)) return archived;
        }
      }

      const freshIndex = await readInventoryIndex(config, freshLookupOptions);
      const freshMatch = findInventoryIndexMatch(freshIndex, id);
      if (freshMatch) {
        const item = await readInventoryItem(
          config,
          freshMatch.mode,
          freshMatch.keyword,
          freshLookupOptions
        );
        if (item) {
          if (archived) {
            return {
              ...archived,
              data: mergeWithInventory(archived.data, item),
            };
          }
          return {
            id,
            mode: freshMatch.mode,
            keyword: freshMatch.keyword,
            data: item,
          };
        }
      }
      return archived;
    } catch (error) {
      remoteError = error;
      console.warn(
        "[supabase] article read failed, trying local fallback:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  const local = await readLocalArticle(id);
  if (local) return local;
  if (remoteError) throw remoteError;
  return null;
}

export async function readArticle(
  id: string,
  options: ArticleReadOptions = {}
): Promise<ArticleRecord | null> {
  if (!isValidArticleId(id)) return null;
  const cached = articleCache.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.article;
  if (cached) articleCache.delete(id);
  const inflightKey = `${id}:${options.fresh === false ? "isr" : "fresh"}`;
  const running = articleInflight.get(inflightKey);
  if (running) return running;
  const promise = readArticleUncached(id, options)
    .then((article) => {
      if (article && hasArticleBody(article.data)) {
        if (articleCache.size >= ARTICLE_CACHE_LIMIT) {
          const oldest = articleCache.keys().next().value;
          if (oldest) articleCache.delete(oldest);
        }
        articleCache.set(id, {
          article,
          expiresAt: Date.now() + ARTICLE_CACHE_TTL_MS,
        });
      }
      return article;
    })
    .finally(() => {
      articleInflight.delete(inflightKey);
    });
  articleInflight.set(inflightKey, promise);
  return promise;
}

export interface ArticleSitemapEntry {
  id: string;
  updatedAt?: string;
}

export async function listArticleSitemapEntries(): Promise<ArticleSitemapEntry[]> {
  const config = getSupabaseConfig();
  if (!config) return [];
  try {
    const rows = await supabaseGet<{ id: string; updated_at?: string }[]>(
      config,
      "/rest/v1/articles?select=id,updated_at&order=updated_at.desc&limit=1000",
      { revalidate: 1800 }
    );
    return rows
      .filter((row) => row && isValidArticleId(String(row.id || "")))
      .map((row) => ({ id: row.id, updatedAt: row.updated_at }));
  } catch {
    return [];
  }
}

export interface ArticleFeedEntry {
  id: string;
  mode: Mode;
  title: string;
  description: string;
  image?: string;
  updatedAt?: string;
}

function plainSummary(value: unknown, maxLength = 160): string {
  const text = String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, maxLength);
}

export async function listArchivedFeedEntries(
  limit = 60
): Promise<ArticleFeedEntry[]> {
  const config = getSupabaseConfig();
  if (!config) return [];
  try {
    const rows = await supabaseGet<ArticleRecord[]>(
      config,
      `/rest/v1/articles?select=id,mode,keyword,data,updated_at&order=updated_at.desc&limit=${Math.max(1, Math.min(limit, 500))}`,
      { revalidate: 1800 }
    );
    return rows
      .filter((row) => row && isValidArticleId(String(row.id || "")))
      .map((row) => {
        const item = row.data || ({} as Item);
        return {
          id: row.id,
          mode: row.mode || "news",
          title:
            item.aiTitle?.trim() ||
            item.title?.trim() ||
            item.keyword ||
            row.keyword ||
            "쉬운뉴스",
          description: plainSummary(
            item.aiSummary || item.summary || item.content || "",
            160
          ),
          image: item.image,
          updatedAt: row.updated_at,
        };
      });
  } catch {
    return [];
  }
}

export function articlePath(id: string): string {
  return `/news/${id}`;
}
