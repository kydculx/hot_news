import { createHash } from "node:crypto";

import { getSupabaseConfig, supabaseGet, supabaseUpsert } from "./supabase";
import type { Item, Mode } from "./types";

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

function hasArticleBody(item: Item): boolean {
  return Boolean(
    String(item.aiSummary || item.content || item.summary || "").trim()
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

async function readInventoryRows(
  config: NonNullable<ReturnType<typeof getSupabaseConfig>>
): Promise<{ mode: Mode; keyword: string; data: Item }[]> {
  try {
    return await supabaseGet<{ mode: Mode; keyword: string; data: Item }[]>(
      config,
      "/rest/v1/inventory_items?select=mode,keyword,data",
      { revalidate: 300 }
    );
  } catch {
    return [];
  }
}

export async function saveArticle(mode: Mode, item: Item): Promise<string> {
  const config = getSupabaseConfig();
  if (!config) throw new Error("Supabase 환경변수가 설정되지 않았습니다.");
  const keyword = String(item.keyword || "").trim();
  if (!keyword) throw new Error("키워드가 없습니다.");
  const id = articleId(mode, keyword);
  let finalItem = item;
  if (!hasArticleBody(item)) {
    const inventory = await readInventoryRows(config);
    const match = inventory.find(
      (row) =>
        row &&
        row.keyword &&
        row.mode === mode &&
        articleId(row.mode, row.keyword) === id
    );
    if (match?.data) {
      finalItem = mergeWithInventory(item, match.data);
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
  return id;
}

export async function readArticle(id: string): Promise<ArticleRecord | null> {
  if (!isValidArticleId(id)) return null;
  const config = getSupabaseConfig();
  if (!config) return null;
  const rows = await supabaseGet<ArticleRecord[]>(
    config,
    `/rest/v1/articles?id=eq.${id}&select=id,mode,keyword,data,first_seen_at,updated_at`,
    { revalidate: 300 }
  );
  if (rows[0]) {
    const archived = rows[0];
    if (hasArticleBody(archived.data)) return archived;
    const inventory = await readInventoryRows(config);
    const match = inventory.find(
      (row) =>
        row &&
        row.keyword &&
        row.mode === archived.mode &&
        articleId(row.mode, row.keyword) === id
    );
    if (match?.data) {
      return {
        ...archived,
        data: mergeWithInventory(archived.data, match.data),
      };
    }
    return archived;
  }
  // 아직 공유되지 않은 현재 인벤토리 기사도 /news/[id]에서 열 수 있게 보완
  const inventory = await readInventoryRows(config);
  for (const row of inventory) {
    if (!row || !row.keyword) continue;
    if (articleId(row.mode, row.keyword) !== id) continue;
    const item = { ...(row.data || {}) } as Item;
    item.keyword = item.keyword || row.keyword;
    return {
      id,
      mode: row.mode,
      keyword: row.keyword,
      data: item,
    };
  }
  return null;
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
