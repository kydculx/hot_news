import type { Item } from "./types";

export const SOURCE_LABELS: Record<string, string> = {
  zum: "Zum",
  naver: "네이버",
  nate: "네이트",
  gnews: "구글뉴스",
  google: "구글",
  msn: "MSN",
  daum: "다음",
};

export interface LinkItem {
  href: string;
  label: string;
  primary?: boolean;
}

export type MoveDir = "up" | "down" | "new" | "same";

export function sourceLabel(source?: string): string {
  if (!source) return "기사";
  return SOURCE_LABELS[source] ?? source;
}

export function searchLinks(keyword: string): LinkItem[] {
  const q = encodeURIComponent(keyword);
  return [
    { href: `https://search.naver.com/search.naver?query=${q}`, label: "네이버" },
    { href: `https://search.daum.net/search?w=tot&q=${q}`, label: "다음" },
    {
      href: `https://news.google.com/search?q=${q}&hl=ko&gl=KR&ceid=KR%3Ako`,
      label: "구글뉴스",
    },
    { href: `https://search.zum.com/search.zum?query=${q}`, label: "Zum" },
  ];
}

export function articleLinkItems(item: Item): LinkItem[] {
  const out: LinkItem[] = [];
  const seen = new Set<string>();
  const primaryHref = (item.originalUrl || item.url || "").trim();

  if (primaryHref) {
    seen.add(primaryHref);
    out.push({
      href: primaryHref,
      label: `${item.originalUrl ? "원문" : sourceLabel(item.urlSource)} 기사 열기 ↗`,
      primary: true,
    });
  }

  for (const related of item.related ?? []) {
    const href = (related.originalUrl || related.url || "").trim();
    if (!href || seen.has(href) || out.length >= 3) continue;
    seen.add(href);
    out.push({
      href,
      label: sourceLabel(related.source),
    });
  }

  return out.length ? out : searchLinks(item.keyword);
}

export function movementDir(item: Item): MoveDir {
  if (item.state === "NEW") return "new";
  const delta = Number(item.delta) || 0;
  if (delta > 0) return "up";
  if (delta < 0) return "down";
  if (item.state === "RISING") return "up";
  if (item.state === "FALLING") return "down";
  return "same";
}

export function heatValue(item: Item): string {
  const delta = Math.abs(Number(item.delta) || 0);
  return (0.16 + Math.min(0.18, delta * 0.05)).toFixed(3);
}

export function tileBackground(item: Item): string {
  const dir = movementDir(item);
  const pct = Math.round(Number(heatValue(item)) * 100);

  if (dir === "up") return `color-mix(in srgb, #10b981 ${pct}%, #0f1a18)`;
  if (dir === "down") return `color-mix(in srgb, #f43f5e ${pct}%, #1a1215)`;
  if (dir === "new") return "color-mix(in srgb, #94a3b8 14%, #101720)";
  return "#151c27";
}

export function tileTextMetrics(
  width: number,
  height: number
): { fontSize: number; lines: number } {
  const lines = height < 58 ? 2 : height > width * 1.2 ? 4 : 3;
  let fontSize = Math.sqrt(Math.max(1, width * height)) / 8.8;
  fontSize = Math.max(
    9,
    Math.min(
      34,
      Math.min(fontSize, Math.max(9, width / 5.8)),
      Math.max(9, (height - 10) / (lines * 1.2))
    )
  );
  return { fontSize, lines };
}
