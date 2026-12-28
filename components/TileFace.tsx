"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties, SyntheticEvent } from "react";

import {
  heatValue,
  highlightKeywordSegments,
  movementDir,
  shortSearchKeyword,
  sourceLabel,
  tileTextMetrics,
} from "@/lib/display";
import type { Item } from "@/lib/types";

export interface TileShimmer {
  delay: number;
  duration: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  startAngle: number;
  endAngle: number;
}

interface TileFaceProps {
  item: Item;
  width: number;
  height: number;
  hidden?: boolean;
  shimmer?: TileShimmer | null;
  variant?: "news" | "search";
}

export default function TileFace({
  item,
  width,
  height,
  hidden,
  shimmer,
  variant = "news",
}: TileFaceProps) {
  const sheenRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const sheen = sheenRef.current;
    if (!sheen || !shimmer) return;
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const beam = sheen.querySelector<HTMLElement>(".glass-beam");
    const glow = sheen.querySelector<HTMLElement>(".glass-glow");
    const timing: KeyframeAnimationOptions = {
      duration: shimmer.duration,
      delay: shimmer.delay,
      easing: "cubic-bezier(0.37, 0, 0.63, 1)",
      fill: "forwards",
    };
    const animations: Animation[] = [];
    // iOS WebKit의 상속 커스텀 프로퍼티 메모리 누수(WebKit bug 337002)를 피하기 위해
    // 커스텀 프로퍼티 애니메이션 대신 표준 transform/opacity만 Web Animations API로 구동한다.
    animations.push(
      sheen.animate(
        [
          { opacity: 0, offset: 0 },
          { opacity: 0.52, offset: 0.16 },
          { opacity: 0.88, offset: 0.5 },
          { opacity: 0.5, offset: 0.78 },
          { opacity: 0, offset: 1 },
        ],
        timing
      )
    );
    if (glow) {
      const diagonal = Math.hypot(width, height) + 2;
      const half = diagonal / 2;
      const sx = (shimmer.startX / 100) * width - half;
      const sy = (shimmer.startY / 100) * height - half;
      const ex = (shimmer.endX / 100) * width - half;
      const ey = (shimmer.endY / 100) * height - half;
      animations.push(
        glow.animate(
          [
            {
              transform: `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`,
            },
            {
              transform: `translate3d(${ex.toFixed(1)}px, ${ey.toFixed(1)}px, 0)`,
            },
          ],
          timing
        )
      );
    }
    if (beam) {
      animations.push(
        beam.animate(
          [
            {
              transform: `rotate(${(shimmer.startAngle - 90).toFixed(1)}deg)`,
            },
            {
              transform: `rotate(${(shimmer.endAngle - 90).toFixed(1)}deg)`,
            },
          ],
          timing
        )
      );
    }
    return () => {
      for (const animation of animations) animation.cancel();
    };
  }, [shimmer, width, height]);
  const { fontSize, lines } = tileTextMetrics(width, height);
  const showText = width > 46 && height > 32;
  const categoryText = String(item.categoryLabel || "").trim();
  const rawSource = sourceLabel(
    item.urlSource || item.sources?.[0] || ""
  );
  const sourceText = rawSource && rawSource !== "기사" ? rawSource : "";
  const showContext =
    Boolean(categoryText || sourceText) && width >= 96 && height >= 72;
  const displayKeyword =
    variant === "search" ? shortSearchKeyword(item) : item.keyword;
  const keywordSegments = highlightKeywordSegments(displayKeyword);
  const dir = movementDir(item);
  const [loadedImageSrc, setLoadedImageSrc] = useState<string | null>(null);
  const imageLoaded = Boolean(item.image) && loadedImageSrc === item.image;
  const style = {
    "--heat": heatValue(item),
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
      <span
        ref={sheenRef}
        className="tile-glass-reflection"
        aria-hidden="true"
      >
        <span className="glass-beam" />
        <span className="glass-glow" />
      </span>
      {showContext ? (
        <div className="tile-context" aria-hidden="true">
          {categoryText ? (
            <span className="tile-context-item tile-context-category">
              {categoryText}
            </span>
          ) : null}
          {sourceText ? (
            <span className="tile-context-item tile-context-source">
              {sourceText}
            </span>
          ) : null}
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
