"use client";

import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  DEFAULT_TAB,
  TABS,
  buildTabUrl,
  getSourceItems,
  getTabItems,
  getVisibleTabs,
  isTabId,
} from "@/lib/categories";
import type { TabId } from "@/lib/categories";
import { heatValue, movementDir } from "@/lib/display";
import { DEFAULT_SETTINGS, DEFAULT_SLOT_COUNT, FOLD_DURATION_MIN } from "@/lib/inventory-limits";
import {
  DESKTOP_TILE_AREA_WIDTH,
  layoutDesktopGrid,
  layoutMobileGrid,
  layoutTabletGrid,
  resolveTileLayoutMode,
} from "@/lib/layout";
import type { Rect, TileLayoutMode } from "@/lib/layout";
import { SITE_NAME } from "@/lib/site";
import type { AppData, Item, Mode } from "@/lib/types";

import BreakingTicker from "./BreakingTicker";
import FocusedArticle from "./FocusedArticle";
import type { FocusOrigin } from "./FocusedArticle";
import PageTurn from "./PageTurn";
import SearchOverlay from "./SearchOverlay";
import TileFace from "./TileFace";
import TileLoadingGrid from "./TileLoadingGrid";

// 같은 타일(키워드)이라도 제목·요약·본문·대표 이미지 중 하나라도 바뀌면
// 다른 기사로 보고 책 넘김 효과를 실행한다.
// 점수·순위·상태·등락·위치 변화만으로는 접히지 않고 부드럽게 재배치/색상만 갱신한다.
type DiffField = "title" | "summary" | "content" | "image";

const DIFF_FIELDS: DiffField[] = ["title", "image"];
const EMPTY_ITEMS: Item[] = [];
const LIVE_POLL_MS = 60_000;
const FOCUS_REFRESH_MIN_GAP_MS = 15_000;
const PULL_REFRESH_THRESHOLD = 56;

const useBrowserLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

interface DiffResult {
  changed: Set<string>;
  removed: Set<string>;
}

interface SelectedTarget {
  mode: Mode;
  keyword: string;
}

function itemKey(item: Item): string {
  return `${item.mode ?? "news"}:${item.keyword}`;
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
  rect: Rect;
  oldItem: Item;
  newItem?: Item;
  settling: boolean;
  waiting: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

interface PageLayout {
  rects: Record<string, Rect>;
  contentHeight: number;
  mobile: boolean;
  canvasWidth: number;
}

function layoutPageItems(
  items: Item[],
  width: number,
  height: number,
  mode: TileLayoutMode
): PageLayout {
  if (mode === "mobile") {
    if (!items.length || width <= 0) {
      return { rects: {}, contentHeight: height, mobile: true, canvasWidth: width };
    }
    const mobileLayout = layoutMobileGrid(
      items.map((item) => ({ key: item.keyword })),
      width
    );
    return {
      rects: mobileLayout.rects,
      contentHeight: Math.max(mobileLayout.height, height),
      mobile: true,
      canvasWidth: width,
    };
  }
  if (mode === "tablet") {
    if (!items.length || width <= 0) {
      return { rects: {}, contentHeight: height, mobile: false, canvasWidth: width };
    }
    const tabletLayout = layoutTabletGrid(
      items.map((item) => ({ key: item.keyword })),
      width
    );
    return {
      rects: tabletLayout.rects,
      contentHeight: Math.max(tabletLayout.height, height),
      mobile: false,
      canvasWidth: width,
    };
  }
  if (!items.length || height <= 0) {
    return {
      rects: {},
      contentHeight: height,
      mobile: false,
      canvasWidth: Math.max(width, 0),
    };
  }
  // PC에서는 타일 배치(4열·200×200)를 유지한 채 전체 그리드를 브라우저 중앙에 배치한다.
  const desktop = layoutDesktopGrid(
    items.map((item) => ({ key: item.keyword })),
    DESKTOP_TILE_AREA_WIDTH
  );
  const blockWidth = desktop.width || DESKTOP_TILE_AREA_WIDTH;
  const containerWidth = Math.max(width, blockWidth);
  const shiftX = (containerWidth - DESKTOP_TILE_AREA_WIDTH) / 2;
  if (shiftX !== 0) {
    for (const rect of Object.values(desktop.rects)) {
      rect.x += shiftX;
    }
  }
  return {
    rects: desktop.rects,
    contentHeight: Math.max(desktop.height, height),
    mobile: false,
    canvasWidth: containerWidth,
  };
}

function buildHomeUrl(tab: TabId, keyword: string | null): string {
  return buildTabUrl(tab, keyword, window.location.href);
}

export default function Dashboard({ initialData }: { initialData: AppData | null }) {
  const [data, setData] = useState<AppData | null>(initialData);
  const dataRef = useRef<AppData | null>(initialData);
  const [activeTab, setActiveTab] = useState<TabId>(DEFAULT_TAB);
  const [tabFadeRight, setTabFadeRight] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [tabOverrides, setTabOverrides] = useState<
    Partial<Record<TabId, Item[]>>
  >({});
  const tabOverridesRef = useRef<Partial<Record<TabId, Item[]>>>({});
  const refreshActiveTabRef = useRef<() => Promise<boolean>>(
    async () => false
  );
  const activeTabRef = useRef<TabId>(DEFAULT_TAB);
  const visibleTabsRef = useRef<{ id: TabId; label: string }[]>(TABS);
  const [desktopPlatform, setDesktopPlatform] = useState(true);
  const desktopPlatformRef = useRef(true);
  const [selected, setSelected] = useState<SelectedTarget | null>(null);
  const [externalSelected, setExternalSelected] = useState<Item | null>(null);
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
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const pendingTabAnimRef = useRef<{
    direction: "next" | "prev";
    offset: number;
    jump?: boolean;
    instant?: boolean;
  } | null>(null);
  const tabsTrackRef = useRef<HTMLDivElement | null>(null);
  const tabIndicatorRef = useRef<HTMLSpanElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const sizeRef = useRef({ w: 0, h: 0 });
  const [viewportSize, setViewportSize] = useState({ w: 0, h: 0 });
  const [tabsHidden, setTabsHidden] = useState(false);
  const tabsHiddenRef = useRef(false);
  const tabsWrapRef = useRef<HTMLDivElement | null>(null);
  const mapScrollStateRef = useRef({ lastTop: 0, accumulated: 0 });
  const resizeClassTimerRef = useRef<number | null>(null);

  const [covers, setCovers] = useState<FoldCover[]>([]);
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
  const touchPointerRef = useRef<number | null>(null);
  const touchStartTimeRef = useRef(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const touchTileKeyRef = useRef<string | null>(null);
  const lastTouchPosRef = useRef<{ x: number; y: number } | null>(null);
  const activeTouchIdRef = useRef<number | null>(null);
  const swipeAxisRef = useRef<"horizontal" | "vertical" | null>(null);
  const pullCandidateRef = useRef(false);
  const pullModeRef = useRef(false);
  const pullDistanceRef = useRef(0);
  const pullIndicatorRef = useRef<HTMLDivElement | null>(null);
  const pullTextRef = useRef<HTMLSpanElement | null>(null);
  const pullRefreshActiveRef = useRef(false);
  const swipeWidthRef = useRef(0);
  const swipeAnimatingRef = useRef(false);
  const swipeVelocityRef = useRef(0);
  const swipeLastMoveRef = useRef<{ x: number; time: number } | null>(null);
  const swipeAppliedOffsetRef = useRef(0);
  const swipeCancelRef = useRef<(() => void) | null>(null);
  const selectTabRef = useRef<
    (
      tab: TabId,
      pending?: {
        direction: "next" | "prev";
        offset: number;
        jump?: boolean;
        instant?: boolean;
      }
    ) => void
  >(() => {});
  const lastTouchActivateRef = useRef(0);
  const activateTileRef = useRef<(item: Item, element: HTMLElement) => void>(() => {});
  const listRef = useRef<Item[]>([]);
  const suppressClickRef = useRef(false);
  const detailOpen = selected !== null;
  const overlayOpen = detailOpen || searchOpen;
  const detailOpenRef = useRef(detailOpen);
  detailOpenRef.current = detailOpen;
  const pendingDataRef = useRef<{
    data: AppData;
    signature: string;
  } | null>(null);

  /* 측정: 맵 영역 크기 (타일 배치 계산용) + PC/모바일 레이아웃 판별 */
  useBrowserLayoutEffect(() => {
    const el = stageRef.current;
    const pointerQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(hover: hover) and (pointer: fine)")
        : null;
    const applyPlatform = () => {
      const isDesktop = pointerQuery
        ? pointerQuery.matches
        : (stageRef.current?.clientWidth || window.innerWidth) >= 860;
      desktopPlatformRef.current = isDesktop;
      setDesktopPlatform(isDesktop);
    };
    if (!el) return;
    const measure = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setViewportSize((prev) =>
        prev.w === vw && prev.h === vh ? prev : { w: vw, h: vh }
      );
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (sizeRef.current.w === w && sizeRef.current.h === h) return;
      sizeRef.current = { w, h };
      // 창 크기 변경 중에는 타일 위치 전환(0.7초)을 끄고 즉시 중앙 정렬한다.
      document.body.classList.add("resizing");
      if (resizeClassTimerRef.current !== null) {
        window.clearTimeout(resizeClassTimerRef.current);
      }
      resizeClassTimerRef.current = window.setTimeout(() => {
        resizeClassTimerRef.current = null;
        document.body.classList.remove("resizing");
      }, 160);
      setSize({ w, h });
    };
    applyPlatform();
    measure();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    if (pointerQuery) {
      if (typeof pointerQuery.addEventListener === "function") {
        pointerQuery.addEventListener("change", applyPlatform);
      } else if (typeof pointerQuery.addListener === "function") {
        pointerQuery.addListener(applyPlatform);
      }
    }
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
      if (resizeClassTimerRef.current !== null) {
        window.clearTimeout(resizeClassTimerRef.current);
        resizeClassTimerRef.current = null;
      }
      document.body.classList.remove("resizing");
      if (pointerQuery) {
        if (typeof pointerQuery.removeEventListener === "function") {
          pointerQuery.removeEventListener("change", applyPlatform);
        } else if (typeof pointerQuery.removeListener === "function") {
          pointerQuery.removeListener(applyPlatform);
        }
      }
    };
  }, []);

  useEffect(() => {
    document.title = SITE_NAME;
  }, []);

  /* 상세 화면이 열려 있을 때만 본문 스크롤을 허용하고, 홈에서는 터치 팬 제스처를 잠근다 */
  useEffect(() => {
    document.body.classList.toggle("detail-open", detailOpen);
    return () => {
      document.body.classList.remove("detail-open");
    };
  }, [detailOpen]);

  useEffect(() => {
    document.body.classList.toggle("search-open", searchOpen);
    return () => {
      document.body.classList.remove("search-open");
    };
  }, [searchOpen]);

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
    };
  }, []);

  /* 브라우저 핀치 줌만 막고, 타일 영역의 세로 스크롤은 네이티브로 허용한다. */
  useEffect(() => {
    const onGestureStart = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(".map")
      ) {
        event.preventDefault();
      }
    };
    document.addEventListener("gesturestart", onGestureStart, {
      passive: false,
      capture: true,
    });
    return () => {
      document.removeEventListener("gesturestart", onGestureStart, true);
    };
  }, []);

  /* 변경된 타일만 3D 접힘 전환 */
  const animateItemsChange = useCallback(
    async (
      prevItems: Item[],
      nextItems: Item[],
      foldDurationMsValue?: number
    ) => {
    const diff = diffItems(prevItems, nextItems, DIFF_FIELDS);

    const { w, h } = sizeRef.current;
    const layoutMode = resolveTileLayoutMode(
      desktopPlatformRef.current,
      window.innerWidth,
      window.innerHeight
    );
    const tabsHeight =
      typeof window !== "undefined" &&
      window.matchMedia("(max-width: 860px)").matches
        ? 48
        : 52;
    const availableHeight = Math.max(0, h - tabsHeight);
    const prevRects = layoutPageItems(
      prevItems,
      w,
      availableHeight,
      layoutMode
    ).rects;
    const nextRects = layoutPageItems(
      nextItems,
      w,
      availableHeight,
      layoutMode
    ).rects;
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
    const addedByKey = new Map(
      added.map((candidate) => [candidate.key, candidate])
    );

    for (let oldIndex = 0; oldIndex < prevItems.length; oldIndex += 1) {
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
        let pair = addedByKey.get(key) ?? null;
        if (!pair) {
          const sameSlot = added.find(
            (candidate) =>
              !usedAdded.has(candidate.key) &&
              Math.abs(Number(candidate.rank ?? 999) - Number(oldItem.rank ?? 999)) <= 1
          );
          pair = sameSlot ?? takeAdded(oldItem.rank);
        }
        const pairRect = pair ? nextRects[pair.key] : null;
        if (pair && pairRect && pairRect.w >= 2 && pairRect.h >= 2) {
          baseCovers.push({
            id: ++coverIdRef.current,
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
      Number(foldDurationMsValue) ||
        DEFAULT_SETTINGS.foldDurationSec * 1000
    );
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
    },
    []
  );

  /* 전체 데이터 갱신 (자동 갱신) */
  const applyData = useCallback(async (next: AppData) => {
    const prev = dataRef.current;
    if (!prev) {
      dataRef.current = next;
      tabOverridesRef.current = {};
      setTabOverrides({});
      setData(next);
      return;
    }
    const tab = activeTabRef.current;
    const prevItems =
      tabOverridesRef.current[tab] ?? getTabItems(prev, tab);
    const nextItems = getTabItems(next, tab);
    dataRef.current = next;
    tabOverridesRef.current = {};
    setTabOverrides({});
    setData(next);
    await animateItemsChange(prevItems, nextItems, next.foldDurationMs);
  }, [animateItemsChange]);

  /* 상세 화면이 닫히면 그동안 보류한 최신 목록을 페이지 턴 없이 조용히 반영한다. */
  const applyDataQuiet = useCallback((next: AppData) => {
    foldRunRef.current += 1;
    dataRef.current = next;
    tabOverridesRef.current = {};
    setTabOverrides({});
    setData(next);
    setCovers([]);
    setLockedKeys(new Set());
    setFxNew(new Set());
    setFxReveal(new Set());
    setFxGlow(new Set());
    setFolding(false);
  }, []);

  /* DB 변경 자동 감지: 60초마다 /api/data 확인, 탭 활성화 시 짧은 간격으로 제한해 즉시 확인 */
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

  /* 현재 카테고리 탭만 서버에서 새로 읽어 해당 탭만 갱신한다. */
  const refreshActiveTab = useCallback(async (): Promise<boolean> => {
    if (inFlightRef.current) return false;
    inFlightRef.current = true;
    const tab = activeTabRef.current;
    setRefreshing(true);
    setRefreshDone(false);
    if (refreshDoneTimerRef.current !== null) {
      window.clearTimeout(refreshDoneTimerRef.current);
      refreshDoneTimerRef.current = null;
    }
    try {
      const res = await fetch(
        `/api/data?fresh=1&tab=${encodeURIComponent(tab)}&t=${Date.now()}`,
        { cache: "no-store" }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as { items?: Item[] };
      const nextItems = Array.isArray(payload.items) ? payload.items : [];
      const prevData = dataRef.current;
      const prevItems =
        tabOverridesRef.current[tab] ??
        (prevData ? getTabItems(prevData, tab) : []);
      const nextOverrides = { ...tabOverridesRef.current, [tab]: nextItems };
      tabOverridesRef.current = nextOverrides;
      setTabOverrides(nextOverrides);
      setFetchError(false);
      setRefreshDone(true);
      setRefreshing(false);
      refreshDoneTimerRef.current = window.setTimeout(() => {
        refreshDoneTimerRef.current = null;
        setRefreshDone(false);
      }, 1600);
      if (activeTabRef.current === tab) {
        await animateItemsChange(
          prevItems,
          nextItems,
          prevData?.foldDurationMs
        );
      }
      return true;
    } catch (err) {
      console.warn("category refresh failed:", err);
      setFetchError(true);
      return true;
    } finally {
      inFlightRef.current = false;
      setRefreshing(false);
    }
  }, [animateItemsChange]);
  refreshActiveTabRef.current = refreshActiveTab;

  useEffect(() => {
    return () => {
      if (refreshDoneTimerRef.current !== null) {
        window.clearTimeout(refreshDoneTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!pullRefreshActiveRef.current || refreshing) return;
    pullRefreshActiveRef.current = false;
    const indicator = pullIndicatorRef.current;
    if (indicator) {
      indicator.style.transition = "height 180ms ease";
      indicator.style.height = "0px";
      indicator.classList.remove("is-loading");
    }
    if (pullTextRef.current) {
      pullTextRef.current.textContent = "당겨서 새로고침";
    }
  }, [refreshing]);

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

  const applyUrlToState = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    let nextTab: TabId = DEFAULT_TAB;
    const rawTab = params.get("tab");
    if (isTabId(rawTab)) {
      nextTab = rawTab;
    } else if (params.get("mode") === "search") {
      nextTab = "search";
    } else if (params.get("mode") === "news") {
      nextTab = "news";
    }
    let article = params.get("article");
    let target: SelectedTarget | null = null;
    const pathMatch = /^\/news\/([a-f0-9]{16})\/?$/.exec(
      window.location.pathname
    );
    const current = dataRef.current;
    if (pathMatch) {
      const id = pathMatch[1];
      let found = false;
      if (current) {
        for (const mode of ["news", "search"] as Mode[]) {
          const items = getSourceItems(current, mode);
          const match = items.find((entry) => entry.articleId === id);
          if (match) {
            nextTab = mode;
            article = match.keyword;
            target = { mode, keyword: match.keyword };
            found = true;
            break;
          }
        }
      }
      if (!found) article = null;
    }
    if (article && !target) {
      const mode: Mode = nextTab === "search" ? "search" : nextTab === "news" ? "news" : "news";
      if (current) {
        const list = getTabItems(current, nextTab);
        const match =
          list.find((entry) => entry.keyword === article) ??
          list.find(
            (entry) =>
              (entry.mode ?? "news") === mode && entry.keyword === article
          );
        if (match) {
          target = {
            mode: match.mode ?? mode,
            keyword: match.keyword,
          };
        }
      } else {
        target = { mode, keyword: article };
      }
    }
    activeTabRef.current = nextTab;
    setActiveTab(nextTab);
    setExternalSelected(null);
    setSelected(target);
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
    setSelected((prev) => {
      if (prev) return prev;
      const list = getTabItems(data, activeTabRef.current);
      const match =
        list.find((entry) => entry.keyword === article && (entry.mode ?? "news") === (activeTabRef.current === "search" ? "search" : "news")) ??
        list.find((entry) => entry.keyword === article);
      if (!match) return prev;
      return {
        mode: match.mode ?? (activeTabRef.current === "search" ? "search" : "news"),
        keyword: match.keyword,
      };
    });
  }, [data]);

  const visibleTabs = useMemo(
    () => getVisibleTabs(data?.categoryLimits),
    [data?.categoryLimits]
  );
  visibleTabsRef.current = visibleTabs;

  /* 검색은 현재 노출되는 모든 카테고리·주요뉴스·키워드 항목을 대상으로 한다. */
  const searchableItems = useMemo(() => {
    if (!data) return EMPTY_ITEMS;
    const out: Item[] = [];
    const seen = new Set<string>();
    for (const tab of visibleTabs) {
      const items = tabOverrides[tab.id] ?? getTabItems(data, tab.id);
      for (const item of items) {
        const mode: Mode =
          item.mode ?? (tab.id === "search" ? "search" : "news");
        const key = `${mode}:${item.keyword}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(mode === item.mode ? item : { ...item, mode });
      }
    }
    return out;
  }, [data, tabOverrides, visibleTabs]);

  /* 카테고리 수집 갯수가 0으로 바뀌어 현재 탭이 숨겨지면 기본 탭으로 이동 */
  useEffect(() => {
    if (visibleTabs.some((tab) => tab.id === activeTabRef.current)) return;
    const fallback = DEFAULT_TAB;
    activeTabRef.current = fallback;
    pendingTabAnimRef.current = null;
    setActiveTab(fallback);
    setCovers([]);
    setLockedKeys(new Set());
    setFxNew(new Set());
    setFxReveal(new Set());
    setFxGlow(new Set());
    setFolding(false);
    setExternalSelected(null);
    setSelected(null);
    setFocusOrigin(null);
    pushedRef.current = false;
    window.history.replaceState(null, "", buildHomeUrl(fallback, null));
  }, [visibleTabs]);

  const list = useMemo(() => {
    if (!data) return EMPTY_ITEMS;
    return tabOverrides[activeTab] ?? getTabItems(data, activeTab);
  }, [data, activeTab, tabOverrides]);
  listRef.current = list;
  const layoutMode = resolveTileLayoutMode(
    desktopPlatform,
    viewportSize.w || size.w,
    viewportSize.h || size.h
  );
  const tabsBarHeight =
    (viewportSize.w || size.w) > 0 && (viewportSize.w || size.w) <= 860
      ? 48
      : 52;
  const availableHeight = Math.max(0, size.h - tabsBarHeight);
  const activeLayout = useMemo(
    () => layoutPageItems(list, size.w, availableHeight, layoutMode),
    [list, size.w, availableHeight, layoutMode]
  );
  const rects = activeLayout.rects;

  const activeIndex = visibleTabs.findIndex((tab) => tab.id === activeTab);
  const prevTabId =
    activeIndex > 0 ? visibleTabs[activeIndex - 1].id : null;
  const nextTabId =
    activeIndex >= 0 && activeIndex < visibleTabs.length - 1
      ? visibleTabs[activeIndex + 1].id
      : null;
  const pageModels = useMemo(() => {
    const build = (tab: TabId | null) => {
      if (!tab) return null;
      if (tab === activeTab) {
        return {
          tab,
          items: list,
          rects: activeLayout.rects,
          contentHeight: activeLayout.contentHeight,
          canvasWidth: activeLayout.canvasWidth,
        };
      }
      if (!data) {
        return {
          tab,
          items: EMPTY_ITEMS,
          rects: {},
          contentHeight: availableHeight,
          canvasWidth: size.w,
        };
      }
      const items = tabOverrides[tab] ?? getTabItems(data, tab);
      const layout = layoutPageItems(items, size.w, availableHeight, layoutMode);
      return {
        tab,
        items,
        rects: layout.rects,
        contentHeight: layout.contentHeight,
        canvasWidth: layout.canvasWidth,
      };
    };
    return [build(prevTabId), build(activeTab), build(nextTabId)];
  }, [
    data,
    activeTab,
    prevTabId,
    nextTabId,
    list,
    activeLayout,
    visibleTabs,
    tabOverrides,
    size.w,
    size.h,
    availableHeight,
    layoutMode,
  ]);

  /* 탭을 바꾸면 새 타일 화면은 맨 위에서 시작하고 카테고리 바를 다시 표시한다. */
  useEffect(() => {
    const map = mapRef.current;
    if (map) map.scrollTop = 0;
    setTabsHidden(false);
  }, [activeTab]);

  /* 타일을 아래로 스크롤하면 카테고리 바를 위로 올리고, 위로 스크롤하면 내린다.
     카테고리 바는 맵 위에 겹쳐진 오버레이로 transform만 이동하므로
     레이아웃 높이나 스크롤 위치를 건드리지 않아 스크롤 이동량과 정확히 1:1로 움직인다. */
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let raf = 0;
    let progress = 1;
    const scrollState = mapScrollStateRef.current;
    scrollState.lastTop = map.scrollTop;
    scrollState.accumulated = 0;

    const baseHeight = () =>
      window.matchMedia("(max-width: 860px)").matches ? 48 : 52;

    const applyProgress = (value: number) => {
      const next = Math.max(0, Math.min(1, value));
      progress = next;
      const wrap = tabsWrapRef.current;
      if (wrap) {
        const base = baseHeight();
        wrap.style.transform = `translateY(${(-(1 - next) * base).toFixed(2)}px)`;
      }
      const hidden = next <= 0.001;
      if (hidden !== tabsHiddenRef.current) {
        tabsHiddenRef.current = hidden;
        setTabsHidden(hidden);
      }
    };

    const apply = () => {
      raf = 0;
      const rawTop = map.scrollTop;
      const maxScroll = Math.max(0, map.scrollHeight - map.clientHeight);
      if (rawTop > maxScroll + 0.5) {
        // 맨 아래 오버스크롤 바운스는 위로 스크롤한 것으로 보지 않는다.
        scrollState.lastTop = maxScroll;
        return;
      }
      const top = Math.max(0, Math.min(maxScroll, rawTop));
      const delta = top - scrollState.lastTop;
      scrollState.lastTop = top;
      if (Math.abs(delta) < 0.01) return;
      if (delta > 0) {
        if (progress > 0) {
          applyProgress(progress - delta / baseHeight());
        }
      } else if (progress < 1) {
        applyProgress(progress + Math.abs(delta) / baseHeight());
      }
    };
    const onScroll = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(apply);
    };
    applyProgress(1);
    map.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      map.removeEventListener("scroll", onScroll);
    };
  }, [activeTab]);

  /* 활성 탭이 화면 밖에 있을 때만 탭 바를 부드럽게 가로 스크롤한다. */
  useEffect(() => {
    const nav = tabsRef.current;
    const tabEl = nav?.querySelector<HTMLElement>(
      `[data-tab="${activeTab}"]`
    );
    if (!nav || !tabEl) return;
    const navRect = nav.getBoundingClientRect();
    const tabRect = tabEl.getBoundingClientRect();
    const margin = 12;
    if (
      tabRect.left >= navRect.left + margin &&
      tabRect.right <= navRect.right - margin
    ) {
      return;
    }
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const nextLeft =
      nav.scrollLeft +
      (tabRect.left - navRect.left) -
      (nav.clientWidth - tabRect.width) / 2;
    nav.scrollTo({
      left: Math.max(0, nextLeft),
      behavior: reduceMotion ? "auto" : "smooth",
    });
  }, [activeTab]);

  /* 탭 바 오른쪽에 더 볼 탭이 있으면 페이드 힌트를 표시한다. */
  useEffect(() => {
    const nav = tabsRef.current;
    if (!nav) return;
    const update = () => {
      const next =
        nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1;
      setTabFadeRight((prev) => (prev === next ? prev : next));
    };
    update();
    const raf = window.requestAnimationFrame(update);
    nav.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(update);
      observer.observe(nav);
      if (tabsTrackRef.current) observer.observe(tabsTrackRef.current);
    }
    return () => {
      window.cancelAnimationFrame(raf);
      nav.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      observer?.disconnect();
    };
  }, [activeTab, visibleTabs]);

  /* 활성 탭 위의 파란 알약 인디케이터를 버튼 위치로 부드럽게 이동한다. */
  useBrowserLayoutEffect(() => {
    const track = tabsTrackRef.current;
    const indicator = tabIndicatorRef.current;
    if (!track || !indicator) return;
    const update = () => {
      const btn = track.querySelector<HTMLElement>(
        `[data-tab="${activeTabRef.current}"]`
      );
      if (!btn) return;
      indicator.style.width = `${btn.offsetWidth}px`;
      indicator.style.height = `${btn.offsetHeight}px`;
      indicator.style.transform = `translate3d(${btn.offsetLeft}px, ${btn.offsetTop}px, 0)`;
      indicator.style.opacity = "1";
    };
    update();
    const raf = window.requestAnimationFrame(update);
    window.addEventListener("resize", update);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(update);
      observer.observe(track);
    }
    if (typeof document !== "undefined" && document.fonts?.ready) {
      document.fonts.ready.then(update).catch(() => undefined);
    }
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", update);
      observer?.disconnect();
    };
  }, [activeTab]);

  /* 선택 항목이 현재 탭 목록에서 사라지면 해제 (검색으로 연 아카이브 기사는 예외) */
  useEffect(() => {
    if (!selected) return;
    const exists = list.some(
      (item) =>
        item.keyword === selected.keyword &&
        (item.mode ?? "news") === selected.mode
    );
    const isExternal =
      externalSelected !== null &&
      (externalSelected.mode ?? "news") === selected.mode &&
      externalSelected.keyword === selected.keyword;
    if (!exists && !isExternal) {
      setSelected(null);
      setFocusOrigin(null);
    }
  }, [data, activeTab, list, selected, externalSelected]);

  const searchData = data ? data.searchCombined ?? data.search : undefined;
  const dataUpdatedAt = data
    ? activeTab === "search"
      ? searchData?.updatedAt || data.updatedAt
      : data.updatedAt
    : "";
  const serverUpdatedAt = data?.serverUpdatedAt || dataUpdatedAt;
  const when = formatUpdateTime(String(serverUpdatedAt || ""));
  const dataWhen = formatUpdateTime(String(dataUpdatedAt || ""));
  const relativeWhen =
    nowTick > 0 ? formatRelativeUpdate(String(serverUpdatedAt || ""), nowTick) : "";

  const selectedItem = selected
    ? externalSelected &&
      (externalSelected.mode ?? "news") === selected.mode &&
      externalSelected.keyword === selected.keyword
      ? externalSelected
      : list.find(
          (item) =>
            item.keyword === selected.keyword &&
            (item.mode ?? "news") === selected.mode
        )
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
          // v=2: 본문 없는 응답이 캐시돼 있던 이전 CDN 키를 우회한다.
          const res = await fetch(`/api/articles/${id}?v=2`, {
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
    ? list.findIndex(
        (item) =>
          item.keyword === selectedItem.keyword &&
          (item.mode ?? "news") === (selectedItem.mode ?? "news")
      )
    : -1;
  const prevDetailItem =
    selectedIndex > 0 ? list[selectedIndex - 1] : null;
  const nextDetailItem =
    selectedIndex >= 0 && selectedIndex < list.length - 1
      ? list[selectedIndex + 1]
      : null;

  const selectTab = (
    next: TabId,
    pending?: {
      direction: "next" | "prev";
      offset: number;
      jump?: boolean;
      instant?: boolean;
    }
  ) => {
    if (next === activeTabRef.current) return;
    const visible = visibleTabsRef.current;
    const currentIndex = visible.findIndex(
      (tab) => tab.id === activeTabRef.current
    );
    const nextIndex = visible.findIndex((tab) => tab.id === next);
    pendingTabAnimRef.current = pending ?? {
      direction: nextIndex >= currentIndex ? "next" : "prev",
      offset: 0,
      jump: Math.abs(nextIndex - currentIndex) > 1,
    };
    activeTabRef.current = next;
    foldRunRef.current += 1;
    setActiveTab(next);
    setCovers([]);
    setLockedKeys(new Set());
    setFxNew(new Set());
    setFxReveal(new Set());
    setFxGlow(new Set());
    setFolding(false);
    setExternalSelected(null);
    setSelected(null);
    setFocusOrigin(null);
    pushedRef.current = false;
    window.history.replaceState(null, "", buildHomeUrl(next, null));
  };
  selectTabRef.current = selectTab;

  /* 3페이지 트랙(이전·현재·다음 탭)을 항상 가운데로 맞추고, 탭 전환 시
     이전/다음 페이지가 이어서 미끄러지도록 트랙을 애니메이션한다. */
  useBrowserLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const width =
      size.w || stageRef.current?.clientWidth || window.innerWidth || 1;
    const target = `translate3d(${-width}px, 0, 0)`;
    const pending = pendingTabAnimRef.current;
    pendingTabAnimRef.current = null;
    swipeCancelRef.current?.();
    swipeCancelRef.current = null;
    track.getAnimations().forEach((animation) => animation.cancel());
    track.style.transition = "none";
    track.style.transform = target;
    if (!pending || pending.instant) {
      swipeAnimatingRef.current = false;
      return;
    }
    // PC에서는 카테고리 이동 시 카드가 가로로 미끄러지는 효과를 사용하지 않는다.
    if (desktopPlatformRef.current) {
      swipeAnimatingRef.current = false;
      return;
    }
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      swipeAnimatingRef.current = false;
      return;
    }
    if (pending.jump) {
      // 멀리 떨어진 탭을 바로 누르면 중간 탭이 스쳐 지나가지 않도록
      // 새 탭 페이지를 제자리에서 부드럽게 페이드·슬라이드로 표시한다.
      const activeSection = track.querySelector<HTMLElement>(
        '.mode-page:not([aria-hidden="true"])'
      );
      if (activeSection) {
        activeSection
          .getAnimations()
          .forEach((animation) => animation.cancel());
        swipeAnimatingRef.current = true;
        const fade = activeSection.animate(
          [
            { opacity: 0, transform: "translate3d(0px, 6px, 0)" },
            { opacity: 1, transform: "translate3d(0px, 0, 0)" },
          ],
          {
            duration: 220,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          }
        );
        fade.finished
          .catch(() => undefined)
          .finally(() => {
            swipeAnimatingRef.current = false;
          });
      } else {
        swipeAnimatingRef.current = false;
      }
      return;
    }
    const startX =
      pending.direction === "next"
        ? pending.offset
        : -2 * width + pending.offset;
    swipeAnimatingRef.current = true;
    const remainingRatio = Math.max(
      0.12,
      Math.min(1, 1 - Math.abs(pending.offset) / Math.max(1, width))
    );
    const slideDuration = Math.round(170 + 170 * remainingRatio);
    const animation = track.animate(
      [
        { transform: `translate3d(${startX.toFixed(1)}px, 0, 0)` },
        { transform: target },
      ],
      {
        duration: slideDuration,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "both",
      }
    );
    animation.finished
      .catch(() => undefined)
      .finally(() => {
        if (trackRef.current === track) {
          track.style.transform = target;
        }
        try {
          animation.cancel();
        } catch {
          // ignore
        }
        swipeAnimatingRef.current = false;
      });
  }, [activeTab, size.w]);

  const navigateDetail = (direction: "prev" | "next"): boolean => {
    if (!selectedItem) return false;
    const currentIndex = list.findIndex(
      (item) =>
        item.keyword === selectedItem.keyword &&
        (item.mode ?? "news") === (selectedItem.mode ?? "news")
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
    setExternalSelected(null);
    setSelected({
      mode: nextArticle.mode ?? "news",
      keyword: nextArticle.keyword,
    });
    window.history.replaceState(
      null,
      "",
      nextArticle.articleId
        ? `/news/${nextArticle.articleId}`
        : buildHomeUrl(activeTabRef.current, nextArticle.keyword)
    );
    return true;
  };

  const closeFocused = () => {
    setExternalSelected(null);
    setSelected(null);
    setFocusOrigin(null);
    if (pushedRef.current) {
      pushedRef.current = false;
      window.history.back();
    } else {
      window.history.replaceState(
        null,
        "",
        buildHomeUrl(activeTabRef.current, null)
      );
    }
  };

  const activateTile = (item: Item, element: HTMLElement) => {
    const mode = item.mode ?? "news";
    const alreadySelected =
      selected?.mode === mode && selected?.keyword === item.keyword;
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
    setExternalSelected(null);
    setSelected({ mode, keyword: item.keyword });
    window.history.pushState(
      null,
      "",
      item.articleId
        ? `/news/${item.articleId}`
        : buildHomeUrl(activeTabRef.current, item.keyword)
    );
    pushedRef.current = true;
  };
  activateTileRef.current = activateTile;

  const openSearchResult = (result: Item) => {
    const dataNow = dataRef.current;
    if (!dataNow) return;
    const mode: Mode = result.mode ?? "news";
    const sameItem = (candidate: Item) =>
      (candidate.mode ?? "news") === mode &&
      candidate.keyword === result.keyword;
    const itemsForTab = (tab: TabId) =>
      tabOverridesRef.current[tab] ?? getTabItems(dataNow, tab);
    const visible = visibleTabsRef.current;
    const isVisible = (tab: TabId) =>
      visible.some((entry) => entry.id === tab);
    const currentTab = activeTabRef.current;
    let targetTab: TabId | null = null;
    if (isVisible(currentTab) && itemsForTab(currentTab).some(sameItem)) {
      targetTab = currentTab;
    }
    if (!targetTab) {
      const preferred: TabId[] =
        mode === "search"
          ? ["search"]
          : result.hot
            ? ["news"]
            : [
                isTabId(result.category) ? result.category : "etc",
                "news",
              ];
      const candidates = [
        ...preferred,
        ...visible.map((entry) => entry.id),
      ];
      for (const tab of candidates) {
        if (!isVisible(tab)) continue;
        if (itemsForTab(tab).some(sameItem)) {
          targetTab = tab;
          break;
        }
      }
    }
    if (!targetTab && !result.articleId) return;
    if (targetTab && targetTab !== currentTab) {
      selectTabRef.current(targetTab);
    }
    setFocusOrigin(null);
    if (targetTab) {
      setExternalSelected(null);
      setSelected({ mode, keyword: result.keyword });
      window.history.pushState(
        null,
        "",
        result.articleId
          ? `/news/${result.articleId}`
          : buildHomeUrl(targetTab, result.keyword)
      );
    } else {
      // 현재 탭에 없는 아카이브 기사는 탭 전환 없이 상세만 바로 연다.
      setExternalSelected(result);
      setSelected({ mode, keyword: result.keyword });
      window.history.pushState(null, "", `/news/${result.articleId}`);
    }
    pushedRef.current = true;
  };

  const tileAtPoint = (x: number, y: number): HTMLElement | null => {
    const el = document.elementFromPoint(x, y);
    return el ? (el.closest(".tile") as HTMLElement | null) : null;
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

  /* 모바일 터치: 타일 탭 감지 + 좌우 스와이프로 인접 탭 이동 (터치 호버 효과 없음) */
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const findTouch = (list: TouchList, id: number): Touch | null => {
      for (let i = 0; i < list.length; i += 1) {
        if (list[i].identifier === id) return list[i];
      }
      return null;
    };

    const clampSwipeShift = (dx: number): number => {
      const width =
        swipeWidthRef.current || stage.clientWidth || window.innerWidth;
      const visible = visibleTabsRef.current;
      const currentIndex = visible.findIndex(
        (tab) => tab.id === activeTabRef.current
      );
      const atEdge =
        (currentIndex <= 0 && dx > 0) ||
        (currentIndex >= visible.length - 1 && dx < 0);
      const limit = width * 0.92;
      // 인접 탭이 없는 경계에서는 빈 페이지가 크게 드러나며 현재 탭 텍스트가
      // 잘려 보이지 않도록 부드럽게 포화되는 짧은 저항(최대 14px)만 적용한다.
      if (atEdge) {
        return Math.tanh(dx / 80) * 14;
      }
      return Math.max(-limit, Math.min(limit, dx));
    };

    const setTrackDrag = (altOffset: number | null) => {
      const track = trackRef.current;
      if (!track) return;
      const width =
        swipeWidthRef.current || stage.clientWidth || window.innerWidth;
      if (altOffset === null) {
        track.style.transition = "none";
        track.style.transform = `translate3d(${-width}px, 0, 0)`;
        return;
      }
      track.style.transition = "none";
      track.style.transform = `translate3d(${(-width + altOffset).toFixed(1)}px, 0, 0)`;
    };

    const previewActiveTab = (tabId: string) => {
      const buttons = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".category-tab")
      );
      for (const btn of buttons) {
        const active = btn.dataset.tab === tabId;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-selected", active ? "true" : "false");
      }
      const indicator = tabIndicatorRef.current;
      const targetBtn = buttons.find((btn) => btn.dataset.tab === tabId);
      if (indicator && targetBtn) {
        indicator.style.width = `${targetBtn.offsetWidth}px`;
        indicator.style.height = `${targetBtn.offsetHeight}px`;
        indicator.style.transform = `translate3d(${targetBtn.offsetLeft}px, ${targetBtn.offsetTop}px, 0)`;
        indicator.style.opacity = "1";
      }
    };

    /* 손가락 속도를 이어받는 임계 감쇠 스프링으로 트랙을 이동한다.
       React 상태 변경 없이 기존 3페이지 트랙을 그대로 미끄러뜨려
       손을 뗀 순간의 DOM 재정렬·재렌더링으로 인한 끊김을 없앤다. */
    const animateTrackSpring = (
      fromX: number,
      toX: number,
      initialVelocity: number,
      onDone?: () => void
    ) => {
      const track = trackRef.current;
      if (!track) {
        onDone?.();
        return;
      }
      swipeCancelRef.current?.();
      swipeCancelRef.current = null;
      const reduceMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduceMotion || Math.abs(toX - fromX) < 0.5) {
        track.style.transition = "none";
        track.style.transform = `translate3d(${toX.toFixed(2)}px, 0, 0)`;
        swipeAnimatingRef.current = false;
        onDone?.();
        return;
      }
      const width =
        swipeWidthRef.current || stage.clientWidth || window.innerWidth || 1;
      const distance = Math.abs(toX - fromX);
      const omega = 0.019 + 0.007 * Math.min(1, distance / width);
      const dir = Math.sign(toX - fromX);
      let v0 = dir * Math.min(Math.abs(initialVelocity) * 0.85, 3.2);
      if (Math.sign(initialVelocity) !== dir) v0 = 0;
      const A = fromX - toX;
      const B = v0 + omega * A;
      const startedAt = performance.now();
      let raf = 0;
      let cancelled = false;
      let finished = false;
      swipeAnimatingRef.current = true;
      const cleanup = () => {
        if (raf) window.cancelAnimationFrame(raf);
        raf = 0;
        swipeAnimatingRef.current = false;
        if (swipeCancelRef.current === cancel) swipeCancelRef.current = null;
      };
      const cancel = () => {
        if (cancelled || finished) return;
        cancelled = true;
        cleanup();
      };
      swipeCancelRef.current = cancel;
      const step = (now: number) => {
        if (cancelled) return;
        const t = Math.max(0, now - startedAt);
        const decay = Math.exp(-omega * t);
        const pos = toX + (A + B * t) * decay;
        const vel = (B - omega * (A + B * t)) * decay;
        track.style.transition = "none";
        track.style.transform = `translate3d(${pos.toFixed(2)}px, 0, 0)`;
        if (
          (Math.abs(pos - toX) < 0.7 && Math.abs(vel) < 0.22) ||
          t > 520
        ) {
          finished = true;
          track.style.transform = `translate3d(${toX.toFixed(2)}px, 0, 0)`;
          cleanup();
          onDone?.();
          return;
        }
        raf = window.requestAnimationFrame(step);
      };
      raf = window.requestAnimationFrame(step);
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
      pullModeRef.current = false;
      pullDistanceRef.current = 0;
      pullCandidateRef.current =
        !desktopPlatformRef.current &&
        !pullRefreshActiveRef.current &&
        (mapRef.current?.scrollTop ?? 0) <= 0;
      suppressClickRef.current = false;
      touchStartTimeRef.current =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      swipeVelocityRef.current = 0;
      swipeLastMoveRef.current = {
        x: touch.clientX,
        time:
          typeof performance !== "undefined" ? performance.now() : Date.now(),
      };
      swipeAppliedOffsetRef.current = 0;
      const tile = tileAtPoint(touch.clientX, touch.clientY);
      touchTileKeyRef.current = tile?.dataset.k ?? null;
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
      if (swipeAxisRef.current === null) {
        if (Math.hypot(dx, dy) <= 8) return;
        swipeAxisRef.current =
          Math.abs(dx) > Math.abs(dy) * 1.05 ? "horizontal" : "vertical";
        suppressClickRef.current = true;
        if (
          swipeAxisRef.current === "vertical" &&
          dy > 0 &&
          pullCandidateRef.current &&
          (mapRef.current?.scrollTop ?? 0) <= 0
        ) {
          pullModeRef.current = true;
        }
      }
      if (pullModeRef.current) {
        if (event.cancelable) event.preventDefault();
        const distance = Math.min(
          96,
          Math.max(0, dy * 0.55)
        );
        pullDistanceRef.current = distance;
        const indicator = pullIndicatorRef.current;
        if (indicator) {
          indicator.style.transition = "none";
          indicator.style.height = `${distance.toFixed(1)}px`;
          indicator.classList.remove("is-loading");
        }
        if (pullTextRef.current) {
          pullTextRef.current.textContent =
            distance >= PULL_REFRESH_THRESHOLD
              ? "놓으면 새로고침"
              : "당겨서 새로고침";
        }
        return;
      }
      if (swipeAxisRef.current !== "horizontal") return;
      if (event.cancelable) event.preventDefault();
      const now =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      const lastMove = swipeLastMoveRef.current;
      if (lastMove && now > lastMove.time + 1) {
        const inst = (touch.clientX - lastMove.x) / (now - lastMove.time);
        swipeVelocityRef.current =
          swipeVelocityRef.current * 0.55 + inst * 0.45;
      }
      swipeLastMoveRef.current = { x: touch.clientX, time: now };
      const offset = clampSwipeShift(dx);
      swipeAppliedOffsetRef.current = offset;
      setTrackDrag(offset);
    };

    const finishTouch = (event: TouchEvent, cancelled: boolean) => {
      const id = activeTouchIdRef.current;
      if (id === null) return;
      const changed = findTouch(event.changedTouches, id);
      const last = lastTouchPosRef.current;
      const endX = changed ? changed.clientX : last?.x ?? 0;
      const endY = changed ? changed.clientY : last?.y ?? 0;
      const start = touchStartRef.current;
      const tileKey = touchTileKeyRef.current;
      const wasHorizontal = swipeAxisRef.current === "horizontal";
      const dx = start ? endX - start.x : 0;
      const dy = start ? endY - start.y : 0;
      const moved = Math.hypot(dx, dy) > 8;
      const width =
        swipeWidthRef.current || stage.clientWidth || window.innerWidth;
      const visible = visibleTabsRef.current;
      const currentIndex = visible.findIndex(
        (tab) => tab.id === activeTabRef.current
      );
      const direction = dx < 0 ? 1 : -1;
      const nextIndex = currentIndex + direction;
      const canSwitch =
        currentIndex >= 0 &&
        nextIndex >= 0 &&
        nextIndex < visible.length &&
        (dx < 0 || dx > 0);
      const elapsed = Math.max(
        1,
        (typeof performance !== "undefined" ? performance.now() : Date.now()) -
          touchStartTimeRef.current
      );
      const swipeDistance = Math.abs(dx);
      const fastSwipe = swipeDistance >= 28 && swipeDistance / elapsed >= 0.45;
      const shouldSwitch =
        !cancelled &&
        wasHorizontal &&
        canSwitch &&
        (swipeDistance >= Math.max(52, width * 0.16) || fastSwipe);
      const nowMs =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      const lastMove = swipeLastMoveRef.current;
      const releaseVelocity =
        lastMove && nowMs - lastMove.time <= 120
          ? swipeVelocityRef.current
          : 0;
      swipeLastMoveRef.current = null;

      activeTouchIdRef.current = null;
      touchStartRef.current = null;
      lastTouchPosRef.current = null;
      touchTileKeyRef.current = null;
      swipeAxisRef.current = null;
      pullCandidateRef.current = false;

      if (pullModeRef.current) {
        const distance = pullDistanceRef.current;
        pullModeRef.current = false;
        pullDistanceRef.current = 0;
        const shouldRefresh =
          !cancelled && distance >= PULL_REFRESH_THRESHOLD;
        const indicator = pullIndicatorRef.current;
        if (shouldRefresh) {
          pullRefreshActiveRef.current = true;
          if (indicator) {
            indicator.style.transition = "height 140ms ease";
            indicator.style.height = "44px";
            indicator.classList.add("is-loading");
          }
          if (pullTextRef.current) {
            pullTextRef.current.textContent = "새로고침 중…";
          }
          void refreshActiveTabRef.current().then((started) => {
            if (started) return;
            pullRefreshActiveRef.current = false;
            const ind = pullIndicatorRef.current;
            if (ind) {
              ind.style.transition = "height 180ms ease";
              ind.style.height = "0px";
              ind.classList.remove("is-loading");
            }
            if (pullTextRef.current) {
              pullTextRef.current.textContent = "당겨서 새로고침";
            }
          });
        } else {
          if (indicator) {
            indicator.style.transition = "height 180ms ease";
            indicator.style.height = "0px";
            indicator.classList.remove("is-loading");
          }
          if (pullTextRef.current) {
            pullTextRef.current.textContent = "당겨서 새로고침";
          }
        }
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 120);
        return;
      }

      if (shouldSwitch) {
        const nextTab = visibleTabsRef.current[nextIndex].id;
        const applied = swipeAppliedOffsetRef.current;
        const fromX = -width + applied;
        const toX = dx < 0 ? -2 * width : 0;
        previewActiveTab(nextTab);
        const targetSection = document.querySelector<HTMLElement>(
          `.mode-page[data-tab="${nextTab}"]`
        );
        const targetMap = targetSection?.querySelector<HTMLElement>(".map");
        if (targetMap) targetMap.scrollTop = 0;
        animateTrackSpring(fromX, toX, releaseVelocity, () => {
          selectTabRef.current(nextTab, {
            direction: dx < 0 ? "next" : "prev",
            offset: applied,
            instant: true,
          });
        });
      } else if (wasHorizontal || cancelled) {
        const applied = swipeAppliedOffsetRef.current;
        animateTrackSpring(-width + applied, -width, releaseVelocity);
      }

      if (!cancelled && !shouldSwitch && !moved && tileKey) {
        const tile = tileAtPoint(endX, endY);
        if (tile && tile.dataset.k === tileKey) {
          // 한 번 터치하면 바로 상세를 연다.
          lastTouchActivateRef.current = Date.now();
          const tapped = listRef.current.find(
            (entry) => entry.keyword === tileKey
          );
          if (tapped) {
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
      swipeCancelRef.current?.();
      swipeCancelRef.current = null;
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

  return (
    <div
      className="relative z-[1] flex h-dvh flex-col overflow-hidden bg-[#0b0f16]"
      data-layout={layoutMode}
    >
      <header
        className="app-header shrink-0 bg-[#0b0f16] px-5 pb-1.5 pt-3 max-[860px]:px-3 max-[860px]:pb-1 max-[860px]:pt-2.5"
        inert={overlayOpen || undefined}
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
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void fetchLive(true)}
              disabled={refreshing}
              aria-busy={refreshing}
              aria-label={
                refreshing
                  ? "전체 업데이트 확인 중"
                  : refreshDone
                    ? `전체 데이터 확인 완료. 서버 업데이트 ${when}${relativeWhen ? ` (${relativeWhen})` : ""}`
                    : `전체 업데이트 ${when}${relativeWhen ? ` (${relativeWhen})` : ""}. 새로고침`
              }
              title={
                refreshing
                  ? "전체 데이터 최신 확인 중"
                  : `전체 업데이트 · 서버 업데이트 ${when} · 데이터 시각 ${dataWhen}`
              }
              className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border bg-[#0f1520] px-2 py-1 text-[10.5px] font-semibold leading-none tabular-nums text-[#8b99ab] transition-colors duration-150 hover:border-[#31465f] hover:text-[#cbd5e1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8] disabled:cursor-default max-[860px]:px-1.5 max-[860px]:text-[10px] max-[400px]:text-[9px] ${refreshDone ? "border-[#38bdf8]/50" : "border-[#1c2838]"}`}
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

            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="검색"
              aria-haspopup="dialog"
              aria-expanded={searchOpen}
              title="검색"
              className="flex h-[34px] w-[34px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[#26364b] bg-[#111a27] text-[#dbe6f3] transition-colors duration-150 hover:border-[#3b82f6]/60 hover:bg-[#17263b] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8] max-[860px]:h-[32px] max-[860px]:w-[32px]"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-[17px] w-[17px]"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.6-3.6" />
              </svg>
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

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={tabsWrapRef}
          className={`category-tabs-wrap shrink-0${tabsHidden ? " is-collapsed" : ""}`}
          inert={overlayOpen || tabsHidden || undefined}
        >
          <div className="category-tabs-inner">
          <nav
            ref={tabsRef}
            role="tablist"
            aria-label="카테고리"
            className="category-tabs"
          >
            <div ref={tabsTrackRef} className="category-tab-track">
            <span
              ref={tabIndicatorRef}
              className="category-tab-indicator"
              aria-hidden="true"
            />
            {visibleTabs.map((tab) => {
              const active = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  data-tab={tab.id}
                  aria-selected={active}
                  onClick={() => selectTab(tab.id)}
                  className={`category-tab${active ? " is-active" : ""}`}
                >
                  {tab.label}
                </button>
              );
              })}
            </div>
          </nav>
          <span
            className={`category-tabs-fade${tabFadeRight ? " is-visible" : ""}`}
            aria-hidden="true"
          />
          </div>
        </div>

        <main
          className="relative z-0 h-full w-full"
          inert={overlayOpen || undefined}
          role="tabpanel"
          aria-label={visibleTabs.find((tab) => tab.id === activeTab)?.label ?? "주요뉴스"}
        >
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
              {pageModels.map((page, slot) => {
                if (!page) {
                  return (
                    <section
                      key={`empty-${slot}`}
                      className="mode-page"
                      aria-hidden="true"
                      inert
                    />
                  );
                }
                const isActive = page.tab === activeTab;
                const pageLabel =
                  TABS.find((tab) => tab.id === page.tab)?.label ?? page.tab;
                return (
                  <section
                    key={page.tab}
                    data-tab={page.tab}
                    className="mode-page"
                    aria-hidden={isActive ? undefined : "true"}
                    inert={!isActive || undefined}
                  >
                    <div
                      ref={isActive ? mapRef : undefined}
                      className={`map relative h-full w-full overflow-hidden bg-[#0b0f16] ${
                        page.tab === "search" ? "search-map" : ""
                      }`}
                      style={
                        { "--turn-duration": `${foldDurationMs}ms` } as CSSProperties
                      }
                    >
                      {isActive && loading ? (
                        <TileLoadingGrid slotCount={DEFAULT_SLOT_COUNT} />
                      ) : null}

                      {data &&
                      !(isActive && loading) &&
                      size.w > 0 &&
                      size.h > 0 &&
                      page.items.length === 0 ? (
                        <div className="flex h-full w-full items-center justify-center px-5 text-[13px] font-semibold text-[#94a3b8]">
                          {pageLabel} 카테고리에 표시할 토픽이 없습니다.
                        </div>
                      ) : null}

                      {isActive ? (
                        <div
                          ref={pullIndicatorRef}
                          className="pull-refresh"
                          aria-hidden="true"
                        >
                          <span className="pull-refresh-spinner" />
                          <span ref={pullTextRef}>
                            당겨서 새로고침
                          </span>
                        </div>
                      ) : null}

                      <div
                        className="map-canvas"
                        style={{
                          height:
                            page.contentHeight > 0
                              ? `${page.contentHeight}px`
                              : "100%",
                          width:
                            desktopPlatform && page.canvasWidth > size.w
                              ? `${page.canvasWidth}px`
                              : "100%",
                          minWidth:
                            desktopPlatform && page.canvasWidth > size.w
                              ? `${page.canvasWidth}px`
                              : undefined,
                        }}
                      >
                      {data
                        ? page.items.map((item) => {
                            const rect = page.rects[item.keyword];
                            if (!rect) return null;
                            const tw = Math.max(1, rect.w);
                            const th = Math.max(1, rect.h);
                            const mode = item.mode ?? "news";
                            const isSelected =
                              isActive &&
                              selected?.mode === mode &&
                              selected?.keyword === item.keyword;
                            const dir = movementDir(item);
                            const locked = isActive && lockedKeys.has(item.keyword);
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
                              isSelected ? "sel" : "",
                              isActive && fxNew.has(item.keyword) ? "tile-new" : "",
                              isActive && fxReveal.has(item.keyword)
                                ? "page-reveal"
                                : "",
                              isActive && fxGlow.has(item.keyword)
                                ? "tile-text-glow"
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" ");

                            return (
                              <a
                                key={itemKey(item)}
                                href={
                                  item.articleId
                                    ? `/news/${item.articleId}`
                                    : undefined
                                }
                                draggable={false}
                                data-k={item.keyword}
                                data-r={mode === "search" ? item.rank : undefined}
                                tabIndex={isActive ? 0 : -1}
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
                                        if (
                                          Date.now() - lastTouchActivateRef.current <
                                          600
                                        ) {
                                          return;
                                        }
                                        activateTile(item, event.currentTarget);
                                      }
                                    : undefined
                                }
                                onKeyDown={
                                  isActive
                                    ? (event) => {
                                        if (event.target !== event.currentTarget) {
                                          return;
                                        }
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
                                  variant={mode === "search" ? "search" : "news"}
                                />
                              </a>
                            );
                          })
                        : null}

                      {isActive
                        ? covers.map((cover) => (
                            <PageTurn
                              key={cover.id}
                              oldItem={cover.oldItem}
                              newItem={cover.newItem}
                              rect={cover.rect}
                              settling={cover.settling}
                              waiting={cover.waiting}
                              variant={
                                (cover.newItem?.mode ?? cover.oldItem.mode) ===
                                "search"
                                  ? "search"
                                  : "news"
                              }
                            />
                          ))
                        : null}
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        </main>
      </div>

      <BreakingTicker items={data?.breaking} inert={overlayOpen} />

      {searchOpen ? (
        <SearchOverlay
          items={searchableItems}
          loading={loading}
          suspended={detailOpen}
          onClose={() => setSearchOpen(false)}
          onSelect={openSearchResult}
        />
      ) : null}

      {selectedFullItem ? (
        <FocusedArticle
          key={`detail:${selectedItem?.mode ?? "news"}`}
          item={selectedFullItem}
          prevItem={prevDetailItem}
          nextItem={nextDetailItem}
          origin={focusOrigin}
          isSearch={(selectedItem?.mode ?? "news") === "search"}
          loading={!detailLoaded && !detailError}
          loadError={detailError && !detailLoaded}
          onClose={closeFocused}
          onNavigate={navigateDetail}
        />
      ) : null}
    </div>
  );
}
