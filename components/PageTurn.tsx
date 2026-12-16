import type { CSSProperties } from "react";

import { tileBackground } from "@/lib/display";
import type { Rect } from "@/lib/layout";
import type { Item } from "@/lib/types";

import TileFace from "./TileFace";

interface PageTurnProps {
  oldItem: Item;
  newItem?: Item;
  rect: Rect;
  settling?: boolean;
}

export default function PageTurn({
  oldItem,
  rect,
  settling,
}: PageTurnProps) {
  const backBg = tileBackground(oldItem);

  const rootStyle = {
    left: rect.x,
    top: rect.y,
    width: rect.w,
    height: rect.h,
    "--back-bg": backBg,
  } as CSSProperties;

  return (
    <div
      className={`page-turn${settling ? " settling" : ""}`}
      style={rootStyle}
      aria-hidden="true"
    >
      <div className="turn-scene">
        <div className="turn-page-stack">
          <div className="turn-page-layer turn-page-layer-2" />
          <div className="turn-page-layer turn-page-layer-1" />
          <div className="turn-page-face">
            <TileFace
              item={oldItem}
              width={rect.w}
              height={rect.h}
              hidden
            />
          </div>
        </div>
      </div>
    </div>
  );
}
