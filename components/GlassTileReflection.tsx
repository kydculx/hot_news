"use client";

import type { RefObject } from "react";
import { useEffect } from "react";

interface GlassTileReflectionProps {
  mapRef: RefObject<HTMLDivElement | null>;
  active: boolean;
}

interface TileSample {
  el: HTMLElement;
  sheen: HTMLElement | null;
  glow: HTMLElement | null;
  beam: HTMLElement | null;
  left: number;
  top: number;
  width: number;
  height: number;
  diagonal: number;
}

interface TileVisual {
  light: number;
  x: number;
  y: number;
  angle: number;
}

const INFLUENCE_RADIUS = 245;
const MAX_LIGHT = 0.92;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export default function GlassTileReflection({
  mapRef,
  active,
}: GlassTileReflectionProps) {
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !active) return;

    let tiles: TileSample[] = [];
    const previous = new Map<HTMLElement, TileVisual>();
    let rafId = 0;
    let disposed = false;
    let targetX = 0;
    let targetY = 0;
    let lightX = 0;
    let lightY = 0;
    let lightStrength = 0;
    let targetStrength = 0;
    let hasPointer = false;
    let hoveredTile: HTMLElement | null = null;
    let activeTouchId: number | null = null;
    let lastTime = 0;
    let mapRect = map.getBoundingClientRect();
    let refreshTimer: number | null = null;

    const refreshTiles = () => {
      mapRect = map.getBoundingClientRect();
      const nodes = Array.from(map.querySelectorAll<HTMLElement>(".tile"));
      tiles = nodes.map((el) => {
        const sheen = el.querySelector<HTMLElement>(".tile-glass-reflection");
        const glow = sheen?.querySelector<HTMLElement>(".glass-glow") ?? null;
        const beam = sheen?.querySelector<HTMLElement>(".glass-beam") ?? null;
        const width = el.offsetWidth;
        const height = el.offsetHeight;
        // 회전해도 타일 네 모서리까지 빈틈없이 덮도록 유리 레이어를 타일 대각선 크기의 정사각형으로 잡는다.
        const diagonal = Math.hypot(width, height) + 2;
        if (glow) {
          glow.style.left = "0px";
          glow.style.top = "0px";
          glow.style.width = `${diagonal.toFixed(1)}px`;
          glow.style.height = `${diagonal.toFixed(1)}px`;
        }
        if (beam) {
          beam.style.width = `${diagonal.toFixed(1)}px`;
          beam.style.height = `${diagonal.toFixed(1)}px`;
          beam.style.left = `${((width - diagonal) / 2).toFixed(1)}px`;
          beam.style.top = `${((height - diagonal) / 2).toFixed(1)}px`;
        }
        return {
          el,
          sheen,
          glow,
          beam,
          left: el.offsetLeft,
          top: el.offsetTop,
          width,
          height,
          diagonal,
        };
      });
    };

    const scheduleRefresh = () => {
      if (refreshTimer !== null) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        if (!disposed) refreshTiles();
      }, 80);
    };

    const writeTile = (
      tile: TileSample,
      light: number,
      lx: number,
      ly: number,
      angle: number
    ) => {
      const prev = previous.get(tile.el);
      const roundedLight = Math.round(light * 1000) / 1000;
      const next: TileVisual = {
        light: roundedLight,
        x: Math.round(lx * 10) / 10,
        y: Math.round(ly * 10) / 10,
        angle: Math.round(angle * 10) / 10,
      };
      if (
        prev &&
        Math.abs(prev.light - roundedLight) < 0.002 &&
        Math.abs(prev.x - next.x) < 0.15 &&
        Math.abs(prev.y - next.y) < 0.15 &&
        Math.abs(prev.angle - next.angle) < 0.3
      ) {
        return;
      }
      previous.set(tile.el, next);
      // iOS WebKit은 상속 커스텀 프로퍼티를 매 프레임 갱신하면 메모리를 회수하지
      // 못한다(WebKit bug 337002). 표준 opacity/transform만 직접 갱신한다.
      const sheen = tile.sheen;
      if (!sheen) return;
      if (roundedLight <= 0.001) {
        sheen.style.opacity = "0";
        return;
      }
      sheen.style.opacity = roundedLight.toFixed(3);
      if (tile.glow) {
        const half = tile.diagonal / 2;
        const tx = (next.x / 100) * tile.width - half;
        const ty = (next.y / 100) * tile.height - half;
        tile.glow.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
      }
      if (tile.beam) {
        tile.beam.style.transform = `rotate(${(next.angle - 90).toFixed(1)}deg)`;
      }
    };

    const clearAll = () => {
      for (const tile of tiles) {
        if (tile.sheen) tile.sheen.style.opacity = "0";
      }
      previous.clear();
    };

    const requestUpdate = () => {
      if (disposed || rafId !== 0) return;
      rafId = window.requestAnimationFrame(updateLight);
    };

    const updateLight = (time: number) => {
      rafId = 0;
      if (disposed) return;
      if (document.hidden) {
        requestUpdate();
        return;
      }
      const dt = Math.min(0.05, lastTime ? (time - lastTime) / 1000 : 1 / 60);
      lastTime = time;
      const ease = 1 - Math.exp(-dt * (targetStrength > 0 ? 10.5 : 6.5));
      lightStrength += (targetStrength - lightStrength) * ease;
      lightX += (targetX - lightX) * ease;
      lightY += (targetY - lightY) * ease;
      if (lightStrength < 0.0015 && targetStrength === 0) {
        if (hasPointer) {
          hasPointer = false;
          clearAll();
        }
        return;
      }
      requestUpdate();
      if (!tiles.length) return;
      for (const tile of tiles) {
        if (tile.width < 12 || tile.height < 12) continue;
        const right = tile.left + tile.width;
        const bottom = tile.top + tile.height;
        const closestX = clamp(lightX, tile.left, right);
        const closestY = clamp(lightY, tile.top, bottom);
        const dx = lightX - closestX;
        const dy = lightY - closestY;
        const distance = Math.hypot(dx, dy);
        const inside = distance <= 0.01;
        const falloff = inside
          ? 1
          : Math.max(0, 1 - distance / INFLUENCE_RADIUS);
        if (falloff <= 0) {
          writeTile(tile, 0, 50, 35, 120);
          continue;
        }
        const proximity = inside ? 1 : Math.pow(falloff, 2.35);
        const light = Math.min(
          MAX_LIGHT,
          proximity * lightStrength * (inside ? 1 : 0.55)
        );
        const lx = inside
          ? ((lightX - tile.left) / tile.width) * 100
          : ((closestX - tile.left) / tile.width) * 100;
        const ly = inside
          ? ((lightY - tile.top) / tile.height) * 100
          : ((closestY - tile.top) / tile.height) * 100;
        const cx = tile.left + tile.width / 2;
        const cy = tile.top + tile.height / 2;
        const angle =
          (Math.atan2(lightY - cy, lightX - cx) * 180) / Math.PI + 90;
        writeTile(tile, light, clamp(lx, 0, 100), clamp(ly, 0, 100), angle);
      }
    };

    const updatePointer = (event: PointerEvent, force = false) => {
      if (!force && event.pointerType === "touch") return;
      mapRect = map.getBoundingClientRect();
      targetX = event.clientX - mapRect.left;
      targetY = event.clientY - mapRect.top;
      const inside =
        targetX >= 0 &&
        targetY >= 0 &&
        targetX <= mapRect.width &&
        targetY <= mapRect.height;
      if (!inside) {
        targetStrength = 0;
        hoveredTile = null;
        return;
      }
      const pointed = document.elementFromPoint(event.clientX, event.clientY);
      const targetTile = pointed
        ? pointed.closest<HTMLElement>(".tile")
        : null;
      if (targetTile !== hoveredTile) {
        hoveredTile = targetTile;
        if (targetTile) {
          // 호버가 시작되는 순간에는 포인터 위치가 아니라 타일 안의 랜덤한 지점에서
          // 빛이 나타난 뒤 포인터 쪽으로 자연스럽게 흘러가게 한다.
          const tileRect = targetTile.getBoundingClientRect();
          const tileLeft = tileRect.left - mapRect.left;
          const tileTop = tileRect.top - mapRect.top;
          lightX =
            tileLeft + tileRect.width * (0.16 + Math.random() * 0.68);
          lightY =
            tileTop + tileRect.height * (0.16 + Math.random() * 0.68);
          lightStrength = Math.max(lightStrength, 0.42);
        }
      }
      if (!hasPointer) {
        hasPointer = true;
      }
      targetStrength = 1;
      requestUpdate();
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") {
        if (activeTouchId !== event.pointerId) return;
        updatePointer(event, true);
        return;
      }
      updatePointer(event);
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch") {
        activeTouchId = event.pointerId;
      }
      updatePointer(event, true);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (event.pointerType === "touch") {
        if (activeTouchId === event.pointerId) activeTouchId = null;
        targetStrength = 0;
        hoveredTile = null;
        requestUpdate();
      }
    };
    const handlePointerLeave = () => {
      targetStrength = 0;
      hoveredTile = null;
      requestUpdate();
    };
    const handlePointerCancel = (event: PointerEvent) => {
      if (event.pointerType === "touch" && activeTouchId === event.pointerId) {
        activeTouchId = null;
      }
      targetStrength = 0;
      hoveredTile = null;
      requestUpdate();
    };

    refreshTiles();
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!disposed) refreshTiles();
          })
        : null;
    resizeObserver?.observe(map);
    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => scheduleRefresh())
        : null;
    mutationObserver?.observe(map, { childList: true });
    window.addEventListener("resize", refreshTiles);
    map.addEventListener("pointermove", handlePointerMove, { passive: true });
    map.addEventListener("pointerdown", handlePointerDown, { passive: true });
    map.addEventListener("pointerup", handlePointerUp, { passive: true });
    map.addEventListener("pointerleave", handlePointerLeave, { passive: true });
    map.addEventListener("pointercancel", handlePointerCancel, { passive: true });

    return () => {
      disposed = true;
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener("resize", refreshTiles);
      map.removeEventListener("pointermove", handlePointerMove);
      map.removeEventListener("pointerdown", handlePointerDown);
      map.removeEventListener("pointerup", handlePointerUp);
      map.removeEventListener("pointerleave", handlePointerLeave);
      map.removeEventListener("pointercancel", handlePointerCancel);
      clearAll();
    };
  }, [active, mapRef]);

  return null;
}
