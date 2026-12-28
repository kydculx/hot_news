export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface TileGrid {
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
}

const GRID_GAP = 6;
const GRID_PAD = GRID_GAP;

/**
 * 화면 비율과 타일 갯수에 맞는 열·행 수를 고른다.
 * 모든 타일이 같은 크기가 되도록 히어로(2×2)나 세로형 타일 없이 균등 셀만 사용한다.
 */
function chooseTileGrid(
  count: number,
  width: number,
  height: number
): TileGrid | null {
  const iw = width - GRID_PAD * 2;
  const ih = height - GRID_PAD * 2;
  if (count <= 0 || iw <= 0 || ih <= 0) return null;

  const desktop = width >= 1000;
  const targetAspect = desktop ? 1.35 : 1.05;
  const minCols = desktop ? 3 : 2;
  const maxCols = desktop ? 8 : 5;

  let bestCols = desktop ? 5 : 3;
  let bestScore = Infinity;
  let exactBestCols = 0;
  let exactBestScore = Infinity;
  for (let cols = minCols; cols <= maxCols; cols += 1) {
    const rows = Math.ceil(count / cols);
    if (rows < 1) continue;
    // 실제로 가장 긴 행의 타일 수가 cols와 같아야 빈 열이 생기지 않는다.
    if (Math.ceil(count / rows) !== cols) continue;
    const cellW = (iw - GRID_GAP * (cols - 1)) / cols;
    const cellH = (ih - GRID_GAP * (rows - 1)) / rows;
    if (cellW <= 0 || cellH <= 0) continue;
    const aspect = cellW / cellH;
    const aspectScore = Math.abs(Math.log(aspect / targetAspect));
    const leftover = cols * rows - count;
    if (leftover === 0) {
      if (aspectScore < exactBestScore) {
        exactBestScore = aspectScore;
        exactBestCols = cols;
      }
      continue;
    }
    // 빈 칸이 생기면 타일 모양을 우선하되, 빈 칸이 적은 그리드를 선호한다.
    const score = aspectScore * 2 + (leftover / cols) * 0.3;
    if (score < bestScore) {
      bestScore = score;
      bestCols = cols;
    }
  }

  const cols = exactBestCols || bestCols;
  const rows = Math.ceil(count / cols);
  const cellW = (iw - GRID_GAP * (cols - 1)) / cols;
  const cellH = (ih - GRID_GAP * (rows - 1)) / rows;
  if (cellW <= 0 || cellH <= 0) return null;
  return { cols, rows, cellW, cellH };
}

/**
 * 10~30개 등 임의 갯수용 균등 그리드.
 * 모든 타일을 같은 크기로 배치하고, 각 행의 타일 수가 다르면 가로 가운데 정렬한다.
 */
export function layoutBentoRects(
  entries: { key: string }[],
  width: number,
  height: number
): Record<string, Rect> {
  const rects: Record<string, Rect> = {};
  const count = entries.length;
  if (!count || width <= 0 || height <= 0) return rects;
  const grid = chooseTileGrid(count, width, height);
  if (!grid) return rects;

  const iw = width - GRID_PAD * 2;
  const { rows, cellW, cellH } = grid;
  // 남는 칸이 있으면 행마다 1개씩 고르게 나눠 마지막 행이 지나치게 비지 않게 한다.
  const basePerRow = Math.floor(count / rows);
  const extraRows = count % rows;
  let index = 0;
  for (let row = 0; row < rows; row += 1) {
    const rowCount = basePerRow + (row < extraRows ? 1 : 0);
    const rowWidth = rowCount * cellW + (rowCount - 1) * GRID_GAP;
    const startX = GRID_PAD + (iw - rowWidth) / 2;
    const y = GRID_PAD + row * (cellH + GRID_GAP);
    for (let col = 0; col < rowCount; col += 1) {
      const entry = entries[index];
      if (!entry) break;
      rects[entry.key] = {
        x: startX + col * (cellW + GRID_GAP),
        y,
        w: cellW,
        h: cellH,
      };
      index += 1;
    }
  }
  return rects;
}


export const MOBILE_BREAKPOINT = 860;
export const MOBILE_GRID_COLUMNS = 2;
export const MOBILE_TILE_ASPECT = 1; // width / height (1:1 정사각형)
export const MOBILE_TILE_MAX_WIDTH = 200;

/** 모바일: 가로 2열, 타일 비율 1:1, 세로 스크롤 가능한 그리드. */
export function layoutMobileGrid(
  entries: { key: string }[],
  width: number
): { rects: Record<string, Rect>; height: number } {
  const rects: Record<string, Rect> = {};
  if (!entries.length || width <= 0) {
    return { rects, height: 0 };
  }
  const cols = MOBILE_GRID_COLUMNS;
  const usable = width - GRID_PAD * 2;
  const cellW = Math.min(
    (usable - GRID_GAP * (cols - 1)) / cols,
    MOBILE_TILE_MAX_WIDTH
  );
  if (cellW <= 0) return { rects, height: 0 };
  const cellH = cellW / MOBILE_TILE_ASPECT;
  const rows = Math.ceil(entries.length / cols);
  const gridWidth = cols * cellW + (cols - 1) * GRID_GAP;
  const startX = (width - gridWidth) / 2;
  const height =
    GRID_PAD * 2 + rows * cellH + Math.max(0, rows - 1) * GRID_GAP;
  entries.forEach((entry, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    rects[entry.key] = {
      x: startX + col * (cellW + GRID_GAP),
      y: GRID_PAD + row * (cellH + GRID_GAP),
      w: cellW,
      h: cellH,
    };
  });
  return { rects, height };
}

export const TABLET_GRID_COLUMNS = 4;
export const TABLET_TILE_MAX_WIDTH = 200;
export const TABLET_MIN_WIDTH = 700;
export const TABLET_MIN_HEIGHT = 600;

export type TileLayoutMode = "mobile" | "tablet" | "desktop";

/** PC(마우스 호버 가능)는 desktop, 터치 기기 중 화면이 충분히 큰 태블릿은 tablet, 나머지는 mobile. */
export function resolveTileLayoutMode(
  isDesktop: boolean,
  width: number,
  height: number
): TileLayoutMode {
  if (isDesktop) return "desktop";
  if (width >= TABLET_MIN_WIDTH && height >= TABLET_MIN_HEIGHT) {
    return "tablet";
  }
  return "mobile";
}

/** 태블릿: PC처럼 가로 4열, 타일 최대 200px(1:1), 화면 폭에 맞춰 축소, 행별 가운데 정렬, 세로 스크롤. */
export function layoutTabletGrid(
  entries: { key: string }[],
  width: number
): { rects: Record<string, Rect>; height: number } {
  const rects: Record<string, Rect> = {};
  if (!entries.length || width <= 0) return { rects, height: 0 };
  const cols = TABLET_GRID_COLUMNS;
  const usable = width - GRID_PAD * 2;
  const cellW = Math.min(
    (usable - GRID_GAP * (cols - 1)) / cols,
    TABLET_TILE_MAX_WIDTH
  );
  if (cellW <= 0) return { rects, height: 0 };
  const cellH = cellW / MOBILE_TILE_ASPECT;
  const rows = Math.ceil(entries.length / cols);
  const height =
    GRID_PAD * 2 + rows * cellH + Math.max(0, rows - 1) * GRID_GAP;
  entries.forEach((entry, index) => {
    const row = Math.floor(index / cols);
    const col = index % cols;
    const rowStart = row * cols;
    const rowCount = Math.min(cols, entries.length - rowStart);
    const rowWidth = rowCount * cellW + (rowCount - 1) * GRID_GAP;
    const startX = (width - rowWidth) / 2;
    rects[entry.key] = {
      x: startX + col * (cellW + GRID_GAP),
      y: GRID_PAD + row * (cellH + GRID_GAP),
      w: cellW,
      h: cellH,
    };
  });
  return { rects, height };
}

export const DESKTOP_TILE_MAX_WIDTH = 200;
export const DESKTOP_TILE_AREA_WIDTH = 1280;
export const DESKTOP_TILE_MAX_COLUMNS = 4;

/** 데스크톱: 타일 비율 1:1 유지, 타일 최대 폭 200px, 행별 가운데 정렬. */
export function layoutDesktopGrid(
  entries: { key: string }[],
  width: number
): { rects: Record<string, Rect>; height: number; width: number } {
  const rects: Record<string, Rect> = {};
  if (!entries.length || width <= 0) {
    return { rects, height: 0, width: 0 };
  }
  const cols = Math.max(
    1,
    Math.min(entries.length, DESKTOP_TILE_MAX_COLUMNS)
  );
  // PC에서는 타일 크기를 200px(1:1 = 200×200)로 고정한다.
  const cellW = DESKTOP_TILE_MAX_WIDTH;
  if (cellW <= 0) return { rects, height: 0, width: 0 };
  const cellH = cellW / MOBILE_TILE_ASPECT;
  const rows = Math.ceil(entries.length / cols);
  const basePerRow = Math.floor(entries.length / rows);
  const extraRows = entries.length % rows;
  const height =
    GRID_PAD * 2 + rows * cellH + Math.max(0, rows - 1) * GRID_GAP;
  let index = 0;
  let blockWidth = 0;
  for (let row = 0; row < rows; row += 1) {
    const rowCount = basePerRow + (row < extraRows ? 1 : 0);
    const rowWidth = rowCount * cellW + (rowCount - 1) * GRID_GAP;
    blockWidth = Math.max(blockWidth, rowWidth);
    const startX = (width - rowWidth) / 2;
    const y = GRID_PAD + row * (cellH + GRID_GAP);
    for (let col = 0; col < rowCount; col += 1) {
      const entry = entries[index];
      if (!entry) break;
      rects[entry.key] = {
        x: startX + col * (cellW + GRID_GAP),
        y,
        w: cellW,
        h: cellH,
      };
      index += 1;
    }
  }
  return { rects, height, width: blockWidth };
}
