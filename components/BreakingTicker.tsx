import type { CSSProperties } from "react";

import type { BreakingNewsItem } from "@/lib/types";

interface BreakingTickerProps {
  items?: BreakingNewsItem[];
}

function tickerItems(items?: BreakingNewsItem[]): BreakingNewsItem[] {
  if (!Array.isArray(items)) return [];
  const out: BreakingNewsItem[] = [];
  const trimEdge = (value: string) =>
    value.replace(/^[\s\u00a0\u200b\ufeff\u3000]+|[\s\u00a0\u200b\ufeff\u3000]+$/g, "");
  for (const item of items) {
    const title = trimEdge(String(item?.title ?? ""));
    const url = String(item?.url ?? "").trim();
    if (!title || !/^https?:\/\//i.test(url)) continue;
    out.push({
      title,
      url,
      source: typeof item.source === "string" ? item.source : undefined,
    });
    if (out.length >= 20) break;
  }
  return out;
}

export default function BreakingTicker({ items }: BreakingTickerProps) {
  const list = tickerItems(items);
  if (!list.length) {
    return (
      <footer className="breaking-bar shrink-0" aria-label="실시간 속보">
        <div className="breaking-label">속보</div>
        <div className="breaking-viewport">
          <div className="breaking-empty">
            최근 30분 이내 속보가 없습니다
          </div>
        </div>
      </footer>
    );
  }

  const estimatedWidth = list.reduce(
    (sum, item) => sum + Math.max(150, item.title.length * 12.5 + 64),
    0
  );
  const repeats = Math.max(
    1,
    Math.min(8, Math.ceil(1600 / Math.max(240, estimatedWidth)))
  );
  const duration = Math.max(
    22,
    Math.min(52, (estimatedWidth * repeats) / 78)
  );
  const style = {
    "--breaking-duration": `${duration.toFixed(1)}s`,
  } as CSSProperties;

  const renderGroup = (copyIndex: number) => {
    const duplicate = copyIndex > 0;
    return (
      <div
        className="breaking-group"
        aria-hidden={duplicate ? "true" : undefined}
      >
        {Array.from({ length: repeats }).map((_, repeatIndex) =>
          list.map((item, itemIndex) => (
            <span
              className="breaking-unit"
              key={`${copyIndex}-${repeatIndex}-${itemIndex}-${item.url}`}
            >
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                tabIndex={duplicate ? -1 : undefined}
                title={item.source ? `${item.title} · ${item.source}` : item.title}
                className="breaking-link"
              >
                {item.title}
              </a>
              <span className="breaking-sep" aria-hidden="true" />
            </span>
          ))
        )}
      </div>
    );
  };

  return (
    <footer className="breaking-bar shrink-0" aria-label="실시간 속보">
      <div className="breaking-label">속보</div>
      <div className="breaking-viewport">
        <div className="breaking-track" style={style}>
          {renderGroup(0)}
          {renderGroup(1)}
        </div>
      </div>
    </footer>
  );
}
