import type { AppData, Item, Mode } from "./types";

export type ContentCategory =
  | "politics"
  | "world"
  | "tech"
  | "culture"
  | "economy"
  | "society"
  | "etc";

export type TabId = Mode | ContentCategory;

export const DEFAULT_TAB: TabId = "news";

export const CATEGORY_KEYS: ContentCategory[] = [
  "politics",
  "world",
  "tech",
  "culture",
  "economy",
  "society",
  "etc",
];

export const CATEGORY_LABELS: Record<ContentCategory, string> = {
  politics: "정치",
  world: "국제",
  tech: "IT·과학",
  culture: "연예·스포츠",
  economy: "경제",
  society: "사회",
  etc: "기타",
};

export const TABS: { id: TabId; label: string }[] = [
  { id: "news", label: "주요뉴스" },
  { id: "search", label: "키워드" },
  ...CATEGORY_KEYS.map((key) => ({ id: key, label: CATEGORY_LABELS[key] })),
];

export function getVisibleTabs(
  categoryLimits?: Record<string, number>
): { id: TabId; label: string }[] {
  return TABS.filter((tab) => {
    if (!(CATEGORY_KEYS as string[]).includes(tab.id)) return true;
    if (!categoryLimits) return true;
    const value = categoryLimits[tab.id];
    return value === undefined || Number(value) > 0;
  });
}

export function isTabId(value: unknown): value is TabId {
  return (
    typeof value === "string" &&
    (value === "news" ||
      value === "search" ||
      (CATEGORY_KEYS as string[]).includes(value))
  );
}

export function normalizeCategoryKey(value: unknown): ContentCategory {
  const key = String(value || "").trim();
  return (CATEGORY_KEYS as string[]).includes(key)
    ? (key as ContentCategory)
    : "etc";
}

function normalizeKeyword(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

/** 주요뉴스와 키워드을 순위 순서대로 번갈아 합치고 같은 키워드는 한 번만 남긴다. */
export function mergeSourceItems(news: Item[], search: Item[]): Item[] {
  const merged: Item[] = [];
  const seen = new Set<string>();
  const max = Math.max(news.length, search.length);
  for (let index = 0; index < max; index += 1) {
    for (const item of [news[index], search[index]]) {
      if (!item) continue;
      const key = normalizeKeyword(item.keyword);
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

export function getSourceItems(data: AppData, mode: Mode): Item[] {
  if (mode === "search") {
    return (data.searchCombined ?? data.search)?.items ?? [];
  }
  return data.items ?? [];
}

export function getTabItems(data: AppData, tab: TabId): Item[] {
  const categoryItems = getSourceItems(data, "news");
  const searchItems = getSourceItems(data, "search").filter((item) =>
    (item.sources ?? []).some(
      (source) => source === "signal" || source === "gtrends"
    )
  );
  if (tab === "search") {
    return searchItems
      .map((item, index) => ({ item, index }))
      .sort(
        (a, b) =>
          (Number(a.item.rank) || 999) - (Number(b.item.rank) || 999) ||
          a.index - b.index
      )
      .map((entry) => entry.item);
  }
  if (tab === "news") {
    return categoryItems
      .filter((item) => item.hot)
      .sort(
        (a, b) =>
          (Number(a.hotRank) || 999) - (Number(b.hotRank) || 999)
      );
  }
  return categoryItems
    .map((item, index) => ({ item, index }))
    .filter(
      ({ item }) => normalizeCategoryKey(item.category) === tab
    )
    .sort(
      (a, b) =>
        (Number(b.item.score) || 0) - (Number(a.item.score) || 0) ||
        (Number(a.item.rank) || 999) - (Number(b.item.rank) || 999) ||
        a.index - b.index
    )
    .map((entry) => entry.item);
}

export function buildTabUrl(
  tab: TabId,
  keyword: string | null,
  currentHref: string
): string {
  const url = new URL(currentHref);
  if (/^\/news\/[a-f0-9]{16}\/?$/.test(url.pathname)) {
    url.pathname = "/";
  }
  if (tab === DEFAULT_TAB) url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  url.searchParams.delete("mode");
  if (keyword) url.searchParams.set("article", keyword);
  else url.searchParams.delete("article");
  return url.pathname + url.search + url.hash;
}
