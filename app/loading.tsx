import type { CSSProperties } from "react";

import { DEFAULT_SLOT_COUNT } from "@/lib/inventory-limits";
import { SITE_NAME } from "@/lib/site";

/*
 * 실제 타일과 동일한 균등 그리드 계산을 로딩 HTML 파싱 직후 바로 실행한다.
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
      var bestCols = desktop ? 5 : 3;
      var bestScore = Infinity;
      var exactBestCols = 0;
      var exactBestScore = Infinity;
      for (var cols = minCols; cols <= maxCols; cols++) {
        var rows = Math.ceil(n / cols);
        if (rows < 1) continue;
        if (Math.ceil(n / rows) !== cols) continue;
        var cellW = (iw - gap * (cols - 1)) / cols;
        var cellH = (ih - gap * (rows - 1)) / rows;
        if (cellW <= 0 || cellH <= 0) continue;
        var aspect = cellW / cellH;
        var aspectScore = Math.abs(Math.log(aspect / targetAspect));
        var leftover = cols * rows - n;
        if (leftover === 0) {
          if (aspectScore < exactBestScore) { exactBestScore = aspectScore; exactBestCols = cols; }
          continue;
        }
        var score = aspectScore * 2 + (leftover / cols) * 0.3;
        if (score < bestScore) { bestScore = score; bestCols = cols; }
      }
      var cols = exactBestCols || bestCols;
      var rows = Math.ceil(n / cols);
      var cellW = (iw - gap * (cols - 1)) / cols;
      var cellH = (ih - gap * (rows - 1)) / rows;
      var tiles = root.querySelectorAll(".loading-tile");
      var basePerRow = Math.floor(n / rows);
      var extraRows = n % rows;
      var index = 0;
      for (var row = 0; row < rows; row++) {
        var rowCount = basePerRow + (row < extraRows ? 1 : 0);
        var rowWidth = rowCount * cellW + (rowCount - 1) * gap;
        var startX = pad + (iw - rowWidth) / 2;
        var y = pad + row * (cellH + gap);
        for (var col = 0; col < rowCount; col++) {
          var tile = tiles[index];
          if (tile) {
            tile.style.left = (startX + col * (cellW + gap)) + "px";
            tile.style.top = y + "px";
            tile.style.width = cellW + "px";
            tile.style.height = cellH + "px";
          }
          index += 1;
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

export default function Loading() {
  const slotCount = DEFAULT_SLOT_COUNT;
  return (
    <div className="relative z-[1] flex h-dvh flex-col overflow-hidden bg-[#0b0f16]">
      <header className="app-header shrink-0 bg-[#0b0f16] px-5 pb-1.5 pt-3 max-[860px]:px-3 max-[860px]:pb-1 max-[860px]:pt-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col items-start gap-1.5">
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
            <span
              aria-hidden="true"
              className="h-[19px] w-[74px] rounded-full border border-[#1c2838] bg-[#0f1520]"
            />
          </div>
          <span
            aria-hidden="true"
            className="h-[34px] w-[34px] shrink-0 rounded-full border border-[#1c2838] bg-[#111a27] max-[860px]:h-[32px] max-[860px]:w-[32px]"
          />
        </div>
      </header>
      <div
        aria-hidden="true"
        className="loading-category-tabs shrink-0"
      >
        {Array.from({ length: 7 }).map((_, index) => (
          <span key={index} className="loading-category-tab" />
        ))}
      </div>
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
