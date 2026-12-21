"use client";

import { useState } from "react";
import type { CSSProperties, SyntheticEvent } from "react";

import { heatValue, movementDir, tileTextMetrics } from "@/lib/display";
import type { Item } from "@/lib/types";

interface TileFaceProps {
  item: Item;
  width: number;
  height: number;
  hidden?: boolean;
}

export default function TileFace({
  item,
  width,
  height,
  hidden,
}: TileFaceProps) {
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
      <span className="tile-glass-reflection" aria-hidden="true" />
      {showText ? (
        <div className="tk" style={textStyle}>
          {item.keyword}
        </div>
      ) : null}
    </div>
  );
}
