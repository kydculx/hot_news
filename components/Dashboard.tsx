"use client";

import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { getModeItems } from "@/lib/types";
import type { AppData, Item, Mode } from "@/lib/types";
import { layoutBentoRects } from "@/lib/layout";
import type { Rect } from "@/lib/layout";
import { heatValue, movementDir } from "@/lib/display";
import {
  DEFAULT_SETTINGS,
  FOLD_DURATION_MIN,
} from "@/lib/inventory-limits";
import { SITE_NAME } from "@/lib/site";

import BreakingTicker from "./BreakingTicker";
import FocusedArticle from "./FocusedArticle";
import type { FocusOrigin } from "./FocusedArticle";
import GlassTileReflection from "./GlassTileReflection";
import PageTurn from "./PageTurn";
import TileFace from "./TileFace";
import TileLoadingGrid from "./TileLoadingGrid";

// 같은 타일(키워드)이라도 제목·요약·본문·대표 이미지 중 하나라도 바뀌면
// 다른 기사로 보고 책 넘김 효과를 실행한다.
// 점수·순위·상태·등락·위치 변화만으로는 접히지 않고 부드럽게 재배치/색상만 갱신한다.
type DiffField = "title" | "summary" | "content" | "image";

const NEWS_DIFF_FIELDS: DiffField[] = ["title", "summary", "content", "image"];
const SEARCH_DIFF_FIELDS: DiffField[] = ["title", "summary", "content", "image"];
const EMPTY_ITEMS: Item[] = [];

const useBrowserLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

interface DiffResult {
  changed: Set<string>;
  removed: Set<string>;
}

function itemSig(item: Item, fields: DiffField[]): string {
  return fields.map((field) => String(item[field] ?? "")).join("|");
}

function diffItems(
  oldItems: Item[],
  newItems: Item[],
  fields: DiffField[]
): DiffResult {
  const oldMap = new Map(oldItems.map((item) => [item.keyword, item]));
  const changed = new Set<string>();
  const removed = new Set<string>();
  const seen = new Set<string>();

  for (const item of newItems) {
    seen.add(item.keyword);
    const old = oldMap.get(item.keyword);
    if (!old || itemSig(old, fields) !== itemSig(item, fields)) {
      changed.add(item.keyword);
    }
  }
  for (const item of oldItems) {
    if (!seen.has(item.keyword)) removed.add(item.keyword);
  }
  return { changed, removed };
}

interface FoldCover {
  id: number;
  mode: Mode;
  rect: Rect;
  oldItem: Item;
  newItem?: Item;
  settling: boolean;
  waiting: boolean;
}

interface ShimmerSpec {
  delay: number;
  duration: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  startAngle: number;
  endAngle: number;
}

interface EdgeGlowSpec {
  delay: number;
  duration: number;
  startAngle: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatUpdateTime(value: string): string {
  const raw = String(value || "");
  const match = /T(\d{2}):(\d{2})/.exec(raw) || /^(\d{2}):(\d{2})$/.exec(raw.trim());
  if (!match) return "--:--";
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return "--:--";
  }
  const period = hours >= 12 ? "PM" : "AM";
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${period}${String(hour12).padStart(2, "0")}:${match[2]}`;
}

function modeLimit(data: AppData | null, mode: Mode): number | undefined {
  if (!data) return undefined;
  const raw = mode === "search" ? data.searchLimit : data.newsLimit;
  const limit = Number(raw);
  return Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : undefined;
}

function slotItems(items: Item[], slotCount: number): Item[] {
  return items.length > slotCount ? items.slice(0, slotCount) : items;
}

/**
 * 타일 위치는 아이템 개수가 아니라 고정 슬롯 번호(index)로 계산한다.
 * 중간에 항목이 빠지거나 늘어도 기존 자리의 타일이 이동하지 않는다.
 */
function layoutItemRects(
  items: Item[],
  slotCount: number,
  width: number,
  height: number
): Record<string, Rect> {
  if (slotCount <= 0 || width <= 0 || height <= 0) return {};
  const slots = Array.from({ length: slotCount }, (_, index) => ({
    key: `slot-${index}`,
  }));
  const slotRects = layoutBentoRects(slots, width, height);
  const rects: Record<string, Rect> = {};
  items.forEach((item, index) => {
    const rect = slotRects[`slot-${index}`];
    if (rect) rects[item.keyword] = rect;
  });
  return rects;
}

export default function Dashboard({ initialData }: { initialData: AppData | null }) {
  const [data, setData] = useState<AppData | null>(initialData);
  const dataRef = useRef<AppData | null>(initialData);
  const [mode, setMode] = useState<Mode>("news");
  const modeRef = useRef<Mode>("news");

  const [selectedKeyword, setSelectedKeyword] = useState<string | null>(null);
  const [selectedSearchKeyword, setSelectedSearchKeyword] = useState<string | null>(null);
  const [focusOrigin, setFocusOrigin] = useState<FocusOrigin | null>(null);

  const mapRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const sizeRef = useRef({ w: 0, h: 0 });

  const [covers, setCovers] = useState<FoldCover[]>([]);
  const [shimmerTiles, setShimmerTiles] = useState<Map<string, ShimmerSpec>>(
    () => new Map()
  );
  const [edgeGlowTiles, setEdgeGlowTiles] = useState<Map<string, EdgeGlowSpec>>(
    () => new Map()
  );
  const [lockedKeys, setLockedKeys] = useState<Set<string>>(() => new Set());
  const [fxNew, setFxNew] = useState<Set<string>>(() => new Set());
  const [fxReveal, setFxReveal] = useState<Set<string>>(() => new Set());
  const [fxGlow, setFxGlow] = useState<Set<string>>(() => new Set());
  const [folding, setFolding] = useState(false);
  const inFlightRef = useRef(false);
  const dataSigRef = useRef(initialData ? JSON.stringify(initialData) : "");
  const foldRunRef = useRef(0);
  const coverIdRef = useRef(0);
  const touchHoverRef = useRef<HTMLElement | null>(null);
  const touchPointerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);

  /* 측정: 맵 영역 크기 (타일 배치 계산용) */
  useBrowserLayoutEffect(() => {
    const el = mapRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (sizeRef.current.w === w && sizeRef.current.h === h) return;
      sizeRef.current = { w, h };
      setSize({ w, h });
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

  /* 문서 제목/모드 클래스 */
  useEffect(() => {
    document.title = SITE_NAME;
    document.body.classList.toggle("mode-search", mode === "search");
  }, [mode]);

  /* 접힘 중에는 hover 확대를 막는다 */
  useEffect(() => {
    document.body.classList.toggle("folding", folding);
    return () => {
      document.body.classList.remove("folding");
    };
  }, [folding]);

  useEffect(() => {
    return () => {
      foldRunRef.current += 1;
      document.body.classList.remove("folding");
      document.body.classList.remove("mode-search");
    };
  }, []);

  /* 모바일에서 타일을 문지르다가 브라우저 뒤로가기·새로고침으로 이탈하지 않게 막는다 */
  useEffect(() => {
    const el = mapRef.current;
    if (!el) return;
    const blockTouchMove = (event: TouchEvent) => {
      if (event.touches.length === 1 && event.cancelable) {
        event.preventDefault();
      }
    };
    const blockGesture = (event: Event) => {
      event.preventDefault();
    };
    el.addEventListener("touchmove", blockTouchMove, { passive: false });
    el.addEventListener("gesturestart", blockGesture, { passive: false });
    return () => {
      el.removeEventListener("touchmove", blockTouchMove);
      el.removeEventListener("gesturestart", blockGesture);
    };
  }, []);

  /* 랜덤 타일 shimmer 효과 */
  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    let stopped = false;
    let nextTimer: number | null = null;
    let clearTimer: number | null = null;
    let previousKeys = new Set<string>();

    const schedule = () => {
      const delay = 3600 + Math.random() * 3600;
      nextTimer = window.setTimeout(() => {
        if (stopped) return;
        if (clearTimer !== null) {
          window.clearTimeout(clearTimer);
          clearTimer = null;
        }
        const allKeys = Array.from(
          document.querySelectorAll<HTMLElement>(".tile")
        )
          .map((tile) => tile.dataset.k || "")
          .filter(Boolean);
        if (allKeys.length) {
          const freshKeys = allKeys.filter((key) => !previousKeys.has(key));
          const available = freshKeys.length ? freshKeys : allKeys;
          const count = Math.min(
            available.length,
            Math.random() < 0.78 ? 1 : 2
          );
          const chosen: string[] = [];
          while (chosen.length < count) {
            const pick =
              available[Math.floor(Math.random() * available.length)];
            if (pick && !chosen.includes(pick)) chosen.push(pick);
          }
          previousKeys = new Set(chosen);
          const specs = new Map<string, ShimmerSpec>();
          let maxLife = 0;
          chosen.forEach((key, index) => {
            const direction = Math.random() * Math.PI * 2;
            const dx = Math.cos(direction);
            const dy = Math.sin(direction);
            const reach = 64 + Math.random() * 8;
            const gradientBase =
              (direction * 180) / Math.PI + 90 + (Math.random() - 0.5) * 14;
            const spec: ShimmerSpec = {
              delay:
                count > 1
                  ? index * 180 + Math.round(Math.random() * 160)
                  : 0,
              duration: Math.round(2200 + Math.random() * 1100),
              startX: 50 - dx * reach,
              startY: 50 - dy * reach,
              endX: 50 + dx * reach,
              endY: 50 + dy * reach,
              startAngle: gradientBase - 7,
              endAngle: gradientBase + 7,
            };
            specs.set(key, spec);
            maxLife = Math.max(maxLife, spec.delay + spec.duration + 200);
          });
          setShimmerTiles(specs);
          clearTimer = window.setTimeout(() => {
            if (!stopped) setShimmerTiles(new Map());
          }, maxLife);
        }
        schedule();
      }, delay);
    };

    schedule();
    return () => {
      stopped = true;
      if (nextTimer !== null) window.clearTimeout(nextTimer);
      if (clearTimer !== null) window.clearTimeout(clearTimer);
    };
  }, []);

  /* 랜덤 타일 테두리 빛 효과 */
  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    let stopped = false;
    let nextTimer: number | null = null;
    let clearTimer: number | null = null;
    let previousKeys = new Set<string>();

    const schedule = () => {
      const delay = 2800 + Math.random() * 3400;
      nextTimer = window.setTimeout(() => {
        if (stopped) return;
        if (clearTimer !== null) {
          window.clearTimeout(clearTimer);
          clearTimer = null;
        }
        const allKeys = Array.from(
          document.querySelectorAll<HTMLElement>(".tile")
        )
          .map((tile) => tile.dataset.k || "")
          .filter(Boolean);
        if (allKeys.length) {
          const freshKeys = allKeys.filter((key) => !previousKeys.has(key));
          const available = freshKeys.length ? freshKeys : allKeys;
          const count = Math.min(
            available.length,
            Math.random() < 0.8 ? 1 : 2
          );
          const chosen: string[] = [];
          while (chosen.length < count) {
            const pick =
              available[Math.floor(Math.random() * available.length)];
            if (pick && !chosen.includes(pick)) chosen.push(pick);
          }
          previousKeys = new Set(chosen);
          const specs = new Map<string, EdgeGlowSpec>();
          let maxLife = 0;
          chosen.forEach((key, index) => {
            const spec: EdgeGlowSpec = {
              delay:
                count > 1
                  ? index * 220 + Math.round(Math.random() * 160)
                  : 0,
              duration: Math.round(1100 + Math.random() * 500),
              startAngle: Math.round(Math.random() * 360),
            };
            specs.set(key, spec);
            maxLife = Math.max(maxLife, spec.delay + spec.duration + 200);
          });
          setEdgeGlowTiles(specs);
          clearTimer = window.setTimeout(() => {
            if (!stopped) setEdgeGlowTiles(new Map());
          }, maxLife);
        }
        schedule();
      }, delay);
    };

    schedule();
    return () => {
      stopped = true;
      if (nextTimer !== null) window.clearTimeout(nextTimer);
      if (clearTimer !== null) window.clearTimeout(clearTimer);
    };
  }, []);

  /* 데이터 갱신 + 변경 타일 3D 접힘 전환 */
  const applyData = useCallback(async (next: AppData) => {
    const prev = dataRef.current;
    if (!prev) {
      dataRef.current = next;
      setData(next);
      return;
    }

    const activeMode = modeRef.current;
    const fields = activeMode === "search" ? SEARCH_DIFF_FIELDS : NEWS_DIFF_FIELDS;
    const prevAll = getModeItems(prev, activeMode);
    const nextAll = getModeItems(next, activeMode);
    const prevLimit = modeLimit(prev, activeMode) ?? prevAll.length;
    const nextLimit = modeLimit(next, activeMode) ?? nextAll.length;
    const prevItems = slotItems(prevAll, prevLimit);
    const nextItems = slotItems(nextAll, nextLimit);
    const diff = diffItems(prevItems, nextItems, fields);

    if (activeMode === "news") {
      setSelectedKeyword((prevKey) =>
        prevKey && nextItems.some((item) => item.keyword === prevKey)
          ? prevKey
          : null
      );
    } else {
      setSelectedSearchKeyword((prevKeyword) =>
        prevKeyword && nextItems.some((item) => item.keyword === prevKeyword)
          ? prevKeyword
          : null
      );
    }

    const { w, h } = sizeRef.current;
    const prevRects = layoutItemRects(prevItems, prevLimit, w, h);
    const nextRects = layoutItemRects(nextItems, nextLimit, w, h);
    const nextMap = new Map(nextItems.map((item) => [item.keyword, item]));
    const oldKeys = new Set(prevItems.map((item) => item.keyword));
    const keySet = new Set<string>([...diff.changed, ...diff.removed]);

    const added = nextItems
      .filter((item) => !oldKeys.has(item.keyword) && nextRects[item.keyword])
      .map((item) => ({ key: item.keyword, rank: item.rank, item }));
    const usedAdded = new Set<string>();
    const takeAdded = (rank?: number) => {
      let best: { key: string; rank: number; item: Item } | null = null;
      let bestD = Infinity;
      for (const candidate of added) {
        if (usedAdded.has(candidate.key)) continue;
        const d = Math.abs(
          Number(candidate.rank ?? 999) - Number(rank ?? 999)
        );
        if (d < bestD) {
          bestD = d;
          best = candidate;
        }
      }
      if (best) usedAdded.add(best.key);
      return best;
    };

    const baseCovers: FoldCover[] = [];
    const locked = new Set<string>();
    const reveal = new Set<string>();
    const glow = new Set<string>();
    const paired = new Set<string>();
    const addedByKey = new Map(added.map((candidate) => [candidate.key, candidate]));

    for (let oldIndex = 0; oldIndex < prevItems.length; oldIndex++) {
      const oldItem = prevItems[oldIndex];
      const key = oldItem.keyword;
      if (!keySet.has(key)) continue;
      const oldRect = prevRects[key];
      if (!oldRect || oldRect.w < 2 || oldRect.h < 2) continue;

      const nextItem = nextMap.get(key);
      if (nextItem && nextRects[key]) {
        const rect = nextRects[key];
        if (rect.w < 2 || rect.h < 2) continue;
        baseCovers.push({
          id: ++coverIdRef.current,
          mode: activeMode,
          rect,
          oldItem,
          newItem: nextItem,
          settling: false,
          waiting: true,
        });
        locked.add(key);
        reveal.add(key);
        glow.add(key);
      } else {
        // 고정 슬롯: 빠진 기사 자리(같은 인덱스)에 새 기사가 있으면 그 자리에서 책 넘김
        let pair: { key: string; rank: number; item: Item } | null = null;
        const sameSlot = nextItems[oldIndex];
        if (
          sameSlot &&
          !oldKeys.has(sameSlot.keyword) &&
          !usedAdded.has(sameSlot.keyword) &&
          addedByKey.has(sameSlot.keyword)
        ) {
          usedAdded.add(sameSlot.keyword);
          pair = addedByKey.get(sameSlot.keyword) ?? null;
        }
        if (!pair) pair = takeAdded(oldItem.rank);
        const pairRect = pair ? nextRects[pair.key] : null;
        if (pair && pairRect && pairRect.w >= 2 && pairRect.h >= 2) {
          baseCovers.push({
            id: ++coverIdRef.current,
            mode: activeMode,
            rect: pairRect,
            oldItem,
            newItem: pair.item,
            settling: false,
            waiting: true,
          });
          locked.add(pair.key);
          paired.add(pair.key);
          glow.add(pair.key);
        } else {
          baseCovers.push({
            id: ++coverIdRef.current,
            mode: activeMode,
            rect: oldRect,
            oldItem,
            settling: false,
            waiting: true,
          });
        }
      }
    }

    const newKeys = new Set<string>();
    for (const item of nextItems) {
      if (
        !oldKeys.has(item.keyword) &&
        !paired.has(item.keyword) &&
        diff.changed.has(item.keyword)
      ) {
        newKeys.add(item.keyword);
      }
    }

    dataRef.current = next;
    setData(next);

    if (!baseCovers.length) {
      setCovers([]);
      setLockedKeys(new Set());
      setFxNew(new Set());
      setFxReveal(new Set());
      setFxGlow(new Set());
      setFolding(false);
      return;
    }

    const runId = ++foldRunRef.current;
    setCovers(baseCovers);
    setLockedKeys(locked);
    setFxNew(newKeys);
    setFxReveal(reveal);
    setFxGlow(glow);
    setFolding(true);

    const foldDurationMs = Math.max(
      FOLD_DURATION_MIN * 1000,
      Number(next.foldDurationMs) ||
        DEFAULT_SETTINGS.foldDurationSec * 1000
    );
    // 한 번에 모두 접지 않고, 대기 중인 타일 위에 이전 화면을 덮어둔 채
    // 한 타일씩 순서대로 접힘 애니메이션을 실행한다.
    for (const cover of baseCovers) {
      if (foldRunRef.current !== runId) return;
      setCovers((prevCovers) =>
        prevCovers.map((item) =>
          item.id === cover.id
            ? { ...item, waiting: false, settling: false }
            : item
        )
      );
      await sleep(foldDurationMs);
      const activeFree = mapRef.current?.querySelector<HTMLElement>(
        ".page-turn:not(.waiting):not(.settling) .sheet-free"
      );
      if (activeFree && typeof activeFree.getAnimations === "function") {
        const anims = activeFree.getAnimations();
        await Promise.all(
          anims.map((animation) => animation.finished.catch(() => undefined))
        );
      }
      if (foldRunRef.current !== runId) return;
      setCovers((prevCovers) =>
        prevCovers.map((item) =>
          item.id === cover.id ? { ...item, settling: true } : item
        )
      );
      await sleep(170);
      if (foldRunRef.current !== runId) return;
      setCovers((prevCovers) =>
        prevCovers.filter((item) => item.id !== cover.id)
      );
      await sleep(70);
    }
    if (foldRunRef.current !== runId) return;

    setCovers([]);
    setLockedKeys(new Set());
    setFxNew(new Set());
    setFxReveal(new Set());
    setFxGlow(new Set());
    setFolding(false);
  }, []);

  /* DB 변경 자동 감지: 5초마다 /api/data 확인, 탭 활성화 시 즉시 확인 */
  const fetchLive = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const res = await fetch(`/api/data?t=${Date.now()}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const next = (await res.json()) as AppData;
      const signature = JSON.stringify(next);
      if (signature === dataSigRef.current) return;
      dataSigRef.current = signature;
      await applyData(next);
    } catch (err) {
      console.warn("load failed:", err);
    } finally {
      inFlightRef.current = false;
    }
  }, [applyData]);

  useEffect(() => {
    if (!initialData) void fetchLive();
    const id = window.setInterval(() => {
      void fetchLive();
    }, 5000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void fetchLive();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [fetchLive, initialData]);

  /* 선택 항목이 데이터에서 사라지면 해제 */
  useEffect(() => {
    if (!data) return;
    const activeList = getModeItems(data, mode);
    if (mode === "news") {
      if (selectedKeyword && !activeList.some((item) => item.keyword === selectedKeyword)) {
        setSelectedKeyword(null);
        setFocusOrigin(null);
      }
    } else if (selectedSearchKeyword != null) {
      if (!activeList.some((item) => item.keyword === selectedSearchKeyword)) {
        setSelectedSearchKeyword(null);
        setFocusOrigin(null);
      }
    }
  }, [data, mode, selectedKeyword, selectedSearchKeyword]);

  const switchMode = (next: Mode) => {
    if (next === modeRef.current) return;
    modeRef.current = next;
    foldRunRef.current += 1;
    setMode(next);
    setCovers([]);
    setLockedKeys(new Set());
    setFxNew(new Set());
    setFxReveal(new Set());
    setFxGlow(new Set());
    setFolding(false);
  };

  const allList = data ? getModeItems(data, mode) : EMPTY_ITEMS;
  const slotCount = modeLimit(data, mode) ?? allList.length;
  const list = useMemo(
    () => slotItems(allList, slotCount),
    [allList, slotCount]
  );
  const rects = useMemo(
    () => layoutItemRects(list, slotCount, size.w, size.h),
    [list, slotCount, size.w, size.h]
  );

  const searchData = data ? data.searchCombined ?? data.search : undefined;
  const updatedAt = data
    ? mode === "search"
      ? searchData?.updatedAt || data.updatedAt
      : data.updatedAt
    : "";
  const when = formatUpdateTime(String(updatedAt || ""));

  const selectedItem =
    mode === "news"
      ? selectedKeyword
        ? list.find((item) => item.keyword === selectedKeyword)
        : undefined
      : selectedSearchKeyword
        ? list.find((item) => item.keyword === selectedSearchKeyword)
        : undefined;

  const selectedIndex = selectedItem
    ? list.findIndex((item) => item.keyword === selectedItem.keyword)
    : -1;
  const prevDetailItem =
    selectedIndex > 0 ? list[selectedIndex - 1] : null;
  const nextDetailItem =
    selectedIndex >= 0 && selectedIndex < list.length - 1
      ? list[selectedIndex + 1]
      : null;

  const navigateDetail = (direction: "prev" | "next"): boolean => {
    if (!selectedItem) return false;
    const currentIndex = list.findIndex(
      (item) => item.keyword === selectedItem.keyword
    );
    if (currentIndex < 0) return false;
    const nextIndex =
      direction === "next" ? currentIndex + 1 : currentIndex - 1;
    if (nextIndex < 0 || nextIndex >= list.length) return false;
    const nextArticle = list[nextIndex];
    if (!nextArticle) return false;
    const mapBox = mapRef.current?.getBoundingClientRect();
    const rect = rects[nextArticle.keyword];
    setFocusOrigin(
      mapBox && rect
        ? {
            left: mapBox.left + rect.x,
            top: mapBox.top + rect.y,
            width: rect.w,
            height: rect.h,
          }
        : null
    );
    if (mode === "search") {
      setSelectedSearchKeyword(nextArticle.keyword);
    } else {
      setSelectedKeyword(nextArticle.keyword);
    }
    return true;
  };

  const closeFocused = () => {
    if (mode === "search") {
      setSelectedSearchKeyword(null);
    } else {
      setSelectedKeyword(null);
    }
    setFocusOrigin(null);
  };

  const activateTile = (item: Item, element: HTMLElement) => {
    const isSearch = mode === "search";
    const alreadySelected = isSearch
      ? selectedSearchKeyword === item.keyword
      : selectedKeyword === item.keyword;
    if (alreadySelected) {
      closeFocused();
      return;
    }
    const box = element.getBoundingClientRect();
    setFocusOrigin({
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
    });
    if (isSearch) {
      setSelectedSearchKeyword(item.keyword);
    } else {
      setSelectedKeyword(item.keyword);
    }
  };

  const setTouchHover = (el: HTMLElement | null) => {
    if (touchHoverRef.current === el) return;
    touchHoverRef.current?.classList.remove("touch-hover");
    el?.classList.add("touch-hover");
    touchHoverRef.current = el;
  };

  const tileAtPoint = (x: number, y: number): HTMLElement | null => {
    const el = document.elementFromPoint(x, y);
    return el ? (el.closest(".tile") as HTMLElement | null) : null;
  };

  const handleMapPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "touch" && event.pointerType !== "mouse") return;
    touchPointerRef.current = event.pointerId;
    touchStartRef.current = { x: event.clientX, y: event.clientY };
    suppressClickRef.current = false;
    if (event.pointerType === "touch") {
      setTouchHover(tileAtPoint(event.clientX, event.clientY));
    }
  };

  const handleMapPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (touchPointerRef.current !== event.pointerId) return;
    const start = touchStartRef.current;
    if (
      start &&
      Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8
    ) {
      suppressClickRef.current = true;
    }
    if (event.pointerType === "touch") {
      setTouchHover(tileAtPoint(event.clientX, event.clientY));
    }
  };

  const handleMapPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (touchPointerRef.current !== event.pointerId) return;
    const wasTouch = event.pointerType === "touch";
    touchPointerRef.current = null;
    touchStartRef.current = null;
    if (wasTouch) setTouchHover(null);
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 120);
  };

  const foldDurationMs = Math.max(
    FOLD_DURATION_MIN * 1000,
    Number(data?.foldDurationMs) ||
      DEFAULT_SETTINGS.foldDurationSec * 1000
  );
  const loading = !data;

  return (
    <div className="relative z-[1] flex h-dvh flex-col overflow-hidden bg-[#0b0f16]">
      <header className="shrink-0 bg-[#0b0f16] px-5 pb-3 pt-3 max-[860px]:px-3 max-[860px]:pb-2.5 max-[860px]:pt-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5 max-[860px]:gap-2">
            <img
              src="/logo-mark.svg"
              alt=""
              width={30}
              height={30}
              draggable={false}
              className="h-[30px] w-[30px] shrink-0 max-[860px]:h-[25px] max-[860px]:w-[25px]"
            />
            <h1 className="m-0 min-w-0 whitespace-nowrap text-[clamp(20px,2vw,25px)] font-bold leading-[1.15] tracking-[-0.55px] text-[#f5f3ef] max-[860px]:text-[17px] max-[400px]:text-[16px]">
              {SITE_NAME}
            </h1>
            <span
              aria-label={`업데이트 ${when}`}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#1c2838] bg-[#0f1520] px-2 py-[3px] text-[10.5px] font-semibold leading-none tabular-nums text-[#8b99ab] max-[860px]:gap-1 max-[860px]:px-1.5 max-[860px]:py-[2.5px] max-[860px]:text-[10px] max-[400px]:text-[9px]"
            >
              <span className="font-semibold text-[#94a3b8]">업데이트</span>
              <span className="font-extrabold text-[#cbd5e1]">{when}</span>
            </span>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={mode === "search"}
            aria-label="핫뉴스와 실검 전환"
            title={mode === "search" ? "실검 (클릭: 핫뉴스)" : "핫뉴스 (클릭: 실검)"}
            onClick={() => switchMode(mode === "search" ? "news" : "search")}
            className="relative h-[34px] w-[150px] shrink-0 cursor-pointer overflow-hidden rounded-full border border-[#263244] bg-[#0f1520] p-[3px] transition-colors duration-200 hover:border-[#3b4a63] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8] max-[860px]:h-[28px] max-[860px]:w-[124px]"
          >
            <span
              aria-hidden="true"
              className={`absolute left-[3px] top-[3px] h-[calc(100%-6px)] w-[calc(50%-3px)] rounded-full bg-gradient-to-r from-[#f5f3ef] to-[#d7e5f7] shadow-[0_2px_14px_rgba(226,232,240,0.28)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                mode === "search" ? "translate-x-full" : "translate-x-0"
              }`}
            />
            <span className="relative z-10 grid h-full grid-cols-2 items-center text-[11px] font-extrabold max-[860px]:text-[10px]">
              <span
                className={`text-center transition-colors duration-200 ${
                  mode === "news" ? "text-[#0b0f16]" : "text-[#8291a6]"
                }`}
              >
                핫뉴스
              </span>
              <span
                className={`text-center transition-colors duration-200 ${
                  mode === "search" ? "text-[#0b0f16]" : "text-[#8291a6]"
                }`}
              >
                실검
              </span>
            </span>
          </button>
        </div>
      </header>

      <main className="relative min-h-0 flex-1">
        <div
          ref={mapRef}
          className={`map relative h-full w-full overflow-hidden bg-[#0b0f16] ${
            mode === "search" ? "search-map" : ""
          }`}
          style={
            {
              "--turn-duration": `${foldDurationMs}ms`,
            } as CSSProperties
          }
          onPointerDown={handleMapPointerDown}
          onPointerMove={handleMapPointerMove}
          onPointerUp={handleMapPointerEnd}
          onPointerCancel={handleMapPointerEnd}
          onPointerLeave={handleMapPointerEnd}
          onContextMenu={(event) => event.preventDefault()}
          onDragStart={(event) => event.preventDefault()}
        >
          {loading ? (
            <TileLoadingGrid
              slotCount={modeLimit(data, mode) ?? DEFAULT_SETTINGS.newsLimit}
            />
          ) : null}

          {data && size.w > 0 && size.h > 0 && list.length === 0 ? (
            <div className="p-5 text-xs text-[#94a3b8]">
              조건에 맞는 토픽이 없습니다.
            </div>
          ) : null}

          {data && size.w > 0 && size.h > 0
            ? list.map((item) => {
                const rect = rects[item.keyword];
                if (!rect) return null;
                const tw = Math.max(1, rect.w);
                const th = Math.max(1, rect.h);
                const isSearch = mode === "search";
                const selected = isSearch
                  ? selectedSearchKeyword === item.keyword
                  : selectedKeyword === item.keyword;
                const dir = movementDir(item);
                const locked = lockedKeys.has(item.keyword);
                const shimmer = shimmerTiles.get(item.keyword);
                const edgeGlow = edgeGlowTiles.get(item.keyword);
                const style = {
                  left: rect.x,
                  top: rect.y,
                  width: tw,
                  height: th,
                  "--hsx": ((tw + 12) / tw).toFixed(4),
                  "--hsy": ((th + 12) / th).toFixed(4),
                  "--heat": heatValue(item),
                  ...(shimmer
                    ? {
                        "--shimmer-delay": `${shimmer.delay}ms`,
                        "--shimmer-duration": `${shimmer.duration}ms`,
                        "--shimmer-start-x": `${shimmer.startX.toFixed(1)}%`,
                        "--shimmer-start-y": `${shimmer.startY.toFixed(1)}%`,
                        "--shimmer-end-x": `${shimmer.endX.toFixed(1)}%`,
                        "--shimmer-end-y": `${shimmer.endY.toFixed(1)}%`,
                        "--shimmer-start-angle": `${shimmer.startAngle.toFixed(1)}deg`,
                        "--shimmer-end-angle": `${shimmer.endAngle.toFixed(1)}deg`,
                      }
                    : null),
                  ...(edgeGlow
                    ? {
                        "--edge-glow-delay": `${edgeGlow.delay}ms`,
                        "--edge-glow-duration": `${edgeGlow.duration}ms`,
                        "--edge-glow-start": `${edgeGlow.startAngle}deg`,
                      }
                    : null),
                  ...(locked ? { transition: "none" } : null),
                } as CSSProperties;
                const classes = [
                  "tile",
                  `m-${dir}`,
                  tw >= th ? "flip-x" : "flip-y",
                  selected ? "sel" : "",
                  fxNew.has(item.keyword) ? "tile-new" : "",
                  fxReveal.has(item.keyword) ? "page-reveal" : "",
                  fxGlow.has(item.keyword) ? "tile-text-glow" : "",
                  shimmer ? "tile-shimmer" : "",
                  edgeGlow ? "tile-edge-glow" : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                return (
                  <div
                    key={`${mode}:${item.keyword}`}
                    data-k={item.keyword}
                    data-r={isSearch ? item.rank : undefined}
                    role="button"
                    tabIndex={0}
                    aria-pressed={selected}
                    className={classes}
                    style={style}
                    onClick={(event) => {
                      if (suppressClickRef.current) return;
                      activateTile(item, event.currentTarget);
                    }}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        activateTile(item, event.currentTarget);
                      }
                    }}
                  >
                    <TileFace item={item} width={tw} height={th} />
                  </div>
                );
              })
            : null}

          <GlassTileReflection mapRef={mapRef} active={!folding} />

          {covers
            .filter((cover) => cover.mode === mode)
            .map((cover) => (
              <PageTurn
                key={cover.id}
                oldItem={cover.oldItem}
                newItem={cover.newItem}
                rect={cover.rect}
                settling={cover.settling}
                waiting={cover.waiting}
              />
            ))}
        </div>
      </main>

      <BreakingTicker items={data?.breaking} />

      {selectedItem ? (
        <FocusedArticle
          key={`detail:${mode}`}
          item={selectedItem}
          prevItem={prevDetailItem}
          nextItem={nextDetailItem}
          origin={focusOrigin}
          isSearch={mode === "search"}
          onClose={closeFocused}
          onNavigate={navigateDetail}
        />
      ) : null}
    </div>
  );
}
