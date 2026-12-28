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
      var tiles = root.querySelectorAll(".loading-tile");
      var vw = window.innerWidth;
      var vh = window.innerHeight;
      var desktop = window.matchMedia
        ? window.matchMedia("(hover: hover) and (pointer: fine)").matches
        : width >= 860;
      var mode = desktop ? "desktop" : (Math.min(vw, vh) >= 500 ? "tablet" : "mobile");
      var index = 0;
      var col = 0;
      var row = 0;
      if (mode === "desktop") {
        var cols = 4;
        var cell = 200;
        var rows = Math.ceil(n / cols);
        var basePerRow = Math.floor(n / rows);
        var extraRows = n % rows;
        var blockWidth = 0;
        for (row = 0; row < rows; row++) {
          var rowCount = basePerRow + (row < extraRows ? 1 : 0);
          var rowWidth = rowCount * cell + (rowCount - 1) * gap;
          if (rowWidth > blockWidth) blockWidth = rowWidth;
        }
        var containerWidth = Math.max(width, blockWidth);
        var shiftX = (containerWidth - 1280) / 2;
        for (row = 0; row < rows; row++) {
          var count = basePerRow + (row < extraRows ? 1 : 0);
          var widthRow = count * cell + (count - 1) * gap;
          var startX = (1280 - widthRow) / 2 + shiftX;
          for (col = 0; col < count; col++) {
            var tile = tiles[index];
            if (tile) {
              tile.style.left = (startX + col * (cell + gap)) + "px";
              tile.style.top = (pad + row * (cell + gap)) + "px";
              tile.style.width = cell + "px";
              tile.style.height = cell + "px";
            }
            index += 1;
          }
        }
      } else {
        var gridCols = mode === "tablet" ? 4 : 2;
        var usable = width - pad * 2;
        var cellW = Math.min(
          (usable - gap * (gridCols - 1)) / gridCols,
          200
        );
        if (cellW <= 0) return;
        var cellH = cellW;
        var gridWidth = gridCols * cellW + (gridCols - 1) * gap;
        var mobileStartX = (width - gridWidth) / 2;
        var totalRows = Math.ceil(n / gridCols);
        for (row = 0; row < totalRows; row++) {
          var rowTiles = Math.min(gridCols, n - row * gridCols);
          var tabletRowWidth = rowTiles * cellW + (rowTiles - 1) * gap;
          var rowStartX =
            mode === "tablet" ? (width - tabletRowWidth) / 2 : mobileStartX;
          for (col = 0; col < rowTiles; col++) {
            var item = tiles[index];
            if (item) {
              item.style.left = (rowStartX + col * (cellW + gap)) + "px";
              item.style.top = (pad + row * (cellH + gap)) + "px";
              item.style.width = cellW + "px";
              item.style.height = cellH + "px";
            }
            index += 1;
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

export default function Loading() {
  const slotCount = DEFAULT_SLOT_COUNT;
  return (
    <div className="relative z-[1] flex h-dvh flex-col overflow-hidden bg-[#0b0f16]">
      <header className="app-header shrink-0 bg-[#0b0f16] px-5 pb-1.5 pt-3 max-[860px]:px-3 max-[860px]:pb-1 max-[860px]:pt-2.5">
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
            <span
              aria-hidden="true"
              className="h-[20px] w-[78px] rounded-full border border-[#1c2838] bg-[#0f1520]"
            />
            <span
              aria-hidden="true"
              className="h-[34px] w-[34px] shrink-0 rounded-full border border-[#1c2838] bg-[#111a27] max-[860px]:h-[32px] max-[860px]:w-[32px]"
            />
          </div>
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
