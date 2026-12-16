import type { CSSProperties } from "react";

import { tileBackground } from "@/lib/display";
import type { Rect } from "@/lib/layout";
import type { Item, Mode } from "@/lib/types";

import TileFace from "./TileFace";

interface PageTurnProps {
  oldItem: Item;
  newItem?: Item;
  rect: Rect;
  mode: Mode;
  settling?: boolean;
}

export default function PageTurn({
  oldItem,
  newItem,
  rect,
  mode,
  settling,
}: PageTurnProps) {
  const hfold = rect.w >= rect.h;
  const rankOf = (item: Item) => (mode === "search" ? item.rank : undefined);
  const backBg = newItem ? tileBackground(newItem) : tileBackground(oldItem);

  const fullFaceStyle: CSSProperties = {
    width: rect.w,
    height: rect.h,
    left: 0,
    top: 0,
  };
  const offsetFaceStyle: CSSProperties = {
    width: rect.w,
    height: rect.h,
    left: hfold ? -rect.w / 2 : 0,
    top: hfold ? 0 : -rect.h / 2,
  };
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
        <div className="turn-sheet">
          <div className="sheet-fixed">
            <div className="fixed-front">
              <div className="sheet-face" style={offsetFaceStyle}>
                <TileFace
                  item={oldItem}
                  width={rect.w}
                  height={rect.h}
                  rank={rankOf(oldItem)}
                  hidden
                />
              </div>
            </div>
            <div className="fixed-back" />
          </div>
          <div className="sheet-free">
            <div className="free-front">
              <div className="sheet-face" style={fullFaceStyle}>
                <TileFace
                  item={oldItem}
                  width={rect.w}
                  height={rect.h}
                  rank={rankOf(oldItem)}
                  hidden
                />
              </div>
            </div>
            <div className="free-back">
              {newItem ? (
                <div className="back-content">
                  <div className="sheet-face" style={offsetFaceStyle}>
                    <TileFace
                      item={newItem}
                      width={rect.w}
                      height={rect.h}
                      rank={rankOf(newItem)}
                      hidden
                    />
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
