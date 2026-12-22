import type { Item } from "@/lib/types";

import { SOURCE_LABELS } from "@/lib/display";

interface SourceIconMeta {
  label: string;
  background: string;
  foreground: string;
  glyph: string;
}

const SOURCE_ICON_META: Record<string, SourceIconMeta> = {
  naver: { label: "네이버", background: "#03c75a", foreground: "#ffffff", glyph: "N" },
  daum: { label: "다음", background: "#ff6b00", foreground: "#ffffff", glyph: "D" },
  nate: { label: "네이트", background: "#ef4444", foreground: "#ffffff", glyph: "N" },
  zum: { label: "Zum", background: "#7c3aed", foreground: "#ffffff", glyph: "Z" },
  gnews: { label: "구글뉴스", background: "#4285f4", foreground: "#ffffff", glyph: "G" },
  google: { label: "구글", background: "#4285f4", foreground: "#ffffff", glyph: "G" },
  signal: { label: "시그널", background: "#f59e0b", foreground: "#1c1204", glyph: "S" },
  gtrends: { label: "구글 트렌드", background: "#0f9d58", foreground: "#ffffff", glyph: "T" },
  msn: { label: "MSN", background: "#0078d4", foreground: "#ffffff", glyph: "M" },
};

export function sourceMeta(source: string): SourceIconMeta {
  const key = String(source || "").trim().toLowerCase();
  const known = SOURCE_ICON_META[key];
  if (known) return known;
  const label = SOURCE_LABELS[key] || source || "출처";
  return {
    label,
    background: "#334155",
    foreground: "#e2e8f0",
    glyph: label.slice(0, 1).toUpperCase(),
  };
}

type SourceRowItem = Pick<Item, "sources" | "urlSource"> & {
  url?: string;
  originalUrl?: string;
};

export function sourceList(item: Pick<Item, "sources" | "urlSource">): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  const add = (value: unknown) => {
    const source = String(value || "").trim();
    const key = source.toLowerCase();
    if (!source || seen.has(key)) return;
    seen.add(key);
    list.push(source);
  };
  if (Array.isArray(item.sources)) {
    for (const source of item.sources) add(source);
  }
  if (!list.length) add(item.urlSource);
  return list.slice(0, 8);
}

export function SourceIcon({
  source,
  size = 20,
}: {
  source: string;
  size?: number;
}) {
  const meta = sourceMeta(source);
  return (
    <span
      title={meta.label}
      aria-label={meta.label}
      role="img"
      className="inline-flex shrink-0 items-center justify-center rounded-[5px] font-black leading-none shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
      style={{
        width: size,
        height: size,
        background: meta.background,
        color: meta.foreground,
        fontSize: Math.max(9, Math.round(size * 0.56)),
        letterSpacing: "-0.3px",
      }}
    >
      {meta.glyph}
    </span>
  );
}

export function SourceIconRow({
  item,
  className = "",
}: {
  item: SourceRowItem;
  className?: string;
}) {
  const sources = sourceList(item);
  if (!sources.length) return null;
  const rawHref = String(item.originalUrl || item.url || "").trim();
  const articleHref = /^https?:\/\//i.test(rawHref) ? rawHref : "";
  return (
    <div
      className={`flex flex-wrap items-center gap-1.5 ${className}`}
      aria-label={`출처: ${sources.map((source) => sourceMeta(source).label).join(", ")}`}
    >
      <span className="text-[10px] font-bold tracking-[0.2px] text-[#64748b]">
        출처
      </span>
      {sources.map((source) => {
        const label = sourceMeta(source).label;
        const icon = <SourceIcon source={source} />;
        if (!articleHref) return <span key={source}>{icon}</span>;
        return (
          <a
            key={source}
            href={articleHref}
            target="_blank"
            rel="noopener noreferrer"
            className="source-icon-link"
            aria-label={`${label} 원문 기사 열기`}
            title={`${label} 원문 기사 열기`}
          >
            {icon}
          </a>
        );
      })}
    </div>
  );
}
