"use client";

import { useEffect, useMemo, useRef } from "react";
import type { CSSProperties } from "react";

import { tileBackground } from "@/lib/display";
import type { Rect } from "@/lib/layout";
import type { Item } from "@/lib/types";

import TileFace from "./TileFace";

interface PageTurnProps {
  oldItem: Item;
  newItem?: Item;
  rect: Rect;
  settling?: boolean;
  waiting?: boolean;
  variant?: "news" | "search";
}

interface LeafStrip {
  key: number;
  position: number;
  style: CSSProperties;
  frontStyle: CSSProperties;
  backStyle: CSSProperties;
}

const TURN_CURL_MAX = 1.65; // rad — 페이지가 공중에서 휘어지는 정도
const TURN_CURL_BIAS = 0.06; // 0.5=대칭, 작을수록 책장 끝이 먼저 앞으로 휘어짐
const LEAF_OVERLAP = 1; // 인접 조각 사이의 미세한 렌더링 틈 방지

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** CSS cubic-bezier(0.42, 0, 0.58, 1)과 같은 진행 곡선 */
function easeInOutTurn(t: number): number {
  const x1 = 0.42;
  const y1 = 0;
  const x2 = 0.58;
  const y2 = 1;
  let u = clamp01(t);
  for (let i = 0; i < 8; i += 1) {
    const x =
      ((1 - 3 * x2 + 3 * x1) * u + (3 * x2 - 6 * x1)) * u * u + 3 * x1 * u;
    const dx =
      (3 * (1 - 3 * x2 + 3 * x1) * u + 2 * (3 * x2 - 6 * x1)) * u + 3 * x1;
    if (Math.abs(x - t) < 0.00005 || Math.abs(dx) < 0.000001) break;
    u = clamp01(u - (x - t) / dx);
  }
  return (
    ((1 - 3 * y2 + 3 * y1) * u + (3 * y2 - 6 * y1)) * u * u + 3 * y1 * u
  );
}

export default function PageTurn({
  oldItem,
  newItem,
  rect,
  settling,
  waiting,
  variant = "news",
}: PageTurnProps) {
  const hfold = rect.w >= rect.h;
  const backBg = newItem ? tileBackground(newItem) : tileBackground(oldItem);
  const sheetFreeRef = useRef<HTMLDivElement | null>(null);
  const stripRefs = useRef<Array<HTMLDivElement | null>>([]);

  const strips = useMemo<LeafStrip[]>(() => {
    const span = hfold ? rect.w / 2 : rect.h / 2;
    const count = Math.max(5, Math.min(12, Math.ceil(span / 14)));
    const length = span / count;
    return Array.from({ length: count }, (_, k) => {
      const position = (k + 0.5) / count;
      if (hfold) {
        const left = span - (k + 1) * length;
        return {
          key: k,
          position,
          style: {
            left: left - LEAF_OVERLAP,
            top: 0,
            width: length + LEAF_OVERLAP,
            height: rect.h,
          },
          frontStyle: {
            width: rect.w,
            height: rect.h,
            left: -left + LEAF_OVERLAP,
            top: 0,
          },
          backStyle: {
            width: rect.w,
            height: rect.h,
            left: -(span + k * length),
            top: 0,
          },
        };
      }
      const top = span - (k + 1) * length;
      return {
        key: k,
        position,
        style: {
          left: 0,
          top: top - LEAF_OVERLAP,
          width: rect.w,
          height: length + LEAF_OVERLAP,
        },
        frontStyle: {
          width: rect.w,
          height: rect.h,
          left: 0,
          top: -top + LEAF_OVERLAP,
        },
        backStyle: {
          width: rect.w,
          height: rect.h,
          left: 0,
          top: -(span + k * length),
        },
      };
    });
  }, [hfold, rect.h, rect.w]);

  useEffect(() => {
    const sheetFree = sheetFreeRef.current;
    if (!sheetFree) return;
    const stripEls = strips.map((_, index) => stripRefs.current[index]);

    const reset = () => {
      for (const strip of stripEls) {
        if (!strip) continue;
        strip.style.transform = "";
        strip.style.setProperty("--leaf-shade-a", "0");
        strip.style.setProperty("--leaf-shade-b", "0");
      }
    };

    if (waiting) {
      reset();
      return;
    }
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      reset();
      return;
    }

    const span = hfold ? rect.w / 2 : rect.h / 2;
    const length = span / strips.length;
    const computed = getComputedStyle(sheetFree);
    const durationRaw = computed.animationDuration || "1.44s";
    const durationParsed = Number.parseFloat(durationRaw);
    const duration = Number.isFinite(durationParsed)
      ? durationParsed * (durationRaw.trim().endsWith("ms") ? 1 : 1000)
      : 1440;

    let animation: Animation | null = null;
    const startedAt = performance.now();
    let frame = 0;

    const tick = () => {
      if (!animation) {
        const running =
          typeof sheetFree.getAnimations === "function"
            ? sheetFree.getAnimations()
            : [];
        animation = running[0] ?? null;
      }

      let rawProgress = 0;
      if (animation) {
        const timing =
          typeof animation.effect?.getComputedTiming === "function"
            ? animation.effect.getComputedTiming()
            : null;
        const durationValue = Number(timing?.duration ?? duration);
        const totalDuration =
          Number.isFinite(durationValue) && durationValue > 0
            ? durationValue
            : duration;
        const current = Number(animation.currentTime ?? 0);
        rawProgress =
          animation.playState === "finished"
            ? 1
            : Number.isFinite(current)
              ? clamp01(current / totalDuration)
              : clamp01((performance.now() - startedAt) / duration);
      } else {
        rawProgress = clamp01((performance.now() - startedAt) / duration);
      }

      const eased = easeInOutTurn(rawProgress);
      const bend = Math.sin(Math.PI * eased);
      const curl = TURN_CURL_MAX * bend;
      const theta = Math.PI * eased;
      const overlapRatio = LEAF_OVERLAP / span;
      const shadeAt = (s: number) =>
        bend * (0.04 + 0.24 * clamp01(s));

      if (hfold) {
        let dx = 0;
        let dz = 0;
        strips.forEach((strip, index) => {
          const rawBeta = curl * (strip.position - TURN_CURL_BIAS);
          const beta = Math.min(theta + rawBeta, Math.PI) - theta;
          const el = stripEls[index];
          if (el) {
            el.style.transform = `translate3d(${dx.toFixed(2)}px, 0px, ${dz.toFixed(2)}px) rotateY(${((beta * 180) / Math.PI).toFixed(2)}deg)`;
            const sFree = (index + 1) / strips.length + overlapRatio;
            const sSpine = index / strips.length;
            el.style.setProperty("--leaf-shade-a", shadeAt(sFree).toFixed(3));
            el.style.setProperty("--leaf-shade-b", shadeAt(sSpine).toFixed(3));
          }
          dx += length * (1 - Math.cos(beta));
          dz += length * Math.sin(beta);
        });
      } else {
        let dy = 0;
        let dz = 0;
        strips.forEach((strip, index) => {
          const rawBeta = -curl * (strip.position - TURN_CURL_BIAS);
          const beta = Math.max(theta + rawBeta, -Math.PI) - theta;
          const el = stripEls[index];
          if (el) {
            el.style.transform = `translate3d(0px, ${dy.toFixed(2)}px, ${dz.toFixed(2)}px) rotateX(${((beta * 180) / Math.PI).toFixed(2)}deg)`;
            const sFree = (index + 1) / strips.length + overlapRatio;
            const sSpine = index / strips.length;
            el.style.setProperty("--leaf-shade-a", shadeAt(sFree).toFixed(3));
            el.style.setProperty("--leaf-shade-b", shadeAt(sSpine).toFixed(3));
          }
          dy += length * (1 - Math.cos(beta));
          dz += -length * Math.sin(beta);
        });
      }

      if (rawProgress < 1) {
        frame = requestAnimationFrame(tick);
      }
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [hfold, rect.h, rect.w, strips, waiting]);

  return (
    <div
      className={`page-turn ${hfold ? "hfold" : "vfold"}${settling ? " settling" : ""}${waiting ? " waiting" : ""}`}
      style={
        {
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
          "--back-bg": backBg,
        } as CSSProperties
      }
      aria-hidden="true"
    >
      <div className="turn-scene">
        <div className="turn-sheet">
          <div className="sheet-fixed">
            <div className="fixed-front">
              <div
                className="sheet-face"
                style={
                  hfold
                    ? {
                        width: rect.w,
                        height: rect.h,
                        left: -rect.w / 2,
                        top: 0,
                      }
                    : {
                        width: rect.w,
                        height: rect.h,
                        left: 0,
                        top: -rect.h / 2,
                      }
                }
              >
                <TileFace
                  item={oldItem}
                  width={rect.w}
                  height={rect.h}
                  hidden
                  variant={variant}
                />
              </div>
            </div>
            <div className="fixed-back" />
          </div>

          <div className="sheet-free" ref={sheetFreeRef}>
            {strips.map((strip, index) => (
              <div
                key={strip.key}
                ref={(el) => {
                  stripRefs.current[index] = el;
                }}
                className="leaf-strip"
                style={strip.style}
              >
                <div className="leaf-face leaf-front">
                  <div className="sheet-face" style={strip.frontStyle}>
                    <TileFace
                      item={oldItem}
                      width={rect.w}
                      height={rect.h}
                      hidden
                      variant={variant}
                    />
                  </div>
                </div>
                <div className="leaf-face leaf-back">
                  {newItem ? (
                    <div className="leaf-back-content">
                      <div className="sheet-face" style={strip.backStyle}>
                        <TileFace
                          item={newItem}
                          width={rect.w}
                          height={rect.h}
                          hidden
                          variant={variant}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
