import type { CSSProperties } from "react";

export default function TileLoadingGrid() {
  return (
    <div
      className="loading-tiles"
      role="status"
      aria-label="기사를 불러오는 중"
    >
      {Array.from({ length: 18 }, (_, index) => {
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
  );
}
