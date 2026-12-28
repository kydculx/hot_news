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
    let lastTime = 0;
    let mapRect = map.getBoundingClientRect();
    let refreshTimer: number | null = null;
    let resizeSettleTimer: number | null = null;

    const applyTileGeometry = (
      tile: TileSample,
      left: number,
      top: number,
      width: number,
      height: number
    ) => {
      const diagonal = Math.hypot(width, height) + 2;
      const sizeChanged =
        Math.abs(tile.width - width) > 0.1 ||
        Math.abs(tile.height - height) > 0.1 ||
        Math.abs(tile.diagonal - diagonal) > 0.1;
      tile.left = left;
      tile.top = top;
      tile.width = width;
      tile.height = height;
      tile.diagonal = diagonal;
      if (!sizeChanged) return;
      // 회전해도 타일 네 모서리까지 빈틈없이 덮도록 유리 레이어를 타일 대각선 크기의 정사각형으로 잡는다.
      if (tile.glow) {
        tile.glow.style.left = "0px";
        tile.glow.style.top = "0px";
        tile.glow.style.width = `${diagonal.toFixed(1)}px`;
        tile.glow.style.height = `${diagonal.toFixed(1)}px`;
      }
      if (tile.beam) {
        tile.beam.style.width = `${diagonal.toFixed(1)}px`;
        tile.beam.style.height = `${diagonal.toFixed(1)}px`;
        tile.beam.style.left = `${((width - diagonal) / 2).toFixed(1)}px`;
        tile.beam.style.top = `${((height - diagonal) / 2).toFixed(1)}px`;
      }
    };

    const refreshTiles = () => {
      mapRect = map.getBoundingClientRect();
      const nodes = Array.from(map.querySelectorAll<HTMLElement>(".tile"));
      tiles = nodes.map((el) => {
        const sheen = el.querySelector<HTMLElement>(".tile-glass-reflection");
        const glow = sheen?.querySelector<HTMLElement>(".glass-glow") ?? null;
        const beam = sheen?.querySelector<HTMLElement>(".glass-beam") ?? null;
        const tile: TileSample = {
          el,
          sheen,
          glow,
          beam,
          left: el.offsetLeft,
          top: el.offsetTop,
          width: 0,
          height: 0,
          diagonal: 0,
        };
        applyTileGeometry(
          tile,
          el.offsetLeft,
          el.offsetTop,
          el.offsetWidth,
          el.offsetHeight
        );
        return tile;
      });
    };

    // 리사이즈 중 CSS 전환으로 타일 위치·크기가 바뀌는 동안에도
    // 포인터가 올라간 타일의 실제 기하값을 즉시 반영한다.
    const syncTileGeometry = (el: HTMLElement): TileSample | null => {
      let tile = tiles.find((sample) => sample.el === el) ?? null;
      if (!tile) {
        refreshTiles();
        tile = tiles.find((sample) => sample.el === el) ?? null;
      }
      if (tile) {
        applyTileGeometry(
          tile,
          el.offsetLeft,
          el.offsetTop,
          el.offsetWidth,
          el.offsetHeight
        );
      }
      return tile;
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
      const activeTile =
        hoveredTile && hoveredTile.isConnected ? hoveredTile : null;
      for (const tile of tiles) {
        if (tile.el !== activeTile || tile.width < 12 || tile.height < 12) {
          writeTile(tile, 0, 50, 35, 120);
          continue;
        }
        const right = tile.left + tile.width;
        const bottom = tile.top + tile.height;
        const closestX = clamp(lightX, tile.left, right);
        const closestY = clamp(lightY, tile.top, bottom);
        const dx = lightX - closestX;
        const dy = lightY - closestY;
        const distance = Math.hypot(dx, dy);
        const inside = distance <= 0.01;
        if (!inside) {
          writeTile(tile, 0, 50, 35, 120);
          continue;
        }
        const light = Math.min(MAX_LIGHT, lightStrength);
        const lx = ((lightX - tile.left) / tile.width) * 100;
        const ly = ((lightY - tile.top) / tile.height) * 100;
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
      const targetSample = targetTile
        ? syncTileGeometry(targetTile)
        : null;
      if (targetTile !== hoveredTile) {
        hoveredTile = targetTile;
        if (targetTile && targetSample) {
          // 호버가 시작되는 순간에는 포인터 위치가 아니라 타일 안의 랜덤한 지점에서
          // 빛이 나타난 뒤 포인터 쪽으로 자연스럽게 흘러가게 한다.
          lightX =
            targetSample.left +
            targetSample.width * (0.16 + Math.random() * 0.68);
          lightY =
            targetSample.top +
            targetSample.height * (0.16 + Math.random() * 0.68);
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
      if (event.pointerType === "touch") return;
      updatePointer(event);
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      updatePointer(event, true);
    };
    const handlePointerLeave = () => {
      targetStrength = 0;
      hoveredTile = null;
      requestUpdate();
    };
    const handleTransitionEnd = (event: TransitionEvent) => {
      const target = event.target;
      if (
        !(target instanceof HTMLElement) ||
        !target.classList.contains("tile")
      ) {
        return;
      }
      if (
        event.propertyName === "left" ||
        event.propertyName === "top" ||
        event.propertyName === "width" ||
        event.propertyName === "height"
      ) {
        scheduleRefresh();
      }
    };
    const handleWindowResize = () => {
      refreshTiles();
      // 전환이 끝난 뒤 최종 위치·크기를 한 번 더 반영한다.
      if (resizeSettleTimer !== null) window.clearTimeout(resizeSettleTimer);
      resizeSettleTimer = window.setTimeout(() => {
        resizeSettleTimer = null;
        if (!disposed) refreshTiles();
      }, 780);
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
    window.addEventListener("resize", handleWindowResize);
    map.addEventListener("transitionend", handleTransitionEnd);
    map.addEventListener("pointermove", handlePointerMove, { passive: true });
    map.addEventListener("pointerdown", handlePointerDown, { passive: true });
    map.addEventListener("pointerleave", handlePointerLeave, { passive: true });

    return () => {
      disposed = true;
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      if (resizeSettleTimer !== null) window.clearTimeout(resizeSettleTimer);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener("resize", handleWindowResize);
      map.removeEventListener("transitionend", handleTransitionEnd);
      map.removeEventListener("pointermove", handlePointerMove);
      map.removeEventListener("pointerdown", handlePointerDown);
      map.removeEventListener("pointerleave", handlePointerLeave);
      clearAll();
    };
  }, [active, mapRef]);

  return null;
}
