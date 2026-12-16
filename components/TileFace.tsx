"use client";

import type { CSSProperties, SyntheticEvent } from "react";

import { heatValue, movementDir, tileTextMetrics } from "@/lib/display";
import type { Item } from "@/lib/types";

interface TileFaceProps {
  item: Item;
  width: number;
  height: number;
  rank?: number;
  hidden?: boolean;
}

export default function TileFace({
  item,
  width,
  height,
  rank,
  hidden,
}: TileFaceProps) {
  const { fontSize, lines } = tileTextMetrics(width, height);
  const showRank = typeof rank === "number" && width > 34 && height > 26;
  const showText = width > 46 && height > 32;
  const dir = movementDir(item);
  const style = {
    "--heat": heatValue(item),
  } as CSSProperties;
  const textStyle: CSSProperties = {
    fontSize: `${fontSize.toFixed(1)}px`,
    WebkitLineClamp: String(lines),
  };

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
        <div className="tile-photo" key={item.image}>
          <img
            src={item.image}
            alt=""
            decoding="async"
            referrerPolicy="no-referrer"
            onError={handleImageError}
          />
        </div>
      ) : null}
      {showRank ? (
        <span className="t-rank">{String(rank).padStart(2, "0")}</span>
      ) : null}
      {showText ? (
        <div className="tk" style={textStyle}>
          {item.keyword}
        </div>
      ) : null}
    </div>
  );
}
