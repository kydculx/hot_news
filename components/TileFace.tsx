"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties, SyntheticEvent } from "react";

import { heatValue, movementDir, tileTextMetrics } from "@/lib/display";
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

const SHIMMER_VAR_KEYS = [
  "--shimmer-delay",
  "--shimmer-duration",
  "--shimmer-start-x",
  "--shimmer-start-y",
  "--shimmer-end-x",
  "--shimmer-end-y",
  "--shimmer-start-angle",
  "--shimmer-end-angle",
] as const;

interface TileFaceProps {
  item: Item;
  width: number;
  height: number;
  hidden?: boolean;
  shimmer?: TileShimmer | null;
}

export default function TileFace({
  item,
  width,
  height,
  hidden,
  shimmer,
}: TileFaceProps) {
  const sheenRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const el = sheenRef.current;
    if (!el || !shimmer) return;
    // iOS WebKit 메모리 누수(WebKit bug 337002)를 피하기 위해
    // 커스텀 프로퍼티는 자식이 없는 유리 반사 레이어에만 기록한다.
    el.style.setProperty("--shimmer-delay", `${shimmer.delay}ms`);
    el.style.setProperty("--shimmer-duration", `${shimmer.duration}ms`);
    el.style.setProperty("--shimmer-start-x", `${shimmer.startX.toFixed(1)}%`);
    el.style.setProperty("--shimmer-start-y", `${shimmer.startY.toFixed(1)}%`);
    el.style.setProperty("--shimmer-end-x", `${shimmer.endX.toFixed(1)}%`);
    el.style.setProperty("--shimmer-end-y", `${shimmer.endY.toFixed(1)}%`);
    el.style.setProperty(
      "--shimmer-start-angle",
      `${shimmer.startAngle.toFixed(1)}deg`
    );
    el.style.setProperty(
      "--shimmer-end-angle",
      `${shimmer.endAngle.toFixed(1)}deg`
    );
    return () => {
      for (const key of SHIMMER_VAR_KEYS) el.style.removeProperty(key);
    };
  }, [shimmer]);
  const { fontSize, lines } = tileTextMetrics(width, height);
  const showText = width > 46 && height > 32;
  const dir = movementDir(item);
  const [loadedImageSrc, setLoadedImageSrc] = useState<string | null>(null);
  const imageLoaded = Boolean(item.image) && loadedImageSrc === item.image;
  const style = {
    "--heat": heatValue(item),
  } as CSSProperties;
  const textStyle: CSSProperties = {
    fontSize: `${fontSize.toFixed(1)}px`,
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
      className={`tile-face m-${dir}`}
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
      />
      {showText ? (
        <div className="tk" style={textStyle}>
          {item.keyword}
        </div>
      ) : null}
    </div>
  );
}
