import type { CSSProperties } from "react";

import { SITE_NAME } from "@/lib/site";

const LOADING_SLOT_COUNT = 18;

/*
 * 실제 타일과 동일한 layoutGeneric 계산을 로딩 HTML 파싱 직후 바로 실행한다.
 * 클라이언트 하이드레이션을 기다리지 않아도 첫 페인트부터 실제 타일과 같은 위치로 배치된다.
 */
const LOADING_LAYOUT_SCRIPT = `
(function () {
  var gap = 6;
  var pad = gap;
  var n = ${LOADING_SLOT_COUNT};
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
      for (var cols = minCols; cols <= maxCols; cols++) {
        var rows = Math.ceil(n / cols);
        if (rows < 1) continue;
        var cellW = (iw - gap * (cols - 1)) / cols;
        var cellH = (ih - gap * (rows - 1)) / rows;
        var aspect = cellW / Math.max(1, cellH);
        var leftover = cols * rows - n;
        var score = Math.abs(Math.log(aspect / targetAspect)) + (leftover / cols) * 0.75;
        if (score < bestScore) {
          bestScore = score;
          bestCols = cols;
        }
      }
      var cols = bestCols;
      var rows = Math.ceil(n / cols);
      var rowH = (ih - gap * (rows - 1)) / rows;
      var tiles = root.querySelectorAll(".loading-tile");
      var index = 0;
      for (var r = 0; r < rows; r++) {
        var remaining = n - index;
        var rowCount = Math.min(cols, remaining);
        if (rowCount <= 0) break;
        var rowW = (iw - gap * (rowCount - 1)) / rowCount;
        var y = pad + r * (rowH + gap);
        for (var c = 0; c < rowCount; c++) {
          var tile = tiles[index + c];
          if (!tile) continue;
          tile.style.left = pad + c * (rowW + gap) + "px";
          tile.style.top = y + "px";
          tile.style.width = rowW + "px";
          tile.style.height = rowH + "px";
        }
        index += rowCount;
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

export default function Loading() {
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
          {Array.from({ length: LOADING_SLOT_COUNT }, (_, index) => {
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
      <script dangerouslySetInnerHTML={{ __html: LOADING_LAYOUT_SCRIPT }} />
    </div>
  );
}
