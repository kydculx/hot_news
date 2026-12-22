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

export async function saveArticle(mode: Mode, item: Item): Promise<string> {
  const config = getSupabaseConfig();
  if (!config) throw new Error("Supabase 환경변수가 설정되지 않았습니다.");
  const keyword = String(item.keyword || "").trim();
  if (!keyword) throw new Error("키워드가 없습니다.");
  const id = articleId(mode, keyword);
  const now = new Date().toISOString();
  await supabaseUpsert(config, "/rest/v1/articles?on_conflict=id", [
    {
      id,
      mode,
      keyword,
      data: snapshotItem(item),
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
    `/rest/v1/articles?id=eq.${id}&select=id,mode,keyword,data,first_seen_at,updated_at`
  );
  return rows[0] ?? null;
}
