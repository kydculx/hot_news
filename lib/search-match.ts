import type { Item } from "./types";

export const SEARCH_RESULT_LIMIT = 60;

export function normalizeSearchText(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function searchTokens(query: string): string[] {
  return normalizeSearchText(query).split(" ").filter(Boolean);
}

/** PostgREST 필터와 랭킹이 동일한 토큰을 쓰도록 예약 문자를 제거한다. */
export function sanitizeSearchToken(token: string): string {
  return token.replace(/[,()*%"'\\]/g, "").trim();
}

function searchHaystack(item: Item): string {
  return normalizeSearchText(
    [
      item.keyword,
      item.title,
      item.aiTitle,
      item.categoryLabel,
      item.mode === "search" ? "키워드" : "",
    ].join(" ")
  );
}

export function itemMatchesSearch(item: Item, tokens: string[]): boolean {
  if (!tokens.length) return false;
  const haystack = searchHaystack(item);
  return tokens.every((token) => haystack.includes(token));
}

export function scoreSearchItem(
  item: Item,
  query: string,
  tokens: string[]
): number {
  const normalizedQuery = normalizeSearchText(query);
  const keyword = normalizeSearchText(item.keyword);
  const title = normalizeSearchText(
    `${item.aiTitle ?? ""} ${item.title ?? ""}`
  );
  const category = normalizeSearchText(
    `${item.categoryLabel ?? ""} ${item.mode === "search" ? "키워드" : ""}`
  );
  let score = 0;
  if (keyword === normalizedQuery) score += 100;
  else if (keyword.startsWith(normalizedQuery)) score += 70;
  else if (keyword.includes(normalizedQuery)) score += 50;
  if (title.includes(normalizedQuery)) score += 32;
  if (category.includes(normalizedQuery)) score += 14;
  for (const token of tokens) {
    if (keyword.startsWith(token)) score += 8;
    else if (keyword.includes(token)) score += 5;
    if (title.includes(token)) score += 3;
  }
  if (item.hot) score += 4;
  const rank = Number(item.rank);
  if (Number.isFinite(rank) && rank > 0) {
    score += Math.max(0, 4 - rank * 0.05);
  }
  return score;
}

export function rankSearchItems(
  items: Item[],
  query: string
): { items: Item[]; total: number } {
  const normalizedQuery = normalizeSearchText(query);
  const tokens = normalizedQuery.split(" ").filter(Boolean);
  if (!tokens.length) return { items: [], total: 0 };
  const matches: { item: Item; score: number; order: number }[] = [];
  items.forEach((item, order) => {
    if (!itemMatchesSearch(item, tokens)) return;
    matches.push({
      item,
      score: scoreSearchItem(item, normalizedQuery, tokens),
      order,
    });
  });
  matches.sort(
    (a, b) =>
      b.score - a.score ||
      a.order - b.order ||
      a.item.keyword.localeCompare(b.item.keyword, "ko")
  );
  return {
    items: matches
      .slice(0, SEARCH_RESULT_LIMIT)
      .map((entry) => entry.item),
    total: matches.length,
  };
}
