"use client";

import type { CSSProperties } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  DESKTOP_TILE_AREA_WIDTH,
  layoutDesktopGrid,
  layoutMobileGrid,
  layoutTabletGrid,
  resolveTileLayoutMode,
} from "@/lib/layout";
import { DEFAULT_SLOT_COUNT } from "@/lib/inventory-limits";

const useBrowserLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

interface TileLoadingGridProps {
  slotCount?: number;
}

export default function TileLoadingGrid({
  slotCount = DEFAULT_SLOT_COUNT,
}: TileLoadingGridProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({
    w: 0,
    h: 0,
    vw: 0,
    vh: 0,
    desktop: false,
  });

  useBrowserLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const desktop =
        typeof window.matchMedia === "function"
          ? window.matchMedia("(hover: hover) and (pointer: fine)").matches
          : w >= 860;
      setSize((prev) =>
        prev.w === w &&
        prev.h === h &&
        prev.vw === vw &&
        prev.vh === vh &&
        prev.desktop === desktop
          ? prev
          : { w, h, vw, vh, desktop }
      );
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
    };
  }, []);

  const slots = useMemo(
    () =>
      Array.from({ length: slotCount }, (_, index) => ({
        key: `slot-${index}`,
      })),
    [slotCount]
  );
  const measured = size.w > 0 && size.h > 0;
  const rects = useMemo(() => {
    if (!measured) return {};
    const mode = resolveTileLayoutMode(size.desktop, size.vw, size.vh);
    if (mode === "mobile") {
      return layoutMobileGrid(slots, size.w).rects;
    }
    if (mode === "tablet") {
      return layoutTabletGrid(slots, size.w).rects;
    }
    const desktop = layoutDesktopGrid(slots, DESKTOP_TILE_AREA_WIDTH);
    const blockWidth = desktop.width || DESKTOP_TILE_AREA_WIDTH;
    const containerWidth = Math.max(size.w, blockWidth);
    const shiftX = (containerWidth - DESKTOP_TILE_AREA_WIDTH) / 2;
    if (shiftX !== 0) {
      for (const rect of Object.values(desktop.rects)) {
        rect.x += shiftX;
      }
    }
    return desktop.rects;
  }, [measured, size.desktop, size.h, size.vh, size.vw, size.w, slots]);

  return (
    <div
      ref={rootRef}
      className={`loading-tiles${measured ? " is-measured" : ""}`}
      role="status"
      aria-label="기사를 불러오는 중"
    >
      {slots.map((slot, index) => {
        const rect = measured ? rects[slot.key] : null;
        // 타일마다 다른 주기와 위상으로 독립적으로(비동기처럼) 반짝이게 한다.
        const duration = (2.4 + ((index * 37) % 17) / 10).toFixed(2);
        const delay = -(((index * 53 + 11) % 31) / 10).toFixed(1);
        return (
          <div
            key={slot.key}
            className="loading-tile"
            style={
              {
                ...(rect
                  ? {
                      left: `${rect.x}px`,
                      top: `${rect.y}px`,
                      width: `${rect.w}px`,
                      height: `${rect.h}px`,
                    }
                  : null),
                "--i": index,
                "--shimmer-duration": `${duration}s`,
                "--shimmer-delay": `${delay}s`,
              } as CSSProperties
            }
          />
        );
      })}
    </div>
  );
}
