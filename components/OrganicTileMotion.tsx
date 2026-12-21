"use client";

import type { RefObject } from "react";
import { useEffect, useRef } from "react";

import type { Mode } from "@/lib/types";

interface OrganicTileMotionProps {
  mapRef: RefObject<HTMLDivElement | null>;
  mode: Mode;
  active: boolean;
}

interface Anchor {
  key: string;
  cx: number;
  cy: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

interface PulseSpec {
  phase: number;
  speed: number;
  size: number;
  alpha: number;
}

interface PathSpec {
  points: Point[];
  rgb: string;
  alpha: number;
  width: number;
  glowWidth: number;
  phase: number;
  swaySpeed: number;
  wobbleSpeed: number;
  sway: number;
  pulses: PulseSpec[];
}

interface GapNode {
  x: number;
  y: number;
  radius: number;
  rgb: string;
  phase: number;
  speed: number;
  alpha: number;
}

interface Spore {
  baseX: number;
  baseY: number;
  ampX: number;
  ampY: number;
  phase: number;
  speed: number;
  radius: number;
  rgb: string;
  alpha: number;
}

interface CubicSegment {
  p1x: number;
  p1y: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  p2x: number;
  p2y: number;
}

const TAU = Math.PI * 2;
const PALETTE = [
  "125, 211, 252", // sky
  "56, 189, 248", // cyan
  "52, 211, 153", // emerald
  "147, 197, 253", // periwinkle
  "186, 230, 253", // ice
];

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pointOf(anchor: Anchor): Point {
  return { x: anchor.cx, y: anchor.cy };
}

function buildSegments(path: PathSpec, time: number): CubicSegment[] {
  const pts = path.points;
  const segments: CubicSegment[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    let c1x = p1.x + (p2.x - p0.x) / 6;
    let c1y = p1.y + (p2.y - p0.y) / 6;
    let c2x = p2.x - (p3.x - p1.x) / 6;
    let c2y = p2.y - (p3.y - p1.y) / 6;

    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    const breath =
      0.62 + 0.38 * Math.sin(time * path.swaySpeed + path.phase + i * 0.85);
    const wave1 =
      Math.sin(time * path.wobbleSpeed + path.phase + i * 1.35) *
      path.sway *
      breath;
    const wave2 =
      Math.sin(time * path.wobbleSpeed + path.phase + 0.9 + i * 1.35) *
      path.sway *
      0.82;
    c1x += nx * wave1;
    c1y += ny * wave1;
    c2x += nx * wave2;
    c2y += ny * wave2;

    segments.push({
      p1x: p1.x,
      p1y: p1.y,
      c1x,
      c1y,
      c2x,
      c2y,
      p2x: p2.x,
      p2y: p2.y,
    });
  }
  return segments;
}

function tracePath(ctx: CanvasRenderingContext2D, segments: CubicSegment[]) {
  if (!segments.length) return;
  ctx.beginPath();
  ctx.moveTo(segments[0].p1x, segments[0].p1y);
  for (const segment of segments) {
    ctx.bezierCurveTo(
      segment.c1x,
      segment.c1y,
      segment.c2x,
      segment.c2y,
      segment.p2x,
      segment.p2y
    );
  }
}

function sampleSegments(segments: CubicSegment[], u: number): Point {
  if (!segments.length) return { x: 0, y: 0 };
  const clamped = Math.max(0, Math.min(0.9999, u));
  const scaled = clamped * segments.length;
  const index = Math.min(segments.length - 1, Math.floor(scaled));
  const t = scaled - index;
  const s = segments[index];
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * s.p1x + b * s.c1x + c * s.c2x + d * s.p2x,
    y: a * s.p1y + b * s.c1y + c * s.c2y + d * s.p2y,
  };
}

function wrap(value: number, max: number): number {
  if (max <= 0) return 0;
  return ((value % max) + max) % max;
}

export default function OrganicTileMotion({
  mapRef,
  mode,
  active,
}: OrganicTileMotionProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const map = mapRef.current;
    const canvas = canvasRef.current;
    if (!map || !canvas || !active) return;
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let veins: PathSpec[] = [];
    let tendrils: PathSpec[] = [];
    let nodes: GapNode[] = [];
    let spores: Spore[] = [];
    let rafId = 0;
    let rebuildTimer: number | null = null;
    let disposed = false;
    let lastDraw = 0;

    const rebuildGraph = () => {
      const tileEls = Array.from(
        map.querySelectorAll<HTMLElement>(".tile")
      );
      const anchors: Anchor[] = tileEls
        .map((tile) => ({
          key: tile.dataset.k || "",
          cx: tile.offsetLeft + tile.offsetWidth / 2,
          cy: tile.offsetTop + tile.offsetHeight / 2,
          left: tile.offsetLeft,
          top: tile.offsetTop,
          width: tile.offsetWidth,
          height: tile.offsetHeight,
        }))
        .filter((anchor) => anchor.width > 18 && anchor.height > 18);
      anchors.sort((a, b) => a.key.localeCompare(b.key));

      if (anchors.length < 2 || width < 40 || height < 40) {
        veins = [];
        tendrils = [];
        nodes = [];
        spores = [];
        return;
      }

      let seed = 9173;
      for (const anchor of anchors) seed ^= hashString(anchor.key);
      seed = (seed + anchors.length * 7919) >>> 0;
      const rand = mulberry32(seed);

      veins = [];
      const veinCount = Math.min(5, Math.max(2, Math.floor(anchors.length / 4)));
      for (let v = 0; v < veinCount; v++) {
        const startIndex = Math.floor(rand() * anchors.length);
        const used = new Set<number>([startIndex]);
        const points: Point[] = [pointOf(anchors[startIndex])];
        let current = anchors[startIndex];
        const targetCount =
          anchors.length >= 8 ? 3 + Math.floor(rand() * 2) : 3;
        while (points.length < targetCount) {
          const candidates = anchors
            .map((anchor, index) => ({
              anchor,
              index,
              distance: Math.hypot(
                anchor.cx - current.cx,
                anchor.cy - current.cy
              ),
            }))
            .filter(
              (candidate) =>
                !used.has(candidate.index) && candidate.distance > 55
            )
            .sort((a, b) => a.distance - b.distance)
            .slice(0, 4);
          if (!candidates.length) break;
          const pick =
            candidates[Math.floor(rand() * candidates.length)] ||
            candidates[0];
          used.add(pick.index);
          points.push(pointOf(pick.anchor));
          current = pick.anchor;
        }
        if (points.length < 2) continue;
        const rgb = PALETTE[v % PALETTE.length];
        const pulseCount = rand() < 0.45 ? 2 : 1;
        const pulses: PulseSpec[] = [];
        for (let p = 0; p < pulseCount; p++) {
          pulses.push({
            phase: rand(),
            speed: 0.015 + rand() * 0.016,
            size: 2.5 + rand() * 1.5,
            alpha: 0.5 + rand() * 0.24,
          });
        }
        veins.push({
          points,
          rgb,
          alpha: 0.075 + rand() * 0.025,
          width: 0.9 + rand() * 0.4,
          glowWidth: 9 + rand() * 5,
          phase: rand() * TAU,
          swaySpeed: 0.18 + rand() * 0.1,
          wobbleSpeed: 0.32 + rand() * 0.18,
          sway: 34 + rand() * 30,
          pulses,
        });
      }

      const pairList: Array<{ a: number; b: number; distance: number }> = [];
      for (let i = 0; i < anchors.length; i++) {
        for (let j = i + 1; j < anchors.length; j++) {
          const distance = Math.hypot(
            anchors[i].cx - anchors[j].cx,
            anchors[i].cy - anchors[j].cy
          );
          if (distance >= 55 && distance <= 580) {
            pairList.push({ a: i, b: j, distance });
          }
        }
      }
      pairList.sort((left, right) => left.distance - right.distance);
      tendrils = [];
      const tendrilCount = Math.min(10, Math.max(4, anchors.length - 4));
      const usedPairs = new Set<string>();
      for (const pair of pairList) {
        if (tendrils.length >= tendrilCount) break;
        const pairKey = `${pair.a}:${pair.b}`;
        if (usedPairs.has(pairKey)) continue;
        usedPairs.add(pairKey);
        const a = anchors[pair.a];
        const b = anchors[pair.b];
        const rgb = PALETTE[Math.floor(rand() * PALETTE.length)];
        const pulses: PulseSpec[] = [];
        if (rand() < 0.7) {
          pulses.push({
            phase: rand(),
            speed: 0.032 + rand() * 0.036,
            size: 1.8 + rand() * 1.1,
            alpha: 0.4 + rand() * 0.25,
          });
        }
        tendrils.push({
          points: [pointOf(a), pointOf(b)],
          rgb,
          alpha: 0.045 + rand() * 0.025,
          width: 0.65 + rand() * 0.25,
          glowWidth: 5 + rand() * 4,
          phase: rand() * TAU,
          swaySpeed: 0.24 + rand() * 0.16,
          wobbleSpeed: 0.4 + rand() * 0.22,
          sway: 12 + rand() * 16,
          pulses,
        });
      }

      nodes = [];
      const nodeSeen = new Set<string>();
      const addNode = (x: number, y: number) => {
        const key = `${Math.round(x / 6)}:${Math.round(y / 6)}`;
        if (nodeSeen.has(key) || nodes.length >= 42) return;
        nodeSeen.add(key);
        nodes.push({
          x,
          y,
          radius: 9 + rand() * 13,
          rgb: PALETTE[Math.floor(rand() * PALETTE.length)],
          phase: rand() * TAU,
          speed: 0.35 + rand() * 0.38,
          alpha: 0.045 + rand() * 0.04,
        });
      };
      for (let i = 0; i < anchors.length; i++) {
        for (let j = i + 1; j < anchors.length; j++) {
          const a = anchors[i];
          const b = anchors[j];
          const overlapTop = Math.max(a.top, b.top);
          const overlapBottom = Math.min(a.top + a.height, b.top + b.height);
          const verticalOverlap = overlapBottom - overlapTop;
          if (verticalOverlap > Math.min(a.height, b.height) * 0.35) {
            if (a.left + a.width <= b.left) {
              const gap = b.left - (a.left + a.width);
              if (gap >= 3 && gap <= 16) {
                addNode(
                  (a.left + a.width + b.left) / 2,
                  (overlapTop + overlapBottom) / 2
                );
              }
            } else if (b.left + b.width <= a.left) {
              const gap = a.left - (b.left + b.width);
              if (gap >= 3 && gap <= 16) {
                addNode(
                  (b.left + b.width + a.left) / 2,
                  (overlapTop + overlapBottom) / 2
                );
              }
            }
          }
          const overlapLeft = Math.max(a.left, b.left);
          const overlapRight = Math.min(a.left + a.width, b.left + b.width);
          const horizontalOverlap = overlapRight - overlapLeft;
          if (horizontalOverlap > Math.min(a.width, b.width) * 0.35) {
            if (a.top + a.height <= b.top) {
              const gap = b.top - (a.top + a.height);
              if (gap >= 3 && gap <= 16) {
                addNode(
                  (overlapLeft + overlapRight) / 2,
                  (a.top + a.height + b.top) / 2
                );
              }
            } else if (b.top + b.height <= a.top) {
              const gap = a.top - (b.top + b.height);
              if (gap >= 3 && gap <= 16) {
                addNode(
                  (overlapLeft + overlapRight) / 2,
                  (b.top + b.height + a.top) / 2
                );
              }
            }
          }
        }
      }

      spores = Array.from({ length: 22 }, () => ({
        baseX: rand() * width,
        baseY: rand() * height,
        ampX: 18 + rand() * 72,
        ampY: 14 + rand() * 58,
        phase: rand() * TAU,
        speed: 0.07 + rand() * 0.1,
        radius: 0.7 + rand() * 1.1,
        rgb: PALETTE[Math.floor(rand() * PALETTE.length)],
        alpha: 0.12 + rand() * 0.14,
      }));
    };

    const resizeCanvas = () => {
      const rect = map.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      rebuildGraph();
    };

    const scheduleRebuild = () => {
      if (rebuildTimer !== null) return;
      rebuildTimer = window.setTimeout(() => {
        rebuildTimer = null;
        if (!disposed) rebuildGraph();
      }, 90);
    };

    const drawPath = (
      path: PathSpec,
      time: number,
      segments: CubicSegment[]
    ) => {
      if (!segments.length) return;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      tracePath(ctx, segments);
      ctx.strokeStyle = `rgba(${path.rgb}, ${path.alpha * 0.34})`;
      ctx.lineWidth = path.glowWidth;
      ctx.shadowColor = `rgba(${path.rgb}, 0.34)`;
      ctx.shadowBlur = 18;
      ctx.stroke();
      ctx.shadowBlur = 0;
      tracePath(ctx, segments);
      ctx.strokeStyle = `rgba(${path.rgb}, ${path.alpha})`;
      ctx.lineWidth = path.width;
      ctx.stroke();
      ctx.restore();

      for (const pulse of path.pulses) {
        const raw = (time * pulse.speed + pulse.phase) % 1;
        const u = raw < 0 ? raw + 1 : raw;
        const envelope = Math.pow(Math.sin(Math.PI * u), 0.78);
        if (envelope < 0.035) continue;
        const tailSteps = 11;
        for (let step = tailSteps; step >= 1; step--) {
          const uu = u - step * 0.007;
          if (uu < 0) continue;
          const trailPoint = sampleSegments(segments, uu);
          const taper = 1 - step / tailSteps;
          ctx.fillStyle = `rgba(${path.rgb}, ${
            pulse.alpha * envelope * taper * 0.18
          })`;
          ctx.beginPath();
          ctx.arc(
            trailPoint.x,
            trailPoint.y,
            pulse.size * (0.35 + taper * 0.55),
            0,
            TAU
          );
          ctx.fill();
        }
        const head = sampleSegments(segments, u);
        ctx.save();
        ctx.shadowColor = `rgba(${path.rgb}, ${0.45 * envelope})`;
        ctx.shadowBlur = 14;
        ctx.fillStyle = `rgba(${path.rgb}, ${pulse.alpha * envelope * 0.9})`;
        ctx.beginPath();
        ctx.arc(head.x, head.y, pulse.size, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
    };

    const drawFrame = (now: number) => {
      if (disposed) return;
      rafId = window.requestAnimationFrame(drawFrame);
      if (document.hidden) return;
      if (now - lastDraw < 32) return;
      lastDraw = now;
      if (!width || !height) return;
      const time = now / 1000;
      ctx.clearRect(0, 0, width, height);
      ctx.save();
      ctx.globalCompositeOperation = "screen";

      for (const node of nodes) {
        const pulse = 0.45 + 0.55 * Math.sin(time * node.speed + node.phase);
        const radius = node.radius * (0.88 + 0.22 * pulse);
        const alpha = node.alpha * (0.55 + 0.55 * pulse);
        const gradient = ctx.createRadialGradient(
          node.x,
          node.y,
          0,
          node.x,
          node.y,
          radius
        );
        gradient.addColorStop(0, `rgba(${node.rgb}, ${alpha})`);
        gradient.addColorStop(1, `rgba(${node.rgb}, 0)`);
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(node.x, node.y, radius, 0, TAU);
        ctx.fill();
      }

      for (const tendril of tendrils) {
        const segments = buildSegments(tendril, time);
        drawPath(tendril, time, segments);
      }

      for (const vein of veins) {
        const segments = buildSegments(vein, time);
        drawPath(vein, time, segments);
      }

      for (const spore of spores) {
        const x = wrap(
          spore.baseX +
            Math.sin(time * spore.speed + spore.phase) * spore.ampX +
            Math.cos(time * spore.speed * 0.63 + spore.phase) *
              spore.ampX *
              0.35,
          width
        );
        const y = wrap(
          spore.baseY +
            Math.cos(time * spore.speed * 0.82 + spore.phase * 1.3) *
              spore.ampY +
            Math.sin(time * spore.speed * 0.57 + spore.phase) *
              spore.ampY *
              0.3,
          height
        );
        const pulse = 0.55 + 0.45 * Math.sin(time * 0.55 + spore.phase);
        ctx.save();
        ctx.shadowColor = `rgba(${spore.rgb}, ${0.35 * pulse})`;
        ctx.shadowBlur = 8;
        ctx.fillStyle = `rgba(${spore.rgb}, ${spore.alpha * pulse})`;
        ctx.beginPath();
        ctx.arc(x, y, spore.radius, 0, TAU);
        ctx.fill();
        ctx.restore();
      }

      ctx.restore();
    };

    resizeCanvas();
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (disposed) return;
            resizeCanvas();
          })
        : null;
    resizeObserver?.observe(map);
    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => scheduleRebuild())
        : null;
    mutationObserver?.observe(map, { childList: true });
    window.addEventListener("resize", resizeCanvas);
    rafId = window.requestAnimationFrame(drawFrame);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      if (rebuildTimer !== null) window.clearTimeout(rebuildTimer);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener("resize", resizeCanvas);
      ctx.clearRect(0, 0, width, height);
    };
  }, [active, mapRef, mode]);

  return <canvas ref={canvasRef} className="organic-motion-canvas" aria-hidden="true" />;
}
