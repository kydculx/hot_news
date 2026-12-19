"use client";

import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { layoutBentoRects } from "@/lib/layout";
import { DEFAULT_SETTINGS } from "@/lib/inventory-limits";

interface TileLoadingGridProps {
  slotCount?: number;
}

export default function TileLoadingGrid({
  slotCount = DEFAULT_SETTINGS.newsLimit,
}: TileLoadingGridProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const slots = useMemo(
    () =>
      Array.from({ length: slotCount }, (_, index) => ({
        key: `slot-${index}`,
      })),
    [slotCount]
  );
  const rects = useMemo(
    () => layoutBentoRects(slots, size.w, size.h),
    [slots, size.w, size.h]
  );

  return (
    <div
      ref={rootRef}
      className="loading-tiles"
      role="status"
      aria-label="기사를 불러오는 중"
    >
      {size.w > 0 && size.h > 0
        ? slots.map((slot, index) => {
            const rect = rects[slot.key];
            if (!rect) return null;
            // 타일마다 다른 주기와 위상으로 독립적으로(비동기처럼) 반짝이게 한다.
            const duration = (2.4 + ((index * 37) % 17) / 10).toFixed(2);
            const delay = -(((index * 53 + 11) % 31) / 10).toFixed(1);
            return (
              <div
                key={slot.key}
                className="loading-tile"
                style={
                  {
                    left: `${rect.x}px`,
                    top: `${rect.y}px`,
                    width: `${rect.w}px`,
                    height: `${rect.h}px`,
                    "--i": index,
                    "--shimmer-duration": `${duration}s`,
                    "--shimmer-delay": `${delay}s`,
                  } as CSSProperties
                }
              />
            );
          })
        : null}
    </div>
  );
}
