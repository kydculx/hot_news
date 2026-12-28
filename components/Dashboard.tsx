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
import TileFace, { type TileShimmer } from "./TileFace";
import TileLoadingGrid from "./TileLoadingGrid";

// 같은 타일(키워드)이라도 제목·요약·본문·대표 이미지 중 하나라도 바뀌면
// 다른 기사로 보고 책 넘김 효과를 실행한다.
// 점수·순위·상태·등락·위치 변화만으로는 접히지 않고 부드럽게 재배치/색상만 갱신한다.
type DiffField = "title" | "summary" | "content" | "image";

const NEWS_DIFF_FIELDS: DiffField[] = ["title", "image"];
const SEARCH_DIFF_FIELDS: DiffField[] = ["title", "image"];
const EMPTY_ITEMS: Item[] = [];
const LIVE_POLL_MS = 60_000;
const FOCUS_REFRESH_MIN_GAP_MS = 15_000;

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const MODE_SWITCH_MS = 280;
const MODE_TRANSITION_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const MODE_LABEL_ACTIVE_RGB = [255, 255, 255] as const;
const MODE_LABEL_INACTIVE_RGB = [130, 145, 166] as const;

function mixChannel(from: number, to: number, progress: number): number {
  return Math.round(from + (to - from) * progress);
}

/** 상단 모드 토글의 알약과 라벨 색을 페이지 트랙과 같은 진행률(0=핫뉴스, 1=실검)로 맞춘다. */
function setToggleVisualProgress(
  thumb: HTMLSpanElement | null,
  newsLabel: HTMLSpanElement | null,
  searchLabel: HTMLSpanElement | null,
  progress: number,
  durationMs: number | null
): void {
  const t = Math.max(0, Math.min(1, progress));
  const transition =
    durationMs === null ? "none" : `${durationMs}ms ${MODE_TRANSITION_EASE}`;
  if (thumb) {
    thumb.style.transition =
      durationMs === null ? "none" : `transform ${transition}`;
    thumb.style.transform = `translate3d(${(t * 100).toFixed(2)}%, 0, 0)`;
  }
  const colorTransition = transition;
  if (newsLabel) {
    newsLabel.style.transition =
      durationMs === null ? "none" : `color ${colorTransition}`;
    newsLabel.style.color = `rgb(${mixChannel(
      MODE_LABEL_ACTIVE_RGB[0],
      MODE_LABEL_INACTIVE_RGB[0],
      t
    )}, ${mixChannel(
      MODE_LABEL_ACTIVE_RGB[1],
      MODE_LABEL_INACTIVE_RGB[1],
      t
    )}, ${mixChannel(
      MODE_LABEL_ACTIVE_RGB[2],
      MODE_LABEL_INACTIVE_RGB[2],
      t
    )})`;
  }
  if (searchLabel) {
    searchLabel.style.transition =
      durationMs === null ? "none" : `color ${colorTransition}`;
    searchLabel.style.color = `rgb(${mixChannel(
      MODE_LABEL_INACTIVE_RGB[0],
      MODE_LABEL_ACTIVE_RGB[0],
      t
    )}, ${mixChannel(
      MODE_LABEL_INACTIVE_RGB[1],
      MODE_LABEL_ACTIVE_RGB[1],
      t
    )}, ${mixChannel(
      MODE_LABEL_INACTIVE_RGB[2],
      MODE_LABEL_ACTIVE_RGB[2],
      t
    )})`;
  }
}

function formatUpdateTime(value: string): string {
  const raw = String(value || "").trim();
  if (!raw) return "--:--";
  let hours: number;
  let minutes: number;
  // 오프셋이 있는 ISO 시각(예: DB synced_at UTC)은 한국 시간으로 변환하고,
  // 오프셋이 없는 수집 시각 문자열은 이미 KST 벽시계 시각으로 본다.
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  if (hasOffset && /T\d{2}:\d{2}/.test(raw)) {
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return "--:--";
    const kst = new Date(ms + 9 * 60 * 60 * 1000);
    hours = kst.getUTCHours();
    minutes = kst.getUTCMinutes();
  } else {
    const match =
      /T(\d{2}):(\d{2})/.exec(raw) || /^(\d{2}):(\d{2})$/.exec(raw);
    if (!match) return "--:--";
    hours = Number(match[1]);
    minutes = Number(match[2]);
  }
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
  const period = hours >= 12 ? "오후" : "오전";
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${period} ${hour12}:${String(minutes).padStart(2, "0")}`;
}

function formatRelativeUpdate(value: string, now: number): string {
  const raw = String(value || "");
  if (!raw) return "";
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return "";
  const diffSec = Math.max(0, Math.floor((now - parsed) / 1000));
  if (diffSec < 60) return "방금";
  const minutes = Math.floor(diffSec / 60);
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  const days = Math.floor(hours / 24);
  return `${days}일 전`;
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
  const [selectedDetail, setSelectedDetail] = useState<Item | null>(null);
  const [detailErrorId, setDetailErrorId] = useState<string | null>(null);
  const detailCacheRef = useRef(new Map<string, Item>());
  const [focusOrigin, setFocusOrigin] = useState<FocusOrigin | null>(null);
  const [fetchError, setFetchError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshDone, setRefreshDone] = useState(false);
  const [nowTick, setNowTick] = useState(0);
  const pushedRef = useRef(false);

  const mapRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const toggleThumbRef = useRef<HTMLSpanElement | null>(null);
  const toggleNewsLabelRef = useRef<HTMLSpanElement | null>(null);
  const toggleSearchLabelRef = useRef<HTMLSpanElement | null>(null);
  const toggleProgressRef = useRef(0);
  const toggleReadyRef = useRef(false);
  const trackReadyRef = useRef(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const sizeRef = useRef({ w: 0, h: 0 });

  const [covers, setCovers] = useState<FoldCover[]>([]);
  const [shimmerTiles, setShimmerTiles] = useState<Map<string, TileShimmer>>(
    () => new Map()
  );
  const [lockedKeys, setLockedKeys] = useState<Set<string>>(() => new Set());
  const [fxNew, setFxNew] = useState<Set<string>>(() => new Set());
  const [fxReveal, setFxReveal] = useState<Set<string>>(() => new Set());
  const [fxGlow, setFxGlow] = useState<Set<string>>(() => new Set());
  const [folding, setFolding] = useState(false);
  const inFlightRef = useRef(false);
  const manualQueuedRef = useRef(false);
  const fetchLiveRef = useRef<(manual?: boolean) => void>(() => {});
  const refreshDoneTimerRef = useRef<number | null>(null);
  const liveFetchedAtRef = useRef(0);
  const dataSigRef = useRef(initialData ? JSON.stringify(initialData) : "");
  const foldRunRef = useRef(0);
  const coverIdRef = useRef(0);
  const touchHoverRef = useRef<HTMLElement | null>(null);
  const touchPointerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const touchTileKeyRef = useRef<string | null>(null);
  const lastTouchPosRef = useRef<{ x: number; y: number } | null>(null);
  const activeTouchIdRef = useRef<number | null>(null);
  const swipeAxisRef = useRef<"horizontal" | "vertical" | null>(null);
  const swipeAnimatingRef = useRef(false);
  const swipeWidthRef = useRef(0);
  const lastTouchActivateRef = useRef(0);
  const activateTileRef = useRef<(item: Item, element: HTMLElement) => void>(() => {});
  const listRef = useRef<Item[]>([]);
  const suppressClickRef = useRef(false);
  const detailOpen =
    mode === "search"
      ? selectedSearchKeyword !== null
      : selectedKeyword !== null;
  const detailOpenRef = useRef(detailOpen);
  detailOpenRef.current = detailOpen;
  const pendingDataRef = useRef<{
    data: AppData;
    signature: string;
  } | null>(null);

  /* 측정: 맵 영역 크기 (타일 배치 계산용) */
  useBrowserLayoutEffect(() => {
    const el = stageRef.current;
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

  /* 상세 화면이 열려 있을 때만 본문 스크롤을 허용하고, 홈에서는 터치 팬 제스처를 잠근다 */
  useEffect(() => {
    document.body.classList.toggle("detail-open", detailOpen);
    return () => {
      document.body.classList.remove("detail-open");
    };
  }, [detailOpen]);

  /* 접힘 중에는 hover 확대를 막는다 */
  useEffect(() => {
    document.body.classList.toggle("folding", folding);
    return () => {
      document.body.classList.remove("folding");
    };
  }, [folding]);

  /* 상세 화면이 열려 있는 동안 뒤쪽 홈 타일의 갱신·애니메이션을 멈춘다 */
  useEffect(() => {
    if (!detailOpen) return;
    foldRunRef.current += 1;
    setShimmerTiles(new Map());
    setCovers([]);
    setLockedKeys(new Set());
    setFxNew(new Set());
    setFxReveal(new Set());
    setFxGlow(new Set());
    setFolding(false);
  }, [detailOpen]);

  useEffect(() => {
    return () => {
      foldRunRef.current += 1;
      document.body.classList.remove("folding");
      document.body.classList.remove("mode-search");
    };
  }, []);

  /* 모바일에서 타일을 문지르다가 브라우저 뒤로가기·새로고침으로 이탈하지 않게 막는다.
     타일 영역에서 시작한 터치는 touchstart 단계부터 기본 동작을 취소해
     브라우저가 스크롤/당겨서 새로고침 제스처를 시작조차 못 하게 하고,
     탭 동작은 포인터 이벤트(pointerup)로 직접 처리한다. */
  useEffect(() => {
    let touchInsideMap = false;
    const isInsideMap = (target: EventTarget | null): boolean =>
      target instanceof Element && Boolean(target.closest(".map"));
    const onTouchStart = (event: TouchEvent) => {
      touchInsideMap = isInsideMap(event.target);
      if (touchInsideMap && event.cancelable) {
        event.preventDefault();
      }
    };
    const onTouchMove = (event: TouchEvent) => {
      if (touchInsideMap && event.cancelable) {
        event.preventDefault();
      }
    };
    const onTouchEnd = () => {
      touchInsideMap = false;
    };
    const onGestureStart = (event: Event) => {
      if (isInsideMap(event.target)) event.preventDefault();
    };
    document.addEventListener("touchstart", onTouchStart, {
      passive: false,
      capture: true,
    });
    document.addEventListener("touchmove", onTouchMove, {
      passive: false,
      capture: true,
    });
    document.addEventListener("touchend", onTouchEnd, {
      passive: true,
      capture: true,
    });
    document.addEventListener("touchcancel", onTouchEnd, {
      passive: true,
      capture: true,
    });
    document.addEventListener("gesturestart", onGestureStart, {
      passive: false,
      capture: true,
    });
    return () => {
      document.removeEventListener("touchstart", onTouchStart, true);
      document.removeEventListener("touchmove", onTouchMove, true);
      document.removeEventListener("touchend", onTouchEnd, true);
      document.removeEventListener("touchcancel", onTouchEnd, true);
      document.removeEventListener("gesturestart", onGestureStart, true);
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
        if (detailOpenRef.current) {
          schedule();
          return;
        }
        if (clearTimer !== null) {
          window.clearTimeout(clearTimer);
          clearTimer = null;
        }
        const allKeys = Array.from(
          document.querySelectorAll<HTMLElement>(
            '.mode-page:not([aria-hidden="true"]) .tile'
          )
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
          const specs = new Map<string, TileShimmer>();
          let maxLife = 0;
          chosen.forEach((key, index) => {
            const direction = Math.random() * Math.PI * 2;
            const dx = Math.cos(direction);
            const dy = Math.sin(direction);
            const reach = 64 + Math.random() * 8;
            const gradientBase =
              (direction * 180) / Math.PI + 90 + (Math.random() - 0.5) * 14;
            const spec: TileShimmer = {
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

    const reduceMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (!baseCovers.length || reduceMotion) {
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
    // 한 번에 모두 접지 않고, 소그룹으로 묶어 순차 갱신한다.
    const BATCH_SIZE = 3;
    for (let i = 0; i < baseCovers.length; i += BATCH_SIZE) {
      if (foldRunRef.current !== runId) return;
      const batch = baseCovers.slice(i, i + BATCH_SIZE);
      const batchIds = new Set(batch.map((cover) => cover.id));
      setCovers((prevCovers) =>
        prevCovers.map((item) =>
          batchIds.has(item.id)
            ? { ...item, waiting: false, settling: false }
            : item
        )
      );
      await sleep(foldDurationMs);
      const activeFree = mapRef.current?.querySelectorAll<HTMLElement>(
        ".page-turn:not(.waiting):not(.settling) .sheet-free"
      );
      if (activeFree && activeFree.length) {
        await Promise.all(
          Array.from(activeFree).flatMap((el) =>
            typeof el.getAnimations === "function"
              ? el.getAnimations().map((animation) =>
                  animation.finished.catch(() => undefined)
                )
              : []
          )
        );
      }
      if (foldRunRef.current !== runId) return;
      setCovers((prevCovers) =>
        prevCovers.map((item) =>
          batchIds.has(item.id) ? { ...item, settling: true } : item
        )
      );
      await sleep(170);
      if (foldRunRef.current !== runId) return;
      setCovers((prevCovers) =>
        prevCovers.filter((item) => !batchIds.has(item.id))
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

  /* 상세 화면이 닫히면 그동안 보류한 최신 목록을 페이지 턴 없이 조용히 반영한다. */
  const applyDataQuiet = useCallback((next: AppData) => {
    foldRunRef.current += 1;
    dataRef.current = next;
    setData(next);
    setCovers([]);
    setLockedKeys(new Set());
    setFxNew(new Set());
    setFxReveal(new Set());
    setFxGlow(new Set());
    setFolding(false);
  }, []);

  /* DB 변경 자동 감지: 60초마다 /api/data 확인, 탭 활성화 시 짧은 간격으로 제한해 즉시 확인
     수동 새로고침은 CDN·브라우저·Next 데이터 캐시를 모두 건너뛰고 Supabase에서 새로 읽는다. */
  const fetchLive = useCallback(async (manual = false) => {
    if (inFlightRef.current) {
      if (manual) {
        manualQueuedRef.current = true;
        setRefreshing(true);
      }
      return;
    }
    inFlightRef.current = true;
    liveFetchedAtRef.current = Date.now();
    if (manual) {
      setRefreshing(true);
      setRefreshDone(false);
      if (refreshDoneTimerRef.current !== null) {
        window.clearTimeout(refreshDoneTimerRef.current);
        refreshDoneTimerRef.current = null;
      }
    }
    try {
      const res = manual
        ? await fetch(`/api/data?fresh=1&t=${Date.now()}`, { cache: "no-store" })
        : await fetch("/api/data");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const next = (await res.json()) as AppData;
      setFetchError(false);
      if (manual) {
        setRefreshDone(true);
        setRefreshing(false);
        refreshDoneTimerRef.current = window.setTimeout(() => {
          refreshDoneTimerRef.current = null;
          setRefreshDone(false);
        }, 1600);
      }
      const signature = JSON.stringify(next);
      if (signature === dataSigRef.current) return;
      if (detailOpenRef.current) {
        pendingDataRef.current = { data: next, signature };
        return;
      }
      pendingDataRef.current = null;
      dataSigRef.current = signature;
      await applyData(next);
    } catch (err) {
      console.warn("load failed:", err);
      setFetchError(true);
    } finally {
      inFlightRef.current = false;
      if (manualQueuedRef.current) {
        manualQueuedRef.current = false;
        fetchLiveRef.current(true);
      } else if (manual) {
        setRefreshing(false);
      }
    }
  }, [applyData]);
  fetchLiveRef.current = (manual = false) => {
    void fetchLive(manual);
  };

  useEffect(() => {
    return () => {
      if (refreshDoneTimerRef.current !== null) {
        window.clearTimeout(refreshDoneTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (detailOpen) return;
    const pending = pendingDataRef.current;
    if (!pending) return;
    pendingDataRef.current = null;
    dataSigRef.current = pending.signature;
    applyDataQuiet(pending.data);
  }, [detailOpen, applyDataQuiet]);

  useEffect(() => {
    if (initialData) {
      liveFetchedAtRef.current = Date.now();
    } else {
      void fetchLive();
    }
    const id = window.setInterval(() => {
      if (document.hidden) return;
      void fetchLive();
    }, LIVE_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - liveFetchedAtRef.current < FOCUS_REFRESH_MIN_GAP_MS) {
        return;
      }
      void fetchLive();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [fetchLive, initialData]);

  /* 상대 갱신 시각 표시용 tick (서버·첫 하이드레이션 렌더는 절대 시각으로 맞춰 불일치 방지) */
  useEffect(() => {
    setNowTick(Date.now());
    const id = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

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

  const buildUrl = useCallback((nextMode: Mode, keyword: string | null) => {
    const url = new URL(window.location.href);
    if (nextMode === "search") url.searchParams.set("mode", "search");
    else url.searchParams.delete("mode");
    if (keyword) url.searchParams.set("article", keyword);
    else url.searchParams.delete("article");
    return url.pathname + url.search + url.hash;
  }, []);

  const applyUrlToState = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    let nextMode: Mode = params.get("mode") === "search" ? "search" : "news";
    let article = params.get("article");
    const pathMatch = /^\/news\/([a-f0-9]{16})\/?$/.exec(
      window.location.pathname
    );
    if (pathMatch) {
      const id = pathMatch[1];
      const current = dataRef.current;
      let found = false;
      if (current) {
        for (const checkMode of ["news", "search"] as Mode[]) {
          const items = getModeItems(current, checkMode);
          const match = items.find((entry) => entry.articleId === id);
          if (match) {
            nextMode = checkMode;
            article = match.keyword;
            found = true;
            break;
          }
        }
      }
      if (!found) article = null;
    }
    modeRef.current = nextMode;
    setMode(nextMode);
    if (nextMode === "search") {
      setSelectedSearchKeyword(article);
      setSelectedKeyword(null);
    } else {
      setSelectedKeyword(article);
      setSelectedSearchKeyword(null);
    }
    setFocusOrigin(null);
  }, []);

  useEffect(() => {
    applyUrlToState();
    const onPop = () => {
      pushedRef.current = false;
      applyUrlToState();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [applyUrlToState]);

  /* 딥링크로 진입한 article은 데이터가 준비된 뒤 선택 상태를 복원한다 */
  useEffect(() => {
    if (!data) return;
    const params = new URLSearchParams(window.location.search);
    const article = params.get("article");
    if (!article) return;
    const urlMode: Mode = params.get("mode") === "search" ? "search" : "news";
    if (urlMode !== modeRef.current) return;
    const list = getModeItems(data, urlMode);
    if (!list.some((item) => item.keyword === article)) return;
    if (urlMode === "search") {
      setSelectedSearchKeyword((prev) => prev ?? article);
    } else {
      setSelectedKeyword((prev) => prev ?? article);
    }
  }, [data]);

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
    setSelectedKeyword(null);
    setSelectedSearchKeyword(null);
    setFocusOrigin(null);
    pushedRef.current = false;
    window.history.replaceState(null, "", buildUrl(next, null));
  };

  const modeIndex = mode === "search" ? 1 : 0;
  /* 상단 토글 알약·라벨은 페이지 트랙과 같은 진행률로 직접 움직인다. */
  useBrowserLayoutEffect(() => {
    const target = modeIndex;
    if (!toggleReadyRef.current) {
      toggleReadyRef.current = true;
      toggleProgressRef.current = target;
      setToggleVisualProgress(
        toggleThumbRef.current,
        toggleNewsLabelRef.current,
        toggleSearchLabelRef.current,
        target,
        null
      );
      return;
    }
    if (Math.abs(toggleProgressRef.current - target) < 0.001) return;
    toggleProgressRef.current = target;
    setToggleVisualProgress(
      toggleThumbRef.current,
      toggleNewsLabelRef.current,
      toggleSearchLabelRef.current,
      target,
      MODE_SWITCH_MS
    );
  }, [modeIndex]);
  useBrowserLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    if (swipeAnimatingRef.current) return;
    if (!trackReadyRef.current) {
      trackReadyRef.current = true;
      track.style.transition = "none";
      track.style.transform = `translate3d(${-modeIndex * 100}%, 0, 0)`;
      return;
    }
    track.style.transition = `transform ${MODE_SWITCH_MS}ms ${MODE_TRANSITION_EASE}`;
    track.style.transform = `translate3d(${-modeIndex * 100}%, 0, 0)`;
    const timer = window.setTimeout(() => {
      if (trackRef.current) trackRef.current.style.transition = "none";
    }, MODE_SWITCH_MS + 20);
    return () => window.clearTimeout(timer);
  }, [modeIndex]);

  const transitionToMode = (next: Mode) => {
    if (next === modeRef.current || swipeAnimatingRef.current) return;
    const track = trackRef.current;
    const stage = stageRef.current;
    if (!track || !stage) {
      switchMode(next);
      return;
    }
    const width = stage.clientWidth || window.innerWidth;
    const nextIndex = next === "search" ? 1 : 0;
    swipeAnimatingRef.current = true;
    toggleProgressRef.current = nextIndex;
    setToggleVisualProgress(
      toggleThumbRef.current,
      toggleNewsLabelRef.current,
      toggleSearchLabelRef.current,
      nextIndex,
      MODE_SWITCH_MS
    );
    track.style.transition = `transform ${MODE_SWITCH_MS}ms ${MODE_TRANSITION_EASE}`;
    track.style.transform = `translate3d(${-nextIndex * width}px, 0, 0)`;
    window.setTimeout(() => {
      if (trackRef.current) {
        trackRef.current.style.transition = "none";
        trackRef.current.style.transform = `translate3d(${-nextIndex * 100}%, 0, 0)`;
      }
      switchMode(next);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          swipeAnimatingRef.current = false;
        });
      });
    }, MODE_SWITCH_MS);
  };

  const newsAllList = data ? getModeItems(data, "news") : EMPTY_ITEMS;
  const searchAllList = data ? getModeItems(data, "search") : EMPTY_ITEMS;
  const newsSlotCount = modeLimit(data, "news") ?? newsAllList.length;
  const searchSlotCount = modeLimit(data, "search") ?? searchAllList.length;
  const newsList = useMemo(
    () => slotItems(newsAllList, newsSlotCount),
    [newsAllList, newsSlotCount]
  );
  const searchList = useMemo(
    () => slotItems(searchAllList, searchSlotCount),
    [searchAllList, searchSlotCount]
  );
  const newsRects = useMemo(
    () => layoutItemRects(newsList, newsSlotCount, size.w, size.h),
    [newsList, newsSlotCount, size.w, size.h]
  );
  const searchRects = useMemo(
    () => layoutItemRects(searchList, searchSlotCount, size.w, size.h),
    [searchList, searchSlotCount, size.w, size.h]
  );
  const allList = mode === "search" ? searchAllList : newsAllList;
  const slotCount = mode === "search" ? searchSlotCount : newsSlotCount;
  const list = mode === "search" ? searchList : newsList;
  listRef.current = list;
  const rects = mode === "search" ? searchRects : newsRects;

  const searchData = data ? data.searchCombined ?? data.search : undefined;
  const dataUpdatedAt = data
    ? mode === "search"
      ? searchData?.updatedAt || data.updatedAt
      : data.updatedAt
    : "";
  // pill 시각은 서버가 공유하는 업데이트 시각(DB synced_at) 기준이라 모든 사용자에게 같다.
  // 로컬 폴백처럼 서버 시각이 없을 때만 데이터의 updatedAt을 사용한다.
  const serverUpdatedAt = data?.serverUpdatedAt || dataUpdatedAt;
  const when = formatUpdateTime(String(serverUpdatedAt || ""));
  const dataWhen = formatUpdateTime(String(dataUpdatedAt || ""));
  const relativeWhen =
    nowTick > 0 ? formatRelativeUpdate(String(serverUpdatedAt || ""), nowTick) : "";

  const selectedItem =
    mode === "news"
      ? selectedKeyword
        ? list.find((item) => item.keyword === selectedKeyword)
        : undefined
      : selectedSearchKeyword
        ? list.find((item) => item.keyword === selectedSearchKeyword)
        : undefined;

  useEffect(() => {
    const id = selectedItem?.articleId;
    setDetailErrorId(null);
    if (!id) {
      setSelectedDetail(null);
      return;
    }
    const cachedDetail = detailCacheRef.current.get(id);
    if (cachedDetail) {
      setSelectedDetail({ ...cachedDetail, articleId: id });
      return;
    }
    let cancelled = false;

    const loadDetail = async () => {
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (cancelled) return;
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 12_000);
        try {
          // 재시도까지 같은 주소로 요청해 성공 응답이 CDN 캐시에 저장되게 한다.
          const res = await fetch(`/api/articles/${id}`, {
            signal: controller.signal,
          });
          window.clearTimeout(timeoutId);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const payload = (await res.json()) as {
            article?: { data?: Item };
          };
          if (cancelled) return;
          const detail = payload?.article?.data;
          if (!detail) throw new Error("상세 본문이 비어 있습니다.");
          const detailWithId = { ...detail, articleId: id };
          detailCacheRef.current.set(id, detailWithId);
          setSelectedDetail(detailWithId);
          setDetailErrorId(null);
          return;
        } catch (error) {
          window.clearTimeout(timeoutId);
          lastError = error;
          if (cancelled) return;
          if (attempt < 2) {
            await new Promise<void>((resolve) => {
              window.setTimeout(resolve, 220 * (attempt + 1));
            });
          }
        }
      }
      if (!cancelled) {
        console.warn("article detail load failed:", id, lastError);
        setDetailErrorId(id);
      }
    };

    void loadDetail();
    return () => {
      cancelled = true;
    };
  }, [selectedItem?.articleId]);

  const detailLoaded =
    Boolean(selectedDetail) &&
    selectedDetail?.articleId === selectedItem?.articleId;
  const detailError =
    Boolean(selectedItem?.articleId) &&
    detailErrorId === selectedItem?.articleId;
  const selectedFullItem = selectedItem
    ? detailLoaded && selectedDetail
      ? {
          ...selectedDetail,
          ...selectedItem,
          aiTitle: selectedItem.aiTitle || selectedDetail.aiTitle,
          aiSummary: selectedDetail.aiSummary,
          content: selectedDetail.content,
          summary: selectedDetail.summary,
          related: selectedDetail.related,
          videos: selectedDetail.videos,
          sources: selectedDetail.sources ?? selectedItem.sources,
          categoryLabel:
            selectedDetail.categoryLabel ?? selectedItem.categoryLabel,
          category: selectedDetail.category ?? selectedItem.category,
        }
      : selectedItem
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
    window.history.replaceState(
      null,
      "",
      nextArticle.articleId
        ? `/news/${nextArticle.articleId}`
        : buildUrl(mode, nextArticle.keyword)
    );
    return true;
  };

  const closeFocused = () => {
    const currentMode = modeRef.current;
    if (mode === "search") {
      setSelectedSearchKeyword(null);
    } else {
      setSelectedKeyword(null);
    }
    setFocusOrigin(null);
    if (pushedRef.current) {
      pushedRef.current = false;
      window.history.back();
    } else {
      window.history.replaceState(null, "", buildUrl(currentMode, null));
    }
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
    element.focus({ preventScroll: true });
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
    window.history.pushState(
      null,
      "",
      item.articleId ? `/news/${item.articleId}` : buildUrl(mode, item.keyword)
    );
    pushedRef.current = true;
  };
  activateTileRef.current = activateTile;

  const tileAtPoint = (x: number, y: number): HTMLElement | null => {
    const el = document.elementFromPoint(x, y);
    return el ? (el.closest(".tile") as HTMLElement | null) : null;
  };

  const setTouchHover = (el: HTMLElement | null) => {
    if (touchHoverRef.current === el) return;
    touchHoverRef.current?.classList.remove("touch-hover");
    el?.classList.add("touch-hover");
    touchHoverRef.current = el;
  };

  const handleMapPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse") return;
    touchPointerRef.current = event.pointerId;
    touchStartRef.current = { x: event.clientX, y: event.clientY };
    lastTouchActivateRef.current = 0;
    suppressClickRef.current = false;
  };

  const handleMapPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse") return;
    if (touchPointerRef.current !== event.pointerId) return;
    const start = touchStartRef.current;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
      suppressClickRef.current = true;
    }
  };

  const handleMapPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse") return;
    if (touchPointerRef.current !== event.pointerId) return;
    touchPointerRef.current = null;
    touchStartRef.current = null;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 120);
  };

  /* 모바일 스와이프: 두 페이지 트랙을 네이티브 터치 이벤트로 직접 이동 */
  useEffect(() => {
    const stage = stageRef.current;
    const track = trackRef.current;
    if (!stage || !track) return;

    const findTouch = (list: TouchList, id: number): Touch | null => {
      for (let i = 0; i < list.length; i += 1) {
        if (list[i].identifier === id) return list[i];
      }
      return null;
    };

    const onTouchStart = (event: TouchEvent) => {
      if (swipeAnimatingRef.current) return;
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      activeTouchIdRef.current = touch.identifier;
      touchStartRef.current = { x: touch.clientX, y: touch.clientY };
      lastTouchPosRef.current = { x: touch.clientX, y: touch.clientY };
      swipeWidthRef.current = stage.clientWidth || window.innerWidth;
      swipeAxisRef.current = null;
      suppressClickRef.current = false;
      touchTileKeyRef.current =
        tileAtPoint(touch.clientX, touch.clientY)?.dataset.k ?? null;
      setTouchHover(tileAtPoint(touch.clientX, touch.clientY));
    };

    const onTouchMove = (event: TouchEvent) => {
      const id = activeTouchIdRef.current;
      if (id === null) return;
      const touch = findTouch(event.touches, id);
      if (!touch) return;
      const start = touchStartRef.current;
      if (!start) return;
      lastTouchPosRef.current = { x: touch.clientX, y: touch.clientY };
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (Math.hypot(dx, dy) <= 8) return;
      suppressClickRef.current = true;
      if (!swipeAxisRef.current) {
        swipeAxisRef.current =
          Math.abs(dx) > Math.abs(dy) * 1.05 ? "horizontal" : "vertical";
        setTouchHover(null);
      }
      if (swipeAxisRef.current !== "horizontal") return;
      if (event.cancelable && event.touches.length === 1) event.preventDefault();
      const width = swipeWidthRef.current || stage.clientWidth || window.innerWidth;
      const currentIndex = modeRef.current === "search" ? 1 : 0;
      const baseX = -currentIndex * width;
      const atEdge =
        (currentIndex === 0 && dx > 0) || (currentIndex === 1 && dx < 0);
      const dragDx = atEdge ? dx * 0.22 : dx;
      const clamped = Math.max(
        -width * 0.92,
        Math.min(width * 0.92, dragDx)
      );
      track.style.transition = "none";
      track.style.transform = `translate3d(${(baseX + clamped).toFixed(1)}px, 0, 0)`;
      const progress = Math.max(
        0,
        Math.min(1, currentIndex - clamped / width)
      );
      toggleProgressRef.current = progress;
      setToggleVisualProgress(
        toggleThumbRef.current,
        toggleNewsLabelRef.current,
        toggleSearchLabelRef.current,
        progress,
        null
      );
    };

    const finishTouch = (event: TouchEvent, cancelled: boolean) => {
      const id = activeTouchIdRef.current ?? -1;
      const changed = id >= 0 ? findTouch(event.changedTouches, id) : null;
      const last = lastTouchPosRef.current;
      const endX = changed ? changed.clientX : last?.x ?? 0;
      const endY = changed ? changed.clientY : last?.y ?? 0;
      const start = touchStartRef.current;
      const tileKey = touchTileKeyRef.current;
      const dx = start ? endX - start.x : 0;
      const dy = start ? endY - start.y : 0;
      const moved = Math.hypot(dx, dy) > 8;
      const wasHorizontal = swipeAxisRef.current === "horizontal";
      const width = swipeWidthRef.current || stage.clientWidth || window.innerWidth;
      const currentIndex = modeRef.current === "search" ? 1 : 0;
      const canSwitch =
        (dx < 0 && currentIndex === 0) || (dx > 0 && currentIndex === 1);
      const shouldSwitch =
        !cancelled &&
        wasHorizontal &&
        canSwitch &&
        Math.abs(dx) >= Math.max(56, width * 0.18);
      activeTouchIdRef.current = null;
      touchStartRef.current = null;
      lastTouchPosRef.current = null;
      touchTileKeyRef.current = null;
      swipeAxisRef.current = null;
      setTouchHover(null);

      if (shouldSwitch) {
        const nextIndex = currentIndex === 0 ? 1 : 0;
        const nextMode: Mode = nextIndex === 1 ? "search" : "news";
        swipeAnimatingRef.current = true;
        toggleProgressRef.current = nextIndex;
        setToggleVisualProgress(
          toggleThumbRef.current,
          toggleNewsLabelRef.current,
          toggleSearchLabelRef.current,
          nextIndex,
          MODE_SWITCH_MS
        );
        track.style.transition = `transform ${MODE_SWITCH_MS}ms ${MODE_TRANSITION_EASE}`;
        track.style.transform = `translate3d(${-nextIndex * width}px, 0, 0)`;
        window.setTimeout(() => {
          if (trackRef.current) {
            trackRef.current.style.transition = "none";
            trackRef.current.style.transform = `translate3d(${-nextIndex * 100}%, 0, 0)`;
          }
          switchMode(nextMode);
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              swipeAnimatingRef.current = false;
            });
          });
        }, MODE_SWITCH_MS);
      } else if (wasHorizontal || cancelled) {
        toggleProgressRef.current = currentIndex;
        setToggleVisualProgress(
          toggleThumbRef.current,
          toggleNewsLabelRef.current,
          toggleSearchLabelRef.current,
          currentIndex,
          200
        );
        track.style.transition =
          "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)";
        track.style.transform = `translate3d(${-currentIndex * width}px, 0, 0)`;
        window.setTimeout(() => {
          if (trackRef.current) {
            trackRef.current.style.transition = "none";
            trackRef.current.style.transform = `translate3d(${-currentIndex * 100}%, 0, 0)`;
          }
        }, 220);
      }

      if (!cancelled && !shouldSwitch && !moved && tileKey) {
        const tile = tileAtPoint(endX, endY);
        if (tile && tile.dataset.k === tileKey) {
          const tapped = listRef.current.find((entry) => entry.keyword === tileKey);
          if (tapped) {
            lastTouchActivateRef.current = Date.now();
            activateTileRef.current(tapped, tile);
          }
        }
      }
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 120);
    };

    const onTouchEnd = (event: TouchEvent) => finishTouch(event, false);
    const onTouchCancel = (event: TouchEvent) => finishTouch(event, true);

    stage.addEventListener("touchstart", onTouchStart, { passive: true });
    stage.addEventListener("touchmove", onTouchMove, { passive: false });
    stage.addEventListener("touchend", onTouchEnd, { passive: false });
    stage.addEventListener("touchcancel", onTouchCancel, { passive: false });
    return () => {
      stage.removeEventListener("touchstart", onTouchStart);
      stage.removeEventListener("touchmove", onTouchMove);
      stage.removeEventListener("touchend", onTouchEnd);
      stage.removeEventListener("touchcancel", onTouchCancel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const foldDurationMs = Math.max(
    FOLD_DURATION_MIN * 1000,
    Number(data?.foldDurationMs) ||
      DEFAULT_SETTINGS.foldDurationSec * 1000
  );
  const loading = !data;

  const renderModeMap = (pageMode: Mode) => {
    const isSearch = pageMode === "search";
    const isActive = pageMode === mode;
    const pageList = isSearch ? searchList : newsList;
    const pageRects = isSearch ? searchRects : newsRects;
    return (
      <div
        ref={isActive ? mapRef : undefined}
        className={`map relative h-full w-full overflow-hidden bg-[#0b0f16] ${
          isSearch ? "search-map" : ""
        }`}
        style={
          isActive
            ? ({ "--turn-duration": `${foldDurationMs}ms` } as CSSProperties)
            : undefined
        }
        aria-hidden={isActive ? undefined : "true"}
      >
        {isActive && loading ? (
          <TileLoadingGrid
            slotCount={
              modeLimit(data, pageMode) ??
              (isSearch ? DEFAULT_SETTINGS.searchLimit : DEFAULT_SETTINGS.newsLimit)
            }
          />
        ) : null}

        {isActive && data && size.w > 0 && size.h > 0 && pageList.length === 0 ? (
          <div className="p-5 text-xs text-[#94a3b8]">
            조건에 맞는 토픽이 없습니다.
          </div>
        ) : null}

        {data
          ? pageList.map((item) => {
              const rect = pageRects[item.keyword];
              if (!rect) return null;
              const tw = Math.max(1, rect.w);
              const th = Math.max(1, rect.h);
              const selected =
                isActive &&
                (isSearch
                  ? selectedSearchKeyword === item.keyword
                  : selectedKeyword === item.keyword);
              const dir = movementDir(item);
              const locked = isActive && lockedKeys.has(item.keyword);
              const shimmer = isActive
                ? shimmerTiles.get(item.keyword)
                : undefined;
              const style = {
                left: rect.x,
                top: rect.y,
                width: tw,
                height: th,
                "--hsx": ((tw + 12) / tw).toFixed(4),
                "--hsy": ((th + 12) / th).toFixed(4),
                "--heat": heatValue(item),
                ...(locked ? { transition: "none" } : null),
              } as CSSProperties;
              const classes = [
                "tile",
                `m-${dir}`,
                tw >= th ? "flip-x" : "flip-y",
                selected ? "sel" : "",
                isActive && fxNew.has(item.keyword) ? "tile-new" : "",
                isActive && fxReveal.has(item.keyword) ? "page-reveal" : "",
                isActive && fxGlow.has(item.keyword) ? "tile-text-glow" : "",
                shimmer ? "tile-shimmer" : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <a
                  key={`${pageMode}:${item.keyword}`}
                  href={item.articleId ? `/news/${item.articleId}` : undefined}
                  draggable={false}
                  data-k={item.keyword}
                  data-r={isSearch ? item.rank : undefined}
                  tabIndex={isActive ? 0 : -1}
                  aria-hidden={isActive ? undefined : "true"}
                  aria-label={`${item.keyword} 기사 보기`}
                  className={classes}
                  style={style}
                  onClick={
                    isActive
                      ? (event) => {
                          if (
                            event.metaKey ||
                            event.ctrlKey ||
                            event.shiftKey ||
                            event.altKey ||
                            event.button !== 0
                          ) {
                            return;
                          }
                          event.preventDefault();
                          if (suppressClickRef.current) return;
                          if (Date.now() - lastTouchActivateRef.current < 600) {
                            return;
                          }
                          activateTile(item, event.currentTarget);
                        }
                      : undefined
                  }
                  onKeyDown={
                    isActive
                      ? (event) => {
                          if (event.target !== event.currentTarget) return;
                          if (event.key === " ") {
                            event.preventDefault();
                            activateTile(item, event.currentTarget);
                          }
                        }
                      : undefined
                  }
                >
                  <TileFace
                    item={item}
                    width={tw}
                    height={th}
                    shimmer={shimmer}
                    variant={isSearch ? "search" : "news"}
                  />
                </a>
              );
            })
          : null}

        {isActive ? (
          <GlassTileReflection
            key={pageMode}
            mapRef={mapRef}
            active={!folding && !detailOpen}
          />
        ) : null}

        {isActive
          ? covers
              .filter((cover) => cover.mode === pageMode)
              .map((cover) => (
                <PageTurn
                  key={cover.id}
                  oldItem={cover.oldItem}
                  newItem={cover.newItem}
                  rect={cover.rect}
                  settling={cover.settling}
                  waiting={cover.waiting}
                  variant={cover.mode === "search" ? "search" : "news"}
                />
              ))
          : null}
      </div>
    );
  };
  return (
    <div className="relative z-[1] flex h-dvh flex-col overflow-hidden bg-[#0b0f16]">
      <header
        className="app-header shrink-0 bg-[#0b0f16] px-5 pb-3 pt-3 max-[860px]:px-3 max-[860px]:pb-2.5 max-[860px]:pt-2.5"
        inert={detailOpen || undefined}
      >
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
            <button
              type="button"
              onClick={() => void fetchLive(true)}
              disabled={refreshing}
              aria-busy={refreshing}
              aria-label={
                refreshing
                  ? "업데이트 확인 중"
                  : refreshDone
                    ? `데이터 확인 완료. 서버 업데이트 ${when}${relativeWhen ? ` (${relativeWhen})` : ""}`
                    : `업데이트 ${when}${relativeWhen ? ` (${relativeWhen})` : ""}. 새로고침`
              }
              title={
                refreshing
                  ? "최신 데이터 확인 중"
                  : `서버 업데이트 ${when} · 데이터 시각 ${dataWhen}`
              }
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border bg-[#0f1520] px-2 py-1 text-[10.5px] font-semibold leading-none tabular-nums text-[#8b99ab] transition-colors duration-150 hover:border-[#31465f] hover:text-[#cbd5e1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8] disabled:cursor-default max-[860px]:px-1.5 max-[860px]:text-[10px] max-[400px]:text-[9px] ${refreshDone ? "border-[#38bdf8]/50" : "border-[#1c2838]"}`}
            >
              {refreshDone ? (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="h-[11px] w-[11px] shrink-0 text-[#7dd3fc]"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m5 12.5 4.2 4.2L19 7" />
                </svg>
              ) : (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className={`h-[11px] w-[11px] shrink-0 text-[#7dd3fc] ${refreshing ? "animate-spin" : ""}`}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M20 11a8 8 0 0 0-14.8-3.2" />
                  <path d="M4 4v4h4" />
                  <path d="M4 13a8 8 0 0 0 14.8 3.2" />
                  <path d="M20 20v-4h-4" />
                </svg>
              )}
              <span
                aria-live="polite"
                className={`font-semibold ${refreshDone ? "text-[#7dd3fc]" : "text-[#94a3b8]"}`}
              >
                업데이트
              </span>
              <span className="max-[359px]:hidden font-extrabold text-[#cbd5e1]">
                {relativeWhen || when}
              </span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              role="switch"
              aria-checked={mode === "search"}
              aria-label="핫뉴스와 실검 전환"
              title={mode === "search" ? "실검 (클릭: 핫뉴스)" : "핫뉴스 (클릭: 실검)"}
              onClick={() => transitionToMode(mode === "search" ? "news" : "search")}
              className="relative h-[34px] w-[150px] shrink-0 cursor-pointer overflow-hidden rounded-full border border-[#263244] bg-[#0f1520] p-[3px] transition-colors duration-200 hover:border-[#35506e] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8] max-[860px]:h-[28px] max-[860px]:w-[124px]"
            >
            <span
              ref={toggleThumbRef}
              aria-hidden="true"
              style={{ transform: "translate3d(0%, 0, 0)" }}
              className="absolute left-[3px] top-[3px] h-[calc(100%-6px)] w-[calc(50%-3px)] rounded-full bg-gradient-to-r from-[#38bdf8] to-[#2563eb] shadow-[0_2px_14px_rgba(56,189,248,0.42)]"
            />
            <span className="relative z-10 grid h-full grid-cols-2 items-center text-[11px] font-extrabold max-[860px]:text-[10px]">
              <span
                ref={toggleNewsLabelRef}
                style={{ color: "#ffffff" }}
                className="text-center"
              >
                핫뉴스
              </span>
              <span
                ref={toggleSearchLabelRef}
                style={{ color: "#8291a6" }}
                className="text-center"
              >
                실검
              </span>
            </span>
          </button>
          </div>
        </div>
      </header>

      {fetchError ? (
        <div
          role="status"
          className="shrink-0 border-b border-[#3a1a22] bg-[#2a1116] px-4 py-1.5 text-[11.5px] font-semibold text-[#fda4af]"
        >
          갱신에 실패해 마지막 데이터를 표시 중입니다.
          <button
            type="button"
            onClick={() => void fetchLive()}
            className="ml-2 cursor-pointer rounded border border-[#fda4af]/40 px-2 py-0.5 text-[11px] font-bold text-[#fecdd3] hover:bg-[#3a1a22]"
          >
            다시 시도
          </button>
        </div>
      ) : null}

      <main className="relative min-h-0 flex-1" inert={detailOpen || undefined}>
        <div
          ref={stageRef}
          className="mode-stage relative h-full w-full overflow-hidden"
          onPointerDown={handleMapPointerDown}
          onPointerMove={handleMapPointerMove}
          onPointerUp={handleMapPointerEnd}
          onPointerCancel={handleMapPointerEnd}
          onPointerLeave={handleMapPointerEnd}
          onContextMenu={(event) => event.preventDefault()}
          onDragStart={(event) => event.preventDefault()}
        >
          <div ref={trackRef} className="mode-track">
            <section
              className="mode-page"
              aria-hidden={mode === "news" ? undefined : "true"}
              inert={mode !== "news" || undefined}
            >
              {renderModeMap("news")}
            </section>
            <section
              className="mode-page"
              aria-hidden={mode === "search" ? undefined : "true"}
              inert={mode !== "search" || undefined}
            >
              {renderModeMap("search")}
            </section>
          </div>
        </div>
      </main>

      <BreakingTicker items={data?.breaking} inert={detailOpen} />

      {selectedFullItem ? (
        <FocusedArticle
          key={`detail:${mode}`}
          item={selectedFullItem}
          prevItem={prevDetailItem}
          nextItem={nextDetailItem}
          origin={focusOrigin}
          isSearch={mode === "search"}
          loading={!detailLoaded && !detailError}
          loadError={detailError && !detailLoaded}
          onClose={closeFocused}
          onNavigate={navigateDetail}
        />
      ) : null}
    </div>
  );
}
