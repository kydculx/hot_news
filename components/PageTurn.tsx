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
  newItem,
  rect,
  settling,
}: PageTurnProps) {
  const hfold = rect.w >= rect.h;
  const backBg = newItem ? tileBackground(newItem) : tileBackground(oldItem);

  const rootStyle = {
    left: rect.x,
    top: rect.y,
    width: rect.w,
    height: rect.h,
    "--back-bg": backBg,
  } as CSSProperties;

  return (
    <div
      className={`page-turn ${hfold ? "hfold" : "vfold"}${settling ? " settling" : ""}`}
      style={rootStyle}
      aria-hidden="true"
    >
      <div className="turn-scene">
        <div className="turn-card">
          <div className="turn-face turn-front">
            <TileFace
              item={oldItem}
              width={rect.w}
              height={rect.h}
              hidden
            />
          </div>
          <div className="turn-face turn-back">
            {newItem ? (
              <TileFace
                item={newItem}
                width={rect.w}
                height={rect.h}
                hidden
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
