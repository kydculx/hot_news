export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 15개 전용 A안: 히어로 1 + 중간 2 + 작은 12.
 * 데스크톱 5×4, 모바일 3×6. 타일 간격과 화면 가장자리 모두 6px.
 */
function layoutBento15(
  entries: { key: string }[],
  width: number,
  height: number
): Record<string, Rect> {
  const rects: Record<string, Rect> = {};
  const gap = 6;
  const pad = gap;
  const iw = width - pad * 2;
  const ih = height - pad * 2;
  if (iw <= 0 || ih <= 0) return rects;

  const put = (
    index: number,
    col: number,
    row: number,
    spanCol: number,
    spanRow: number,
    cellW: number,
    cellH: number
  ) => {
    const entry = entries[index];
    if (!entry) return;
    rects[entry.key] = {
      x: pad + col * (cellW + gap),
      y: pad + row * (cellH + gap),
      w: spanCol * cellW + (spanCol - 1) * gap,
      h: spanRow * cellH + (spanRow - 1) * gap,
    };
  };

  if (width < 1000) {
    const cols = 3;
    const rows = 6;
    const cellW = (iw - gap * (cols - 1)) / cols;
    const cellH = (ih - gap * (rows - 1)) / rows;

    put(0, 0, 2, 2, 2, cellW, cellH);

    const slots: [number, number][] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (c < 2 && r >= 2 && r <= 3) continue;
        slots.push([c, r]);
      }
    }
    slots.forEach(([c, r], i) => put(i + 1, c, r, 1, 1, cellW, cellH));
    return rects;
  }

  const cols = 5;
  const rows = 4;
  const cellW = (iw - gap * (cols - 1)) / cols;
  const cellH = (ih - gap * (rows - 1)) / rows;

  put(0, 2, 1, 2, 2, cellW, cellH);
  put(1, 0, 1, 1, 2, cellW, cellH);
  put(2, 4, 1, 1, 2, cellW, cellH);

  const small: [number, number][] = [
    [0, 0], [1, 0], [2, 0], [3, 0], [4, 0],
    [1, 1], [1, 2],
    [0, 3], [1, 3], [2, 3], [3, 3], [4, 3],
  ];
  small.forEach(([c, r], i) => put(i + 3, c, r, 1, 1, cellW, cellH));

  return rects;
}

/**
 * 10~30개 등 임의 갯수용 범용 레이아웃.
 * 화면 비율에 맞는 열 수를 고르고, 각 행을 6px 간격으로 채운다.
 * 마지막 행은 남은 타일이 행 너비를 가득 채우도록 균등 분할한다.
 */
function layoutGeneric(
  entries: { key: string }[],
  width: number,
  height: number
): Record<string, Rect> {
  const rects: Record<string, Rect> = {};
  const n = entries.length;
  const gap = 6;
  const pad = gap;
  const iw = width - pad * 2;
  const ih = height - pad * 2;
  if (n <= 0 || iw <= 0 || ih <= 0) return rects;

  const desktop = width >= 1000;
  const targetAspect = desktop ? 1.35 : 1.05;
  const minCols = desktop ? 3 : 2;
  const maxCols = desktop ? 8 : 5;
  const useHero = n >= 10;
  const extra = useHero ? 3 : 0;

  let bestCols = desktop ? 5 : 3;
  let bestScore = Infinity;
  for (let cols = minCols; cols <= maxCols; cols++) {
    const rows = Math.ceil((n + extra) / cols);
    if (rows < 1) continue;
    const cellW = (iw - gap * (cols - 1)) / cols;
    const cellH = (ih - gap * (rows - 1)) / rows;
    const aspect = cellW / Math.max(1, cellH);
    const leftover = cols * rows - (n + extra);
    const score =
      Math.abs(Math.log(aspect / targetAspect)) +
      (leftover / cols) * 0.75;
    if (score < bestScore) {
      bestScore = score;
      bestCols = cols;
    }
  }

  const cols = bestCols;
  const rows = Math.ceil((n + extra) / cols);
  const cellH = (ih - gap * (rows - 1)) / rows;
  const cellW = (iw - gap * (cols - 1)) / cols;

  if (!useHero || cols < 2 || rows < 2) {
    let index = 0;
    for (let r = 0; r < rows; r++) {
      const remaining = n - index;
      const rowCount = Math.min(cols, remaining);
      if (rowCount <= 0) break;
      const rowW = (iw - gap * (rowCount - 1)) / rowCount;
      const y = pad + r * (cellH + gap);
      for (let c = 0; c < rowCount; c++) {
        const entry = entries[index + c];
        if (entry) {
          rects[entry.key] = {
            x: pad + c * (rowW + gap),
            y,
            w: rowW,
            h: cellH,
          };
        }
      }
      index += rowCount;
    }
    return rects;
  }

  const hero = entries[0];
  if (hero) {
    rects[hero.key] = {
      x: pad,
      y: pad,
      w: cellW * 2 + gap,
      h: cellH * 2 + gap,
    };
  }

  const free: [number, number][] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r < 2 && c < 2) continue;
      free.push([c, r]);
    }
  }

  const placed: { key: string; row: number }[] = [];
  let index = 1;
  let lastRow = -1;
  for (const [c, r] of free) {
    if (index >= n) break;
    const entry = entries[index];
    if (!entry) break;
    rects[entry.key] = {
      x: pad + c * (cellW + gap),
      y: pad + r * (cellH + gap),
      w: cellW,
      h: cellH,
    };
    placed.push({ key: entry.key, row: r });
    lastRow = r;
    index += 1;
  }

  if (lastRow >= 2) {
    const rowTiles = placed.filter((tile) => tile.row === lastRow);
    const count = rowTiles.length;
    if (count > 0) {
      const rowW = (iw - gap * (count - 1)) / count;
      rowTiles.forEach((tile, i) => {
        rects[tile.key] = {
          x: pad + i * (rowW + gap),
          y: pad + lastRow * (cellH + gap),
          w: rowW,
          h: cellH,
        };
      });
    }
  }

  return rects;
}

/**
 * 인벤토리 갯수에 맞춰 타일 배치를 계산한다.
 * 15개는 기존 A안을 그대로 사용하고, 그 외 갯수는 범용 레이아웃을 사용한다.
 */
export function layoutBentoRects(
  entries: { key: string }[],
  width: number,
  height: number
): Record<string, Rect> {
  if (!entries.length || width <= 0 || height <= 0) return {};
  if (entries.length === 15) return layoutBento15(entries, width, height);
  return layoutGeneric(entries, width, height);
}
