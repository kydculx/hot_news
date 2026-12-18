import type { CSSProperties } from "react";

export default function TileLoadingGrid() {
  return (
    <div
      className="loading-tiles"
      role="status"
      aria-label="기사를 불러오는 중"
    >
      {Array.from({ length: 18 }, (_, index) => (
        <div
          key={index}
          className="loading-tile"
          style={{ "--i": index } as CSSProperties}
        />
      ))}
    </div>
  );
}
