import type { CSSProperties } from "react";

import { SITE_NAME } from "@/lib/site";
import { readAppSettings } from "@/lib/settings";

/*
 * 실제 타일과 동일한 layoutGeneric 계산을 로딩 HTML 파싱 직후 바로 실행한다.
 * 클라이언트 하이드레이션을 기다리지 않아도 첫 페인트부터 실제 타일과 같은 위치로 배치된다.
 */
function loadingLayoutScript(n: number): string {
  return `
(function () {
  var gap = 6;
  var pad = gap;
  var n = ${n};
  function layout() {
    var roots = document.querySelectorAll(".loading-tiles[data-ssr-loading]");
    roots.forEach(function (root) {
      var width = root.clientWidth;
      var height = root.clientHeight;
      if (!width || !height) return;
      var iw = width - pad * 2;
      var ih = height - pad * 2;
      if (iw <= 0 || ih <= 0) return;
      var desktop = width >= 1000;
      var targetAspect = desktop ? 1.35 : 1.05;
      var minCols = desktop ? 3 : 2;
      var maxCols = desktop ? 8 : 5;
      var useHero = n >= 10;
      var extra = useHero ? 3 : 0;
      var bestCols = desktop ? 5 : 3;
      var bestScore = Infinity;
      for (var cols = minCols; cols <= maxCols; cols++) {
        var rows = Math.ceil((n + extra) / cols);
        if (rows < 1) continue;
        var cellW = (iw - gap * (cols - 1)) / cols;
        var cellH = (ih - gap * (rows - 1)) / rows;
        var aspect = cellW / Math.max(1, cellH);
        var leftover = cols * rows - (n + extra);
        var score = Math.abs(Math.log(aspect / targetAspect)) + (leftover / cols) * 0.75;
        if (score < bestScore) { bestScore = score; bestCols = cols; }
      }
      var cols = bestCols;
      var rows = Math.ceil((n + extra) / cols);
      var cellH = (ih - gap * (rows - 1)) / rows;
      var cellW = (iw - gap * (cols - 1)) / cols;
      var tiles = root.querySelectorAll(".loading-tile");
      function setTile(index, x, y, w, h) {
        var tile = tiles[index];
        if (!tile) return;
        tile.style.left = x + "px";
        tile.style.top = y + "px";
        tile.style.width = w + "px";
        tile.style.height = h + "px";
      }
      if (!useHero || cols < 2 || rows < 2) {
        var index = 0;
        for (var r = 0; r < rows; r++) {
          var remaining = n - index;
          var rowCount = Math.min(cols, remaining);
          if (rowCount <= 0) break;
          var rowW = (iw - gap * (rowCount - 1)) / rowCount;
          var y = pad + r * (cellH + gap);
          for (var c = 0; c < rowCount; c++) {
            setTile(index + c, pad + c * (rowW + gap), y, rowW, cellH);
          }
          index += rowCount;
        }
      } else {
        setTile(0, pad, pad, cellW * 2 + gap, cellH * 2 + gap);
        var free = [];
        for (var r2 = 0; r2 < rows; r2++) {
          for (var c2 = 0; c2 < cols; c2++) {
            if (r2 < 2 && c2 < 2) continue;
            free.push([c2, r2]);
          }
        }
        var idx = 1;
        var lastRow = -1;
        var placed = [];
        for (var f = 0; f < free.length; f++) {
          if (idx >= n) break;
          var fc = free[f][0];
          var fr = free[f][1];
          setTile(idx, pad + fc * (cellW + gap), pad + fr * (cellH + gap), cellW, cellH);
          placed.push({ index: idx, row: fr });
          lastRow = fr;
          idx += 1;
        }
        if (lastRow >= 2) {
          var rowTiles = placed.filter(function (t) { return t.row === lastRow; });
          var count = rowTiles.length;
          if (count > 0) {
            var rowW2 = (iw - gap * (count - 1)) / count;
            rowTiles.forEach(function (t, i) {
              setTile(t.index, pad + i * (rowW2 + gap), pad + lastRow * (cellH + gap), rowW2, cellH);
            });
          }
        }
      }
      root.classList.add("is-measured");
    });
  }
  layout();
  window.addEventListener("resize", layout);
  window.addEventListener("orientationchange", layout);
  requestAnimationFrame(layout);
})();
`;
}

export default async function Loading() {
  const settings = await readAppSettings();
  const slotCount = settings.newsLimit;
  return (
    <div className="relative z-[1] flex h-dvh flex-col overflow-hidden bg-[#0b0f16]">
      <header className="app-header shrink-0 bg-[#0b0f16] px-5 pb-3 pt-3 max-[860px]:px-3 max-[860px]:pb-2.5 max-[860px]:pt-2.5">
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
              aria-hidden="true"
              className="h-[19px] w-[52px] shrink-0 rounded-full border border-[#1c2838] bg-[#0f1520] max-[860px]:h-[16px] max-[860px]:w-[45px]"
            />
          </div>
          <div
            aria-hidden="true"
            className="h-[34px] w-[150px] shrink-0 rounded-full border border-[#263244] bg-[#0f1520] max-[860px]:h-[28px] max-[860px]:w-[124px]"
          />
        </div>
      </header>
      <main className="relative min-h-0 flex-1">
        <div
          className="loading-tiles"
          data-ssr-loading="true"
          role="status"
          aria-label="기사를 불러오는 중"
        >
          {Array.from({ length: slotCount }, (_, index) => {
            // 타일마다 다른 주기와 위상으로 독립적으로(비동기처럼) 반짝이게 한다.
            const duration = (2.4 + ((index * 37) % 17) / 10).toFixed(2);
            const delay = -(((index * 53 + 11) % 31) / 10).toFixed(1);
            return (
              <div
                key={index}
                className="loading-tile"
                style={
                  {
                    "--i": index,
                    "--shimmer-duration": `${duration}s`,
                    "--shimmer-delay": `${delay}s`,
                  } as CSSProperties
                }
              />
            );
          })}
        </div>
      </main>
      <div className="breaking-bar shrink-0" aria-hidden="true">
        <div className="breaking-label">속보</div>
        <div className="breaking-viewport" />
      </div>
      <script dangerouslySetInnerHTML={{ __html: loadingLayoutScript(slotCount) }} />
    </div>
  );
}
