import type { ArticleVideo } from "./types";

export interface SafeArticleVideo {
  provider: string;
  kind: "iframe" | "video";
  url: string;
  title?: string;
  thumbnail?: string;
  watchUrl?: string;
}

const IFRAME_HOST_RULES: Record<string, RegExp> = {
  "www.youtube.com": /^\/embed\/[A-Za-z0-9_-]{6,20}\/?$/,
  "youtube.com": /^\/embed\/[A-Za-z0-9_-]{6,20}\/?$/,
  "www.youtube-nocookie.com": /^\/embed\/[A-Za-z0-9_-]{6,20}\/?$/,
  "youtube-nocookie.com": /^\/embed\/[A-Za-z0-9_-]{6,20}\/?$/,
  "clip-viewer.naver.com": /^\/oembed\/?$/,
  "tv.naver.com": /^\/embed\/[A-Za-z0-9_-]{3,40}\/?$/,
  "m.tv.naver.com": /^\/embed\/[A-Za-z0-9_-]{3,40}\/?$/,
  "tv.kakao.com": /^\/embed\/[A-Za-z0-9_/-]{2,120}\/?$/,
  "kakaotv.daum.net": /^\/embed\/[A-Za-z0-9_/-]{2,120}\/?$/,
  "player.vimeo.com": /^\/video\/\d+\/?$/,
  "www.dailymotion.com": /^\/embed\/video\/[A-Za-z0-9]+\/?$/,
  "dailymotion.com": /^\/embed\/video\/[A-Za-z0-9]+\/?$/,
};

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function getSafeArticleVideos(raw: unknown): SafeArticleVideo[] {
  if (!Array.isArray(raw)) return [];
  const videos: SafeArticleVideo[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Partial<ArticleVideo>;
    const kind = row.kind === "video" ? "video" : "iframe";
    const url = safeHttpUrl(row.url);
    if (!url) continue;
    const parsed = new URL(url);
    if (kind === "iframe") {
      const rule = IFRAME_HOST_RULES[parsed.hostname.toLowerCase()];
      if (!rule || !rule.test(parsed.pathname)) continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);
    const title =
      typeof row.title === "string" && row.title.trim()
        ? row.title.trim().slice(0, 100)
        : undefined;
    const thumbnail = safeHttpUrl(row.thumbnail) ?? undefined;
    const watchUrl = safeHttpUrl(row.watchUrl) ?? undefined;
    videos.push({
      provider:
        typeof row.provider === "string" && row.provider.trim()
          ? row.provider.trim()
          : "video",
      kind,
      url,
      ...(title ? { title } : {}),
      ...(thumbnail ? { thumbnail } : {}),
      ...(watchUrl ? { watchUrl } : {}),
    });
    if (videos.length >= 3) break;
  }
  return videos;
}
