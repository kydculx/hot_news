"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

import { PageCurlRenderer } from "@/lib/page-curl-renderer";
import { tileBackground } from "@/lib/display";
import type { Rect } from "@/lib/layout";
import {
  captureTileFaceSnapshot,
  solidColorCanvas,
} from "@/lib/tile-snapshot";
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

type PageTurnPhase = "preparing" | "ready" | "fallback";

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
  const [phase, setPhase] = useState<PageTurnPhase>("preparing");

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const clockRef = useRef<HTMLDivElement | null>(null);
  const oldSnapshotRef = useRef<HTMLDivElement | null>(null);
  const newSnapshotRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<PageCurlRenderer | null>(null);
  const rendererKeyRef = useRef("");

  useEffect(() => {
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
      rendererKeyRef.current = "";
    };
  }, []);

  useEffect(() => {
    if (waiting) return;
    const oldElement = oldSnapshotRef.current;
    if (!oldElement) return;
    const newElement = newSnapshotRef.current;
    if (newItem && !newElement) return;

    let cancelled = false;
    const dpr = Math.min(
      2,
      Math.max(1, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1)
    );
    const fromPromise = captureTileFaceSnapshot(
      oldElement,
      oldItem,
      rect.w,
      rect.h,
      variant,
      dpr
    );
    const toPromise =
      newItem && newElement
        ? captureTileFaceSnapshot(
            newElement,
            newItem,
            rect.w,
            rect.h,
            variant,
            dpr
          )
        : Promise.resolve(solidColorCanvas(backBg));

    Promise.all([fromPromise, toPromise])
      .then(([from, to]) => {
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const key = `${rect.w.toFixed(2)}x${rect.h.toFixed(2)}:${dpr}`;
        let renderer = rendererRef.current;
        if (!renderer || rendererKeyRef.current !== key) {
          renderer?.dispose();
          renderer = new PageCurlRenderer(canvas, {
            width: rect.w,
            height: rect.h,
            dpr,
          });
          rendererRef.current = renderer;
          rendererKeyRef.current = key;
        }
        renderer.setTextures(from, to);
        renderer.render(0);
        if (cancelled) return;
        setPhase("ready");
      })
      .catch(() => {
        if (!cancelled) setPhase("fallback");
      });

    return () => {
      cancelled = true;
    };
  }, [
    backBg,
    newItem,
    oldItem,
    rect.h,
    rect.w,
    variant,
    waiting,
  ]);

  useEffect(() => {
    if (phase !== "ready" || waiting) return;
    const renderer = rendererRef.current;
    const clock = clockRef.current;
    if (!renderer || !clock) return;

    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      renderer.render(1);
      return;
    }

    const computed = getComputedStyle(clock);
    const durationRaw = computed.animationDuration || "1.44s";
    const durationParsed = Number.parseFloat(durationRaw);
    const duration = Number.isFinite(durationParsed)
      ? durationParsed * (durationRaw.trim().endsWith("ms") ? 1 : 1000)
      : 1440;

    let animation: Animation | null = null;
    const startedAt = performance.now();
    let frame = 0;
    let lastEased = -1;

    const tick = () => {
      if (!animation) {
        const running =
          typeof clock.getAnimations === "function"
            ? clock.getAnimations()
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
      if (Math.abs(eased - lastEased) > 0.0001 || rawProgress >= 1) {
        lastEased = eased;
        renderer.render(eased);
      }

      if (rawProgress < 1) {
        frame = requestAnimationFrame(tick);
      }
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [phase, waiting]);

  const rootStyle = {
    left: rect.x,
    top: rect.y,
    width: rect.w,
    height: rect.h,
    "--back-bg": backBg,
  } as CSSProperties;

  const fixedHalfStyle: CSSProperties = hfold
    ? { width: rect.w, height: rect.h, left: -rect.w / 2, top: 0 }
    : { width: rect.w, height: rect.h, left: 0, top: -rect.h / 2 };
  const fullFaceStyle: CSSProperties = {
    width: rect.w,
    height: rect.h,
    left: 0,
    top: 0,
  };

  return (
    <div
      className={`page-turn ${hfold ? "hfold" : "vfold"} ${phase}${settling ? " settling" : ""}${waiting ? " waiting" : ""}`}
      style={rootStyle}
      aria-hidden="true"
    >
      <div className="turn-scene">
        <div className="turn-sheet">
          {phase === "fallback" ? (
            <div className="sheet-fixed">
              <div className="fixed-front">
                <div className="sheet-face" style={fixedHalfStyle}>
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
          ) : null}

          <div ref={clockRef} className="sheet-free">
            {phase === "fallback" ? (
              <>
                <div className="free-front">
                  <div className="sheet-face" style={fullFaceStyle}>
                    <TileFace
                      item={oldItem}
                      width={rect.w}
                      height={rect.h}
                      hidden
                      variant={variant}
                    />
                  </div>
                </div>
                <div className="free-back">
                  {newItem ? (
                    <div className="back-content">
                      <div className="sheet-face" style={fixedHalfStyle}>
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
              </>
            ) : null}
          </div>
        </div>
      </div>

      <canvas ref={canvasRef} className="page-turn-canvas" />

      {phase === "preparing" ? (
        <div className="turn-placeholder">
          <TileFace
            item={oldItem}
            width={rect.w}
            height={rect.h}
            hidden
            variant={variant}
          />
        </div>
      ) : null}

      {!waiting && phase === "preparing" ? (
        <div className="page-snapshot-layer" aria-hidden="true">
          <div
            ref={oldSnapshotRef}
            className="page-snapshot"
            style={{ width: rect.w, height: rect.h }}
          >
            <TileFace
              item={oldItem}
              width={rect.w}
              height={rect.h}
              hidden
              variant={variant}
            />
          </div>
          {newItem ? (
            <div
              ref={newSnapshotRef}
              className="page-snapshot"
              style={{ width: rect.w, height: rect.h }}
            >
              <TileFace
                item={newItem}
                width={rect.w}
                height={rect.h}
                hidden
                variant={variant}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
