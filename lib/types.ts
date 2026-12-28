export type Mode = "news" | "search";

export interface RelatedItem {
  source?: string;
  title?: string;
  url?: string;
  originalUrl?: string;
  image?: string;
  provider?: string;
}

export interface ArticleVideo {
  provider?: string;
  kind?: "iframe" | "video";
  url?: string;
  watchUrl?: string;
  title?: string;
  thumbnail?: string;
}

export interface Item {
  keyword: string;
  /** 목록에서 어느 수집 소스(주요뉴스/키워드)에서 왔는지 나타낸다. */
  mode?: Mode;
  /** 카테고리 수집 항목 중 주요뉴스로 선별되었는지 */
  hot?: boolean;
  hotRank?: number;
  articleId?: string;
  rank: number;
  title?: string;
  url?: string;
  urlSource?: string;
  originalUrl?: string;
  summary?: string;
  content?: string;
  aiTitle?: string;
  aiSummary?: string;
  aiSummaryVersion?: number;
  aiSummaryModel?: string;
  aiSummaryAt?: string;
  displayKeyword?: string;
  state?: string;
  delta?: number;
  traffic?: string;
  score?: number;
  agreement?: number;
  mentions?: number;
  sources?: string[];
  per_source_rank?: Record<string, number>;
  related?: RelatedItem[];
  image?: string;
  imageProvider?: string;
  videos?: ArticleVideo[];
  category?: string;
  categoryLabel?: string;
  sourceRanks?: Record<string, number>;
}

export interface SearchCombined {
  source?: string;
  sourceName?: string;
  updatedAt?: string;
  items: Item[];
}

export interface BreakingNewsItem {
  title: string;
  url: string;
  source?: string;
  publishedAt?: string;
}

export interface AppData {
  updatedAt: string;
  /** 서버(DB 동기화) 기준 업데이트 시각. 모든 사용자에게 동일하게 내려준다. */
  serverUpdatedAt?: string;
  foldDurationMs?: number;
  newsLimit?: number;
  searchLimit?: number;
  hotLimit?: number;
  categoryLimits?: Record<string, number>;
  source?: string;
  items: Item[];
  breaking?: BreakingNewsItem[];
  searchCombined?: SearchCombined;
  search?: SearchCombined;
  sourceNames?: Record<string, string>;
  stats?: Record<string, number>;
  sourceStatus?: Record<string, unknown>;
  errors?: string[];
}

export function getModeItems(data: AppData, mode: Mode): Item[] {
  if (mode === "search") {
    return ((data.searchCombined ?? data.search)?.items ?? []).map((item) =>
      item.mode ? item : { ...item, mode: "search" }
    );
  }
  return (data.items ?? []).map((item) =>
    item.mode ? item : { ...item, mode: "news" }
  );
}
