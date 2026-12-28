"use client";

import { memo, useState } from "react";
import type { CSSProperties, SyntheticEvent } from "react";

import {
  heatValue,
  highlightKeywordSegments,
  movementDir,
  shortSearchKeyword,
  tileTextMetrics,
} from "@/lib/display";
import type { Item } from "@/lib/types";

interface TileFaceProps {
  item: Item;
  width: number;
  height: number;
  hidden?: boolean;
  variant?: "news" | "search";
}

function TileFace({
  item,
  width,
  height,
  hidden,
  variant = "news",
}: TileFaceProps) {
  const { fontSize, lines } = tileTextMetrics(width, height);
  const showText = width > 46 && height > 32;
  const categoryText = String(item.categoryLabel || "").trim();
  const showContext = Boolean(categoryText) && width >= 96 && height >= 72;
  const displayKeyword =
    variant === "search" ? shortSearchKeyword(item) : item.keyword;
  const keywordSegments = highlightKeywordSegments(displayKeyword);
  const dir = movementDir(item);
  const [loadedImageSrc, setLoadedImageSrc] = useState<string | null>(null);
  const imageLoaded = Boolean(item.image) && loadedImageSrc === item.image;
  const bottomPad = Math.min(18, Math.max(12, height * 0.09));
  const fadeAbove = Math.min(28, Math.max(20, height * 0.12));
  const scrimLines = Math.max(lines, 3);
  const scrimHeight = `calc(${fontSize.toFixed(1)}px * var(--tile-font-scale, 1) * ${scrimLines} * 1.24 + ${Math.round(bottomPad + fadeAbove)}px)`;
  const style = {
    "--heat": heatValue(item),
    "--scrim-height": scrimHeight,
  } as CSSProperties;
  const textStyle: CSSProperties = {
    fontSize: `calc(${fontSize.toFixed(1)}px * var(--tile-font-scale, 1))`,
    WebkitLineClamp: String(lines),
  };
  let seed = 0;
  for (const char of item.keyword || "") {
    seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  }
  const photoStyle = {
    "--shimmer-duration": `${(2.4 + (seed % 17) / 10).toFixed(2)}s`,
    "--shimmer-delay": `-${(((seed % 31) + 1) / 10).toFixed(1)}s`,
  } as CSSProperties;

  const handleImageError = (event: SyntheticEvent<HTMLImageElement>) => {
    const parent = event.currentTarget.parentElement;
    if (parent) parent.style.display = "none";
  };

  return (
    <div
      className={`tile-face m-${dir}${variant === "search" ? " tile-face-search" : ""}`}
      style={style}
      aria-hidden={hidden || undefined}
    >
      {item.image ? (
        <div
          className={`tile-photo${imageLoaded ? " photo-loaded" : ""}`}
          key={item.image}
          style={photoStyle}
        >
          <img
            src={item.image}
            alt=""
            decoding="async"
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={() => setLoadedImageSrc(item.image ?? null)}
            onError={handleImageError}
          />
        </div>
      ) : null}
      {showContext ? (
        <div className="tile-context" aria-hidden="true">
          <span className="tile-context-item tile-context-category">
            {categoryText}
          </span>
        </div>
      ) : null}
      {showText ? (
        <div className="tk" style={textStyle}>
          {keywordSegments.map((segment, index) =>
            segment.highlight ? (
              <strong key={index} className="tk-em">
                {segment.text}
              </strong>
            ) : (
              <span key={index}>{segment.text}</span>
            )
          )}
        </div>
      ) : null}
    </div>
  );
}

export default memo(TileFace);
