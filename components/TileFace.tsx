"use client";

import { memo, useEffect, useRef, useState } from "react";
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
  /** 페이지 턴 스냅샷 캡처용: 캔버스 대신 실제 img+스크림 DOM으로 렌더링 */
  snapshot?: boolean;
}

function TileFace({
  item,
  width,
  height,
  hidden,
  variant = "news",
  snapshot = false,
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
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);
  const sourceImageRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageLoaded = Boolean(item.image) && loadedImageSrc === item.image;
  const photoFailed = Boolean(item.image) && failedImageSrc === item.image;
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
    if (snapshot) {
      setFailedImageSrc(item.image ?? null);
      return;
    }
    const parent = event.currentTarget.parentElement;
    if (parent) parent.style.display = "none";
  };

  /* 일반 타일은 사진과 그라데이션을 하나의 캔버스 비트맵으로 미리 합성한다.
     페이지 전환/스와이프 중 그라데이션 레이어가 따로 늦게 그려지는 문제를 원천 차단한다. */
  useEffect(() => {
    if (snapshot || !item.image) return;
    let cancelled = false;
    sourceImageRef.current = null;
    const img = new Image();
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.onload = () => {
      if (cancelled) return;
      sourceImageRef.current = img;
      setLoadedImageSrc(item.image ?? null);
    };
    img.onerror = () => {
      if (!cancelled) setFailedImageSrc(item.image ?? null);
    };
    img.src = item.image;
    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
    };
  }, [item.image, snapshot]);

  useEffect(() => {
    if (snapshot || !imageLoaded || !item.image) return;
    const canvas = canvasRef.current;
    const img = sourceImageRef.current;
    if (!canvas || !img || !img.naturalWidth || !img.naturalHeight) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(
      2,
      Math.max(1, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1)
    );
    const cw = Math.max(1, Math.round(width * dpr));
    const ch = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const scale = Math.max(cw / iw, ch / ih);
    const sw = Math.min(iw, cw / scale);
    const sh = Math.min(ih, ch / scale);
    const sx = (iw - sw) / 2;
    const sy = (ih - sh) / 2;
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
    const startY = ch * 0.5;
    const gradient = ctx.createLinearGradient(0, startY, 0, ch);
    gradient.addColorStop(0, "rgba(4, 8, 14, 0)");
    gradient.addColorStop(0.22, "rgba(4, 8, 14, 0.18)");
    gradient.addColorStop(0.46, "rgba(4, 8, 14, 0.52)");
    gradient.addColorStop(0.72, "rgba(4, 8, 14, 0.88)");
    gradient.addColorStop(1, "rgba(4, 8, 14, 0.96)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, startY, cw, ch - startY);
  }, [imageLoaded, item.image, snapshot, width, height]);

  return (
    <div
      className={`tile-face m-${dir}${variant === "search" ? " tile-face-search" : ""}`}
      style={style}
      aria-hidden={hidden || undefined}
    >
      {item.image && !photoFailed ? (
        <div
          className={`tile-photo${snapshot || imageLoaded ? " photo-loaded" : ""}`}
          key={item.image}
          style={photoStyle}
        >
          {snapshot ? (
            <>
              <img
                src={item.image}
                alt=""
                decoding="async"
                draggable={false}
                referrerPolicy="no-referrer"
                onLoad={() => setLoadedImageSrc(item.image ?? null)}
                onError={handleImageError}
              />
              <span className="tile-scrim" aria-hidden="true" />
            </>
          ) : (
            <canvas
              ref={canvasRef}
              className="tile-photo-canvas"
              aria-hidden="true"
            />
          )}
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
